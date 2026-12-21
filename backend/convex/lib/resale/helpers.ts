import {cancelQueuedListing} from './queue';
import type {Doc, Id} from '../../_generated/dataModel';
import type {MutationCtx, QueryCtx} from '../../_generated/server';
import {
  calculateLostProcessingFeeCents,
  calculatePerTicketRefundAmount,
  getProcessorFeeCents,
} from '../payments/refunds';
import {
  assertValidListingTransition,
  isPendingResaleListingStatus,
  buildReopenPatch,
  buildCancellationPatch,
} from '../../lib/resale_listing_transitions';
import {
  isRefundedTicketStatus,
  isValidTicketStatus,
  type TicketTierId,
} from '../../lib/validators/ticketing';

type QueryableDb = Pick<QueryCtx['db'], 'query'>;

type ResaleDb = Pick<QueryCtx['db'], 'query' | 'get'>;

export async function findResaleHold(
  db: Pick<ResaleDb, 'get'>,
  openOrders: readonly Doc<'ticket_orders'>[],
  buyerId: Id<'users'>,
) {
  for (const order of openOrders) {
    if (order.kind !== 'resale' || !order.resaleListingId) continue;
    const listing = await db.get('resale_listings', order.resaleListingId);
    if (
      listing &&
      isPendingResaleListingStatus(listing.status) &&
      listing.pendingOrderId === order._id &&
      listing.buyerId === buyerId
    )
      return order;
  }
  return null;
}

export async function sellableListingTicket(
  db: Pick<ResaleDb, 'get'>,
  listing: Doc<'resale_listings'>,
) {
  if (listing.status !== 'listed') return null;
  const ticket = await db.get('tickets', listing.ticketId);
  return ticket &&
    ticket.eventId === listing.eventId &&
    ticket.userId === listing.sellerId &&
    isValidTicketStatus(ticket.status) &&
    listing.tier === ticket.tier
    ? ticket
    : null;
}

// Availability reads at most 1,001 matches plus one per remaining tier.
// Allow 200 skipped rows per tier so even ten damaged queues stay below
// Convex's 4,096 index range limit. Checkout stops at the first match.
const MAX_SKIPPED_PER_TIER = 200;

export async function* eligibleResaleListings(
  db: ResaleDb,
  eventId: Id<'events'>,
  buyerId: Id<'users'>,
  tier: TicketTierId,
) {
  const rows = db
    .query('resale_listings')
    .withIndex('by_event_status_tier', (q) =>
      q.eq('eventId', eventId).eq('status', 'listed').eq('tier', tier),
    );
  let skipped = 0;
  for await (const listing of rows) {
    const ticket =
      listing.sellerId === buyerId
        ? null
        : await sellableListingTicket(db, listing);
    if (ticket) yield listing;
    else if (++skipped >= MAX_SKIPPED_PER_TIER) break;
  }
}

export async function areAllOrderTicketsRefunded(
  db: QueryableDb,
  orderId: Id<'ticket_orders'>,
): Promise<boolean> {
  let hasTickets = false;

  for await (const ticket of db
    .query('tickets')
    .withIndex('by_order', (q) => q.eq('orderId', orderId))) {
    hasTickets = true;
    if (!isRefundedTicketStatus(ticket.status)) {
      return false;
    }
  }

  return hasTickets;
}

export async function reopenResaleListing(
  ctx: MutationCtx,
  listingId: Id<'resale_listings'>,
): Promise<void> {
  const {db} = ctx;
  const listing = await db.get('resale_listings', listingId);
  if (!listing) return;

  assertValidListingTransition(listing.status, 'listed');
  const patch = buildReopenPatch();
  const reopened = {...listing, ...patch};
  await db.patch('resale_listings', listingId, patch);
  const ticket = await db.get('tickets', listing.ticketId);
  if (!ticket || !isValidTicketStatus(ticket.status)) {
    assertValidListingTransition(reopened.status, 'cancelled');
    await db.patch(
      'resale_listings',
      listingId,
      buildCancellationPatch({now: Date.now()}),
    );
    return;
  }
  const event = await db.get('events', listing.eventId);
  if (event && listing._creationTime <= (event.resaleCancelledThrough ?? 0)) {
    await cancelQueuedListing(ctx, event, reopened);
  }
}

// One order has at most ten tickets. Each ticket can be sold only once.
// Reading these rows in the sale transaction serializes concurrent refunds.
export async function outstandingSellerRefunds(
  db: QueryableDb,
  orderId: Id<'ticket_orders'>,
) {
  const refunds: Doc<'resale_listings'>[] = [];
  for await (const ticket of db
    .query('tickets')
    .withIndex('by_order', (q) => q.eq('orderId', orderId))) {
    const sale = await db
      .query('resale_listings')
      .withIndex('by_ticket_status', (q) =>
        q.eq('ticketId', ticket._id).eq('status', 'completed'),
      )
      .first();
    // Failed payouts can be retried, so their money stays reserved too.
    if (sale?.sellerRefundState && sale.sellerRefundState !== 'completed')
      refunds.push(sale);
  }
  return refunds;
}

export function calculateResaleSellerSettlement(
  sellerOrder: Pick<
    Doc<'ticket_orders'>,
    'amountCents' | 'quantity' | 'stripePaymentIntentId'
  > | null,
  sellerOriginalProcessorFeeCents: number | undefined,
  resaleFeePct: number | undefined,
  caps?: {
    remainingRefundableCents?: number;
  },
): {
  sellerPaidAmount: number;
  resaleFeeCents: number;
  sellerRefundAmount: number;
  lostProcessingFeeCents: number;
} {
  if (!sellerOrder) {
    return {
      sellerPaidAmount: 0,
      resaleFeeCents: 0,
      sellerRefundAmount: 0,
      lostProcessingFeeCents: 0,
    };
  }

  const sellerQuantity = Math.max(sellerOrder.quantity, 1);
  const rawSellerPaid = calculatePerTicketRefundAmount(
    sellerOrder.amountCents,
    sellerQuantity,
  );
  const resaleFeeCents = Math.round(
    rawSellerPaid * ((resaleFeePct ?? 0) / 100),
  );
  const sellerRefundAmount = Math.max(
    0,
    Math.min(
      rawSellerPaid - resaleFeeCents,
      caps?.remainingRefundableCents ?? rawSellerPaid,
    ),
  );
  const sellerPaidAmount = sellerRefundAmount + resaleFeeCents;

  return {
    sellerPaidAmount,
    resaleFeeCents,
    sellerRefundAmount,
    lostProcessingFeeCents: calculateLostProcessingFeeCents({
      refundedAmount: sellerPaidAmount,
      totalAmount: sellerOrder.amountCents,
      storedProcessorFeeCents:
        sellerOriginalProcessorFeeCents ??
        getProcessorFeeCents({amount: sellerOrder.amountCents}),
    }),
  };
}
