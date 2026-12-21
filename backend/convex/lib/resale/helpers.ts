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
  buildReopenPatch,
  buildCancellationPatch,
} from '../../lib/resale_listing_transitions';
import {
  isRefundedTicketStatus,
  isValidTicketStatus,
} from '../../lib/validators/ticketing';

type QueryableDb = Pick<QueryCtx['db'], 'query'>;

type ResaleDb = Pick<QueryCtx['db'], 'query' | 'get'>;

export async function sellableListingTicket(
  db: Pick<ResaleDb, 'get'>,
  listing: Doc<'resale_listings'>,
  payableTiers: ReadonlySet<string>,
) {
  if (listing.status !== 'listed') return null;
  const ticket = await db.get('tickets', listing.ticketId);
  return ticket &&
    ticket.eventId === listing.eventId &&
    ticket.userId === listing.sellerId &&
    isValidTicketStatus(ticket.status) &&
    (listing.tier === undefined || listing.tier === ticket.tier) &&
    payableTiers.has(ticket.tier)
    ? ticket
    : null;
}

/** The undefined index range holds tickets listed before we stored the tier. */
export async function* eligibleResaleListings(
  db: ResaleDb,
  eventId: Id<'events'>,
  buyerId: Id<'users'>,
  payableTiers: ReadonlySet<string>,
  tier: string | undefined,
) {
  const rows = db
    .query('resale_listings')
    .withIndex('by_event_status_tier', (q) =>
      q.eq('eventId', eventId).eq('status', 'listed').eq('tier', tier),
    );
  for await (const listing of rows) {
    if (listing.sellerId === buyerId) continue;
    const sellerTicket = await sellableListingTicket(db, listing, payableTiers);
    if (sellerTicket) yield {listing, sellerTicket};
  }
}

export async function findEligibleResaleListing(
  db: ResaleDb,
  args: {eventId: Id<'events'>; buyerUserId: Id<'users'>; tier: string},
) {
  // Pricing has already been validated for the requested tier. Compare the
  // first eligible row in each range without disturbing skipped listings.
  const first = async (tier: string | undefined) => {
    const matches = eligibleResaleListings(
      db,
      args.eventId,
      args.buyerUserId,
      new Set([args.tier]),
      tier,
    );
    const result = await matches.next();
    return result.done ? null : result.value;
  };
  const [legacy, current] = await Promise.all([
    first(undefined),
    first(args.tier),
  ]);
  if (!legacy) return current;
  return !current ||
    legacy.listing._creationTime <= current.listing._creationTime
    ? legacy
    : current;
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
  // The last ticket on a multi-ticket order can have a cent less left
  // after rounding. The new buyer's price never changes the seller's refund.
  const sellerPaidAmount = Math.max(
    0,
    Math.min(rawSellerPaid, caps?.remainingRefundableCents ?? rawSellerPaid),
  );
  const resaleFeeCents = Math.round(
    sellerPaidAmount * ((resaleFeePct ?? 0) / 100),
  );

  return {
    sellerPaidAmount,
    resaleFeeCents,
    sellerRefundAmount: Math.max(0, sellerPaidAmount - resaleFeeCents),
    lostProcessingFeeCents: calculateLostProcessingFeeCents({
      refundedAmount: sellerPaidAmount,
      totalAmount: sellerOrder.amountCents,
      storedProcessorFeeCents:
        sellerOriginalProcessorFeeCents ??
        getProcessorFeeCents({amount: sellerOrder.amountCents}),
    }),
  };
}
