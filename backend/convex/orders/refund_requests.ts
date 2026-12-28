import {v} from 'convex/values';
import {internalMutation, internalQuery} from '../_generated/server';
import {
  adminRefundScopeValidator,
  refundRequestValidator,
  stripeRefundSnapshotValidator,
} from '../lib/payments/refund_request_validators';
import {
  beginRefundSubmissionHandler,
  closeFailedRefundHandler,
  openAdminRefundHandler,
  recordRefundRejectedHandler,
  retryFailedRefundHandler,
  sweepRefundRequestsHandler,
  syncStripeRefundsHandler,
} from './_impl/refund_requests';

export const get = internalQuery({
  args: {requestId: v.id('refund_requests')},
  returns: v.nullable(refundRequestValidator),
  handler: async (ctx, args) =>
    await ctx.db.get('refund_requests', args.requestId),
});

export const openAdminRefund = internalMutation({
  args: {
    orderId: v.id('ticket_orders'),
    scope: adminRefundScopeValidator,
    requestedBy: v.id('users'),
  },
  returns: v.object({
    requestId: v.nullable(v.id('refund_requests')),
    amountCents: v.number(),
    ticketCount: v.number(),
    lostProcessingFeeCents: v.number(),
  }),
  handler: openAdminRefundHandler,
});

export const beginSubmission = internalMutation({
  args: {requestId: v.id('refund_requests')},
  returns: v.nullable(v.number()),
  handler: beginRefundSubmissionHandler,
});

export const recordRejected = internalMutation({
  args: {requestId: v.id('refund_requests'), reason: v.string()},
  returns: v.null(),
  handler: recordRefundRejectedHandler,
});

/** Applies everything Stripe reports for an order's payment, oldest first. */
export const syncStripeRefunds = internalMutation({
  args: {
    orderId: v.id('ticket_orders'),
    refunds: v.array(stripeRefundSnapshotValidator),
  },
  returns: v.null(),
  handler: syncStripeRefundsHandler,
});

/** @internal Run by operators. See docs/runbooks/payments.md. */
export const retryFailed = internalMutation({
  args: {requestId: v.id('refund_requests')},
  returns: v.id('refund_requests'),
  handler: retryFailedRefundHandler,
});

/** @internal Run by operators. See docs/runbooks/payments.md. */
export const closeFailed = internalMutation({
  args: {requestId: v.id('refund_requests'), note: v.string()},
  returns: v.null(),
  handler: closeFailedRefundHandler,
});

export const sweep = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => await sweepRefundRequestsHandler(ctx),
});
