import type {Doc, Id} from '../../_generated/dataModel';
import type {MutationCtx, QueryCtx} from '../../_generated/server';
import {requireEventWithInventory} from './inventory';
import {ACTIVE_TICKET_STATUSES} from '../validators/ticketing';
import type {TicketTierId} from '@shared/domain/ticket-tier';

type InventoryReconciliationReadCtx = {
  db: QueryCtx['db'] | MutationCtx['db'];
};

export type InventoryHoldReconciliation = {
  eventId: Id<'events'>;
  inventoryId: Id<'event_inventory'>;
  title: string;
  storedHeldCount: number;
  openPrimaryHeldCount: number;
  drift: number;
};

type TicketTierCounts = NonNullable<Doc<'event_inventory'>['tierCounts']>;

function addToTier(
  countByTier: Map<TicketTierId, number>,
  tierId: TicketTierId,
  amount: number,
): void {
  countByTier.set(tierId, (countByTier.get(tierId) ?? 0) + amount);
}

/**
 * Iterated, not paginated: Convex allows only one `.paginate()` per function
 * invocation, so looping `.paginate()` throws past the first page in prod.
 */
async function calculateOpenPrimaryHeldCounts(
  ctx: InventoryReconciliationReadCtx,
  eventId: Id<'events'>,
): Promise<{total: number; byTier: Map<TicketTierId, number>}> {
  let total = 0;
  const byTier = new Map<TicketTierId, number>();
  const openOrders = ctx.db
    .query('ticket_orders')
    .withIndex('by_event_and_state', (q) =>
      q.eq('eventId', eventId).eq('state', 'open'),
    );
  for await (const order of openOrders) {
    if (order.kind === 'primary') {
      total += order.quantity;
      addToTier(byTier, order.tier, order.quantity);
    }
  }
  return {total, byTier};
}

/**
 * Recomputes an event's per-tier sold and held counts from the source rows,
 * to the same definition the live counters keep (every
 * `withTicketTierCountDelta` call), so rebuilding an event whose counters are
 * correct changes nothing.
 *
 * Held is the quantity of the tier's open primary orders.
 *
 * Sold is the seats the tier's primary sales still occupy. A primary sale
 * adds a seat and only a refund of that primary order removes it. A resale
 * moves the seat to the buyer's new ticket and marks the seller's ticket
 * refunded without changing the count, and refunding a resale buyer does not
 * put the seat back on sale. So a tier's sold count is its valid and used
 * tickets plus its tickets that were bought on resale and then refunded. The
 * per-tier sold counts add up to `event_inventory.soldCount`.
 *
 * Used to backfill `event_inventory.tierCounts` for events that predate it,
 * and safe to re-run as a repair. Reads every valid, used, and refunded
 * ticket of the event, so callers must run it for one event per transaction.
 */
export async function calculateTicketTierCounts(
  ctx: InventoryReconciliationReadCtx,
  eventId: Id<'events'>,
  options?: {knownSoldCount?: number},
): Promise<TicketTierCounts> {
  const soldCountByTier = new Map<TicketTierId, number>();
  if (options?.knownSoldCount !== 0) {
    for (const status of ACTIVE_TICKET_STATUSES) {
      const tickets = ctx.db
        .query('tickets')
        .withIndex('by_event_status', (q) =>
          q.eq('eventId', eventId).eq('status', status),
        );
      for await (const ticket of tickets) {
        addToTier(soldCountByTier, ticket.tier, 1);
      }
    }

    const refundedWithOrder: Array<{
      _id: Id<'tickets'>;
      orderId: Id<'ticket_orders'>;
      tier: TicketTierId;
    }> = [];
    const refundedTickets = ctx.db
      .query('tickets')
      .withIndex('by_event_status', (q) =>
        q.eq('eventId', eventId).eq('status', 'refunded'),
      );
    for await (const ticket of refundedTickets) {
      if (ticket.orderId) {
        refundedWithOrder.push({
          _id: ticket._id,
          orderId: ticket.orderId,
          tier: ticket.tier,
        });
      }
    }

    if (refundedWithOrder.length > 0) {
      // Single index-range scan of completed event orders instead of one
      // `db.get` per refunded order, keeping transaction index-range reads
      // O(1) regardless of how many refunded orders an event has.
      const resaleOrderIds = new Set<Id<'ticket_orders'>>();
      const completedOrders = ctx.db
        .query('ticket_orders')
        .withIndex('by_event_and_state', (q) =>
          q.eq('eventId', eventId).eq('state', 'completed'),
        );
      for await (const order of completedOrders) {
        if (order.kind === 'resale') {
          resaleOrderIds.add(order._id);
        }
      }

      const refundedResaleTickets = refundedWithOrder.filter((ticket) =>
        resaleOrderIds.has(ticket.orderId),
      );
      if (refundedResaleTickets.length > 0) {
        const completedResaleTicketIds = new Set<Id<'tickets'>>();
        const completedListings = ctx.db
          .query('resale_listings')
          .withIndex('by_event_status', (q) =>
            q.eq('eventId', eventId).eq('status', 'completed'),
          );
        for await (const listing of completedListings) {
          completedResaleTicketIds.add(listing.ticketId);
        }
        // A resale marks the seller's ticket refunded too. If this ticket was
        // resold, the next buyer's ticket carries the seat instead.
        for (const ticket of refundedResaleTickets) {
          if (!completedResaleTicketIds.has(ticket._id)) {
            addToTier(soldCountByTier, ticket.tier, 1);
          }
        }
      }
    }
  }

  const {byTier: heldCountByTier} = await calculateOpenPrimaryHeldCounts(
    ctx,
    eventId,
  );

  const tierIds = new Set([
    ...soldCountByTier.keys(),
    ...heldCountByTier.keys(),
  ]);
  return Object.fromEntries(
    [...tierIds].map((tierId) => [
      tierId,
      {
        soldCount: soldCountByTier.get(tierId) ?? 0,
        heldCount: heldCountByTier.get(tierId) ?? 0,
      },
    ]),
  );
}

/**
 * Establishes per-tier counts for an event whose inventory row predates them.
 * Called before an organizer's tier edit is validated, so a limit set in that
 * edit, and the "tier still has tickets or holds" guard, see every sale and
 * open checkout rather than only those since the deploy. No-op once the row
 * has counts.
 */
export async function ensureTicketTierCounts(
  ctx: {db: MutationCtx['db']},
  event: Pick<Doc<'events'>, '_id' | 'inventoryId'>,
): Promise<void> {
  if (!event.inventoryId) {
    return;
  }
  const inventory = await ctx.db.get('event_inventory', event.inventoryId);
  if (!inventory || inventory.tierCounts !== undefined) {
    return;
  }
  await ctx.db.patch('event_inventory', inventory._id, {
    tierCounts: await calculateTicketTierCounts(ctx, event._id, {
      knownSoldCount: inventory.soldCount,
    }),
  });
}

export async function getPrimaryHeldInventoryReconciliation(
  ctx: InventoryReconciliationReadCtx,
  eventId: Id<'events'>,
): Promise<InventoryHoldReconciliation> {
  const {event, inventory} = await requireEventWithInventory(ctx, eventId);
  const {total: openPrimaryHeldCount} = await calculateOpenPrimaryHeldCounts(
    ctx,
    eventId,
  );

  return {
    eventId: event._id,
    inventoryId: inventory._id,
    title: event.title,
    storedHeldCount: inventory.heldCount,
    openPrimaryHeldCount,
    drift: inventory.heldCount - openPrimaryHeldCount,
  };
}
