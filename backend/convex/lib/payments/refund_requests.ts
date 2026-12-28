import type {WithoutSystemFields} from 'convex/server';
import type {Doc, Id} from '../../_generated/dataModel';
import type {MutationCtx, QueryCtx} from '../../_generated/server';
import {ErrorMessages, throwInvalidState, throwNotFound} from '../errors';
import type {RefundRequestStatus} from './refund_request_validators';

type ReadDb = Pick<QueryCtx['db'], 'query'>;

/** Statuses where the money is still owed. */
export const OPEN_REFUND_REQUEST_STATUSES = [
  'queued',
  'pending',
  'failed',
] as const satisfies readonly RefundRequestStatus[];

export function isOpenRefundRequest(
  request: Pick<Doc<'refund_requests'>, 'status'>,
): boolean {
  return OPEN_REFUND_REQUEST_STATUSES.some((s) => s === request.status);
}

export async function listOrderRefundRequests(
  db: ReadDb,
  orderId: Id<'ticket_orders'>,
): Promise<Doc<'refund_requests'>[]> {
  // Bounded to one order: at most a few refunds per ticket, 1–10 tickets.
  // eslint-disable-next-line @convex-dev/no-collect-in-query
  return await db
    .query('refund_requests')
    .withIndex('by_orderId', (q) => q.eq('orderId', orderId))
    .collect();
}

/**
 * Tickets a buyer refund has claimed but not paid for. They stay `valid` until
 * Stripe pays, so check-in and resale have to look here as well.
 */
export async function getTicketIdsAwaitingRefund(
  db: ReadDb,
  orderId: Id<'ticket_orders'>,
): Promise<Set<string>> {
  const requests = await listOrderRefundRequests(db, orderId);
  return new Set(
    requests
      .filter((r) => r.kind === 'admin' && isOpenRefundRequest(r))
      .flatMap((r) => r.ticketIds),
  );
}

export async function isTicketAwaitingRefund(
  db: ReadDb,
  ticket: Pick<Doc<'tickets'>, '_id' | 'orderId'>,
): Promise<boolean> {
  if (!ticket.orderId) return false;
  return (await getTicketIdsAwaitingRefund(db, ticket.orderId)).has(ticket._id);
}

/** Per ticket, a buyer refund on the event that Stripe has not paid. */
export async function getEventTicketRefundStates(
  db: ReadDb,
  eventId: Id<'events'>,
): Promise<Map<Id<'tickets'>, 'pending' | 'failed'>> {
  const states = new Map<Id<'tickets'>, 'pending' | 'failed'>();
  for (const status of OPEN_REFUND_REQUEST_STATUSES) {
    // Far fewer rows than the event's tickets, which callers already read.
    // eslint-disable-next-line @convex-dev/no-collect-in-query
    const requests = await db
      .query('refund_requests')
      .withIndex('by_eventId_and_status', (q) =>
        q.eq('eventId', eventId).eq('status', status),
      )
      .collect();
    for (const request of requests) {
      if (request.kind !== 'admin') continue;
      for (const ticketId of request.ticketIds) {
        states.set(ticketId, status === 'failed' ? 'failed' : 'pending');
      }
    }
  }
  return states;
}

/** Money already promised on this order, so a new refund can't use it too. */
export function sumOpenRefundCents(
  requests: readonly Doc<'refund_requests'>[],
): number {
  return requests
    .filter(isOpenRefundRequest)
    .reduce((sum, request) => sum + request.amountCents, 0);
}

export async function hasOpenRefundsOnAccount(
  db: ReadDb,
  connectedAccountId: string,
): Promise<boolean> {
  for (const status of OPEN_REFUND_REQUEST_STATUSES) {
    const open = await db
      .query('refund_requests')
      .withIndex('by_connectedAccountId_and_status', (q) =>
        q.eq('connectedAccountId', connectedAccountId).eq('status', status),
      )
      .first();
    if (open) return true;
  }
  return false;
}

/**
 * Records a refund Braket owes. Call it in the mutation that creates the debt,
 * after checking that no open request already covers it. The refund comes from
 * the account that took the order's payment, whoever runs the event now.
 */
export async function insertRefundRequest(
  db: MutationCtx['db'],
  order: Doc<'ticket_orders'>,
  fields: Omit<
    WithoutSystemFields<Doc<'refund_requests'>>,
    | 'orderId'
    | 'eventId'
    | 'connectedAccountId'
    | 'stripePaymentIntentId'
    | 'status'
    | 'statusChangedAt'
    | 'idempotencyKey'
  > & {
    /**
     * Only for debts that had a fixed key before this table existed. Reusing it
     * lets Stripe recognise an attempt made by the old code.
     */
    idempotencyKey?: string;
    /** For refunds made outside Braket, which Stripe already knows about. */
    status?: 'queued' | 'pending' | 'failed';
  },
): Promise<Id<'refund_requests'>> {
  if (!order.stripePaymentIntentId) {
    throwInvalidState(ErrorMessages.INVALID_STATE('order cannot be refunded'));
  }
  const requestId = await db.insert('refund_requests', {
    ...fields,
    orderId: order._id,
    eventId: order.eventId,
    connectedAccountId: order.connectedAccountId,
    stripePaymentIntentId: order.stripePaymentIntentId,
    idempotencyKey: fields.idempotencyKey ?? '',
    status: fields.status ?? 'queued',
    statusChangedAt: Date.now(),
  });
  if (!fields.idempotencyKey) {
    await db.patch('refund_requests', requestId, {
      idempotencyKey: `refund:${requestId}`,
    });
  }
  return requestId;
}

/**
 * Pays a failed refund again as a new request. Stripe will never pay the failed
 * one, so the new row needs its own key.
 */
export async function replaceFailedRefundRequest(
  db: MutationCtx['db'],
  failed: Doc<'refund_requests'>,
): Promise<Id<'refund_requests'>> {
  const order = await db.get('ticket_orders', failed.orderId);
  if (!order) throwNotFound('Order');
  await db.patch('refund_requests', failed._id, {
    status: 'closed',
    statusChangedAt: Date.now(),
  });
  return await insertRefundRequest(db, order, {
    kind: failed.kind,
    amountCents: failed.amountCents,
    ticketIds: failed.ticketIds,
    listingId: failed.listingId,
    lostProcessingFeeCents: failed.lostProcessingFeeCents,
    requestedBy: failed.requestedBy,
    auditAction: failed.auditAction,
    auditSource: failed.auditSource,
    replacesRequestIds: [failed._id],
  });
}

/** The refund a sold listing owes its seller, paid or not, if recorded. */
export async function findSellerRefundRequest(
  db: ReadDb,
  listingId: Id<'resale_listings'>,
): Promise<Doc<'refund_requests'> | null> {
  // A listing sells once, so only failed-and-replaced rows add to this.
  // eslint-disable-next-line @convex-dev/no-collect-in-query
  const requests = await db
    .query('refund_requests')
    .withIndex('by_listingId', (q) => q.eq('listingId', listingId))
    .collect();
  return requests.find((request) => request.status !== 'closed') ?? null;
}
