import type {PricingStats} from '../../lib/stats';
import {computePricingStats} from '../../lib/stats';
import {
  isActiveTicketStatus,
  type EventTicketTier,
  type TicketTierId,
} from '../../lib/validators/ticketing';
import {
  getTicketTierListName,
  resolveEventTicketTiers,
} from '../../lib/events/ticket_tiers';
import type {Id} from '../../_generated/dataModel';
import type {QueryCtx} from '../../_generated/server';
import {requireEventForManage} from '../../lib/access';
import {
  loadEventOrderFinancials,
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
  currentKindById: ReadonlyMap<TicketTierId, TierPricingKind>,
): boolean {
  const kind =
    order.tierPricingKind ??
    LEGACY_TIER_PRICING_KIND.get(order.tier) ??
    currentKindById.get(order.tier);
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
  const currentKindById = new Map(
    ticketTiers.map((tier) => [tier.id, tier.pricing.kind]),
  );

  const completed = await loadEventOrderFinancials(ctx.db, args.eventId);

  const amountsByTier = new Map<TicketTierId, number[]>(
    ticketTiers.map((tier) => [tier.id, []]),
  );
  for (const order of completed) {
    if (
      order.recognizedQuantity <= 0 ||
      !isBuyerChosenAmount(order, currentKindById)
    ) {
      continue;
    }

    // A partial refund (such as a resale seller refund with resaleFeePct > 0)
    // or a cancelled $0 order leaves order.recognizedQuantity > 0 even when
    // tickets were marked refunded. Reconcile against ticket rows for refunded
    // or zero-dollar orders so healthy paid orders do zero extra ticket reads.
    let activeCount = order.recognizedQuantity;
    if (order.refundedAmountCents > 0 || order.capturedAmountCents === 0) {
      let totalOrderTickets = 0;
      let activeOrderTickets = 0;
      const orderTickets = ctx.db
        .query('tickets')
        .withIndex('by_order', (q) => q.eq('orderId', order.orderId));
      for await (const ticket of orderTickets) {
        totalOrderTickets += 1;
        if (isActiveTicketStatus(ticket.status)) {
          activeOrderTickets += 1;
        }
      }
      if (totalOrderTickets > 0) {
        activeCount = activeOrderTickets;
      }
    }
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

  return {tiers};
}
