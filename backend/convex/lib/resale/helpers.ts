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
} from '../../lib/resale_listing_transitions';
import {
  isRefundedTicketStatus,
  isValidTicketStatus,
} from '../../lib/validators/ticketing';

type QueryableDb = Pick<QueryCtx['db'], 'query'>;
type ReopenableDb = Pick<MutationCtx['db'], 'patch' | 'get'>;

/**
 * How many `listed` listings, oldest first, a resale checkout looks through
 * for one it can sell. Anything that reports which resale tickets a buyer can
 * get reads the same window, so it never promises a ticket checkout misses.
 */
export const RESALE_LISTING_SCAN_LIMIT = 50;

/**
 * Whether a `listed` listing's ticket can still be sold on resale: it exists,
 * belongs to the event and to the seller, and is still valid.
 */
export function isSellableResaleTicket(
  listing: Pick<Doc<'resale_listings'>, 'eventId' | 'sellerId'>,
  sellerTicket: Doc<'tickets'> | null,
): sellerTicket is Doc<'tickets'> {
  return (
    sellerTicket !== null &&
    sellerTicket.eventId === listing.eventId &&
    sellerTicket.userId === listing.sellerId &&
    isValidTicketStatus(sellerTicket.status)
  );
}

export async function findFirstListedResaleForBuyer(
  db: QueryableDb,
  eventId: Id<'events'>,
  buyerId: Id<'users'>,
): Promise<Doc<'resale_listings'> | null> {
  for await (const listing of db
    .query('resale_listings')
    .withIndex('by_event_status', (q) =>
      q.eq('eventId', eventId).eq('status', 'listed'),
    )
    .order('asc')) {
    if (listing.sellerId !== buyerId) {
      return listing;
    }
  }

  return null;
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
  db: ReopenableDb,
  listingId: Id<'resale_listings'>,
): Promise<void> {
  const listing = await db.get('resale_listings', listingId);
  if (!listing) return;

  assertValidListingTransition(listing.status, 'listed');
  await db.patch('resale_listings', listingId, buildReopenPatch());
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
