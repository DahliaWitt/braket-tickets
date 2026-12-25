import type {PricingStats} from '../../lib/stats';
import {computePricingStats} from '../../lib/stats';
import type {
  EventTicketTier,
  TicketTierId,
} from '../../lib/validators/ticketing';
import {
  getTicketTierListName,
  resolveEventTicketTiers,
} from '../../lib/events/ticket_tiers';
import type {Id} from '../../_generated/dataModel';
import type {QueryCtx} from '../../_generated/server';
import {
  countActiveTicketsByOrder,
  loadManagementTickets,
} from './management_tickets';
import {MANAGEMENT_DATASET_LIMITS} from '../../lib/management_limits';
import {requireEventForManage} from '../../lib/access';
import {
  loadCompletedEventOrders,
  loadEventFinancialEvents,
  summarizeEventOrderFinancials,
  type EventOrderFinancial,
} from '../../lib/orders/financial_reporting';
import {LEGACY_TICKET_TIER_IDS} from '@shared/domain/ticket-tier';

type TierPricingKind = EventTicketTier['pricing']['kind'];

/** Pricing kind of the three hardcoded tiers, for orders from before tiers. */
const LEGACY_TIER_PRICING_KIND = new Map<TicketTierId, TierPricingKind>([
  [LEGACY_TICKET_TIER_IDS.regular, 'fixed'],
  [LEGACY_TICKET_TIER_IDS.supporter, 'range'],
  [LEGACY_TICKET_TIER_IDS.community, 'range'],
]);

/**
 * Whether the buyer chose the order's amount. Uses the pricing kind the
 * order recorded when it opened, so a tier switched between fixed and range
 * after selling keeps its past sales classified as they were. Older orders
 * fall back to the legacy tier's kind, then to the tier's current kind.
 */
function isBuyerChosenAmount(
  order: Pick<EventOrderFinancial, 'tier' | 'tierPricingKind'>,
  ticketTiers: EventTicketTier[],
): boolean {
  const kind =
    order.tierPricingKind ??
    LEGACY_TIER_PRICING_KIND.get(order.tier) ??
    ticketTiers.find((tier) => tier.id === order.tier)?.pricing.kind;
  return kind === 'range';
}

/**
 * Distribution of what buyers chose to pay, per tier, from orders where the
 * buyer picked the amount. Fixed-price sales are left out: every ticket there
 * sold at the listed price. Tiers come in event order, then any tier that is
 * no longer on the event but has such sales.
 */
export async function getEventTierPricingStats(
  ctx: QueryCtx,
  args: {eventId: Id<'events'>},
): Promise<{
  tiers: (PricingStats & {tier: TicketTierId; tierName: string})[];
}> {
  const {event} = await requireEventForManage(ctx, args.eventId);
  const ticketTiers = resolveEventTicketTiers(event);
  const ledger = await loadEventFinancialEvents(ctx.db, args.eventId);
  const remaining = MANAGEMENT_DATASET_LIMITS.pricingOrders - ledger.length;
  const orders = await loadCompletedEventOrders(
    ctx.db,
    args.eventId,
    remaining,
  );
  const completed = summarizeEventOrderFinancials(orders, ledger);
  // Refund amounts alone cannot identify cancelled free tickets, retained
  // resale fees, or external full refunds that preserved checked-in tickets.
  // Note: reconciling scans the event's ticket dataset (capped at 10k rows
  // via loadManagementTickets); acceptable while this standalone query has no
  // UI callers and is slated for removal in a follow-up PR.
  const needsTickets = completed.some(
    (order) =>
      isBuyerChosenAmount(order, ticketTiers) &&
      (order.refundedAmountCents > 0 || order.capturedAmountCents === 0),
  );
  const counts = needsTickets
    ? countActiveTicketsByOrder(
        await loadManagementTickets(
          ctx,
          args.eventId,
          remaining - orders.length,
        ),
      )
    : undefined;
  return {tiers: buildTierPricingStats(ticketTiers, completed, counts)};
}

export function buildTierPricingStats(
  ticketTiers: EventTicketTier[],
  completed: EventOrderFinancial[],
  activeCounts?: ReadonlyMap<Id<'ticket_orders'>, number>,
) {
  const amountsByTier = new Map<TicketTierId, number[]>(
    ticketTiers.map((tier) => [tier.id, []]),
  );
  for (const order of completed) {
    if (!isBuyerChosenAmount(order, ticketTiers)) continue;
    const activeCount =
      activeCounts?.get(order.orderId) ?? order.recognizedQuantity;
    if (activeCount <= 0) {
      continue;
    }

    let amounts = amountsByTier.get(order.tier);
    if (!amounts) {
      amounts = [];
      amountsByTier.set(order.tier, amounts);
    }

    const perTicketAmount = Math.round(
      order.capturedAmountCents / order.quantity,
    );
    for (let i = 0; i < activeCount; i++) {
      amounts.push(perTicketAmount);
    }
  }

  const tiers: (PricingStats & {tier: TicketTierId; tierName: string})[] = [];
  for (const [tierId, amounts] of amountsByTier) {
    const stats = computePricingStats(amounts);
    if (stats) {
      tiers.push({
        tier: tierId,
        tierName: getTicketTierListName(ticketTiers, tierId),
        ...stats,
      });
    }
  }

  return tiers;
}
