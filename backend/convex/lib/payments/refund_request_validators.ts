import {v, type Infer} from 'convex/values';
import {literals, systemFields} from 'convex-helpers/validators';

/**
 * What Stripe has done with a refund Braket owes.
 *
 * - `queued`: recorded here. Stripe has not confirmed it, so it may be unsent
 *   or its answer may have been lost.
 * - `pending`: Stripe accepted it but has not paid it yet.
 * - `succeeded`: Stripe paid it. It can still move to `failed` later.
 * - `failed`: Stripe will not pay it. The money is still owed.
 * - `closed`: nothing is owed on this row, because another refund replaced it
 *   or Stripe never accepted an admin's request.
 */
export const refundRequestStatusValidator = literals(
  'queued',
  'pending',
  'succeeded',
  'failed',
  'closed',
);
export type RefundRequestStatus = Infer<typeof refundRequestStatusValidator>;

export const refundRequestKindValidator = literals(
  'admin',
  'late_payment',
  'resale_seller',
);

export const refundAuditActionValidator = literals(
  'payment.refund',
  'payment.force-refund-all',
  'ticket.refund',
);

/** `refund_requests` table columns; schema.ts builds the table from these. */
export const refundRequestFields = {
  orderId: v.id('ticket_orders'),
  eventId: v.id('events'),
  kind: refundRequestKindValidator,
  status: refundRequestStatusValidator,
  statusChangedAt: v.number(),
  amountCents: v.number(),
  /** Tickets this refund pays for. */
  ticketIds: v.array(v.id('tickets')),
  stripePaymentIntentId: v.string(),
  /** Account that took the payment. Absent for platform orders. */
  connectedAccountId: v.optional(v.string()),
  /** Sent on every attempt, so Stripe pays this row at most once. */
  idempotencyKey: v.string(),
  submittedAt: v.optional(v.number()),
  stripeRefundId: v.optional(v.string()),
  failureReason: v.optional(v.string()),
  /** Failed refunds this one makes good. They reopen if Stripe refuses it. */
  replacesRequestIds: v.optional(v.array(v.id('refund_requests'))),
  /** Set on `resale_seller` rows. */
  listingId: v.optional(v.id('resale_listings')),
  lostProcessingFeeCents: v.optional(v.number()),
  /** Set on `admin` rows, for the audit log entry. */
  requestedBy: v.optional(v.id('users')),
  auditAction: v.optional(refundAuditActionValidator),
  auditSource: v.optional(v.string()),
};

export const refundRequestValidator = v.object({
  ...systemFields('refund_requests'),
  ...refundRequestFields,
});

/** One refund as Stripe reports it now, reduced to what Braket stores. */
export const stripeRefundSnapshotValidator = v.object({
  stripeRefundId: v.string(),
  status: literals('pending', 'succeeded', 'failed'),
  amountCents: v.number(),
  /** When Stripe made it. Stripe's clock only has seconds. */
  createdAtSeconds: v.number(),
  failureReason: v.optional(v.string()),
  // From Stripe metadata, which anyone with dashboard access can edit.
  requestId: v.optional(v.string()),
  processorFeeCents: v.optional(v.number()),
  platformFeeCents: v.optional(v.number()),
  connectedAccountNetCents: v.optional(v.number()),
  /** What Stripe put back on the account after the refund failed. */
  returnedNetCents: v.optional(v.number()),
});
export type StripeRefundSnapshot = Infer<typeof stripeRefundSnapshotValidator>;

export const adminRefundScopeValidator = v.union(
  v.object({kind: v.literal('unused')}),
  v.object({kind: v.literal('all')}),
  v.object({kind: v.literal('ticket'), ticketId: v.id('tickets')}),
);
export type AdminRefundScope = Infer<typeof adminRefundScopeValidator>;
