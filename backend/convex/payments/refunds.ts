import {v, type Infer} from 'convex/values';
import {action, internalQuery, type ActionCtx} from '../_generated/server';
import type {Id} from '../_generated/dataModel';
import {internal} from '../_generated/api';
import {logger} from '../lib/logger';
import {throwInvalidState, throwNotFound} from '../lib/errors';
import type {AdminRefundScope} from '../lib/payments/refund_request_validators';
import {
  refundResultValidator,
  refundTicketResultValidator,
} from '../lib/payments/validators';
import {
  requireRefundOrderAction,
  requireRefundTicketAction,
} from '../lib/payments/refund_processing';
import {loadOrderFinancial} from '../lib/orders/financial_reporting';

const orderFinancialResultValidator = v.object({
  orderId: v.id('ticket_orders'),
  eventId: v.id('events'),
  capturedAmountCents: v.number(),
  refundedAmountCents: v.number(),
  originalProcessorFeeCents: v.number(),
  processorFeeCents: v.number(),
});

/**
 * Records what an admin asked to refund, then asks Stripe to pay it. `pending`
 * means the refund is on its way or its result is not known yet. Braket keeps
 * following it either way, so nobody has to press the button again.
 */
async function refundForAdmin(
  ctx: ActionCtx,
  args: {
    orderId: Id<'ticket_orders'>;
    scope: AdminRefundScope;
    requestedBy: Id<'users'>;
  },
): Promise<{
  success: boolean;
  status: 'succeeded' | 'pending';
  refundedAmount: number;
  ticketsRefunded: number;
  lostProcessingFee: number;
}> {
  // Pick up refunds made in Stripe first, so the amount below is still owed.
  await ctx.runAction(internal.stripe.actions.reconcileOrderRefunds, {
    orderId: args.orderId,
  });
  const opened = await ctx.runMutation(
    internal.orders.refund_requests.openAdminRefund,
    args,
  );
  const result = {
    success: true,
    status: 'succeeded' as 'succeeded' | 'pending',
    refundedAmount: opened.amountCents,
    ticketsRefunded: opened.ticketCount,
    lostProcessingFee: opened.lostProcessingFeeCents,
  };
  const {requestId} = opened;
  if (!requestId) return result;

  try {
    await ctx.runAction(internal.stripe.actions.submitRefundRequest, {
      requestId,
    });
  } catch (error: unknown) {
    logger.warn(
      'payments',
      'Refund result unknown; the sweep will check Stripe again',
      {requestId, error},
    );
  }
  const request = await ctx.runQuery(internal.orders.refund_requests.get, {
    requestId,
  });
  if (request?.status === 'succeeded') return result;
  if (request?.status === 'queued' || request?.status === 'pending') {
    return {...result, status: 'pending'};
  }
  if (request?.replacesRequestIds?.length) {
    throwInvalidState(
      "Stripe won't refund this card again. Contact Braket support to pay the buyer another way.",
    );
  }
  throwInvalidState(
    `Stripe did not accept this refund: ${request?.failureReason ?? 'unknown reason'}`,
  );
}

export const getOrderFinancialInternal = internalQuery({
  args: {orderId: v.id('ticket_orders')},
  returns: v.nullable(orderFinancialResultValidator),
  handler: async (ctx, args) => {
    const financial = await loadOrderFinancial(ctx.db, args.orderId);
    if (!financial) return null;

    return {
      orderId: financial.orderId,
      eventId: financial.eventId,
      capturedAmountCents: financial.capturedAmountCents,
      refundedAmountCents: financial.refundedAmountCents,
      originalProcessorFeeCents: financial.originalProcessorFeeCents,
      processorFeeCents: financial.processorFeeCents,
    };
  },
});

// Resolve the organizer that owns an order, via the order's event.
// Used by `requireRefundOrderAction` in refund_processing to gate
// refund actions on community-admin access (not just root-admin).
export const _getOrderOrganizer = internalQuery({
  args: {orderId: v.id('ticket_orders')},
  returns: v.nullable(v.id('organizers')),
  handler: async (ctx, args) => {
    const order = await ctx.db.get('ticket_orders', args.orderId);
    if (!order) return null;
    const event = await ctx.db.get('events', order.eventId);
    return event?.organizerId ?? null;
  },
});

// Resolve the order a ticket belongs to. Used by
// `requireRefundTicketAction` for single-ticket refund authz.
export const _getTicketOrderId = internalQuery({
  args: {ticketId: v.id('tickets')},
  returns: v.nullable(v.id('ticket_orders')),
  handler: async (ctx, args) => {
    const ticket = await ctx.db.get('tickets', args.ticketId);
    return ticket?.orderId ?? null;
  },
});

/**
 * Initiates a partial refund for unused tickets in an order.
 *
 * This admin-only action refunds only valid tickets. Used tickets are preserved
 * to maintain attendance records.
 */
export const refund = action({
  args: {
    orderId: v.id('ticket_orders'),
  },
  returns: refundResultValidator,
  handler: async (ctx, args): Promise<Infer<typeof refundResultValidator>> => {
    const requestedBy = await requireRefundOrderAction(ctx, args.orderId);
    return await refundForAdmin(ctx, {
      orderId: args.orderId,
      scope: {kind: 'unused'},
      requestedBy,
    });
  },
});

/**
 * Force refund the remaining order balance regardless of ticket usage. Also
 * pays again any refund on the order that failed.
 */
export const forceRefundAll = action({
  args: {
    orderId: v.id('ticket_orders'),
  },
  returns: refundResultValidator,
  handler: async (ctx, args): Promise<Infer<typeof refundResultValidator>> => {
    const requestedBy = await requireRefundOrderAction(ctx, args.orderId);
    return await refundForAdmin(ctx, {
      orderId: args.orderId,
      scope: {kind: 'all'},
      requestedBy,
    });
  },
});

/**
 * Refund a single ticket and mark it as refunded.
 */
export const refundTicket = action({
  args: {ticketId: v.id('tickets')},
  returns: refundTicketResultValidator,
  handler: async (
    ctx,
    args,
  ): Promise<Infer<typeof refundTicketResultValidator>> => {
    const requestedBy = await requireRefundTicketAction(ctx, args.ticketId);
    const orderId = await ctx.runQuery(
      internal.payments.refunds._getTicketOrderId,
      {ticketId: args.ticketId},
    );
    if (!orderId) throwNotFound('Order');
    const {ticketsRefunded: _ticketsRefunded, ...result} = await refundForAdmin(
      ctx,
      {orderId, scope: {kind: 'ticket', ticketId: args.ticketId}, requestedBy},
    );
    return result;
  },
});
