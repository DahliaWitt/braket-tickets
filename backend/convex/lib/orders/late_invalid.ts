import type {Doc, Id} from '../../_generated/dataModel';
import type {MutationCtx} from '../../_generated/server';
import {throwOrderError} from './access';
import {
  appendFinancialEvent,
  findExistingOrderFinancialEvent,
} from './financial_events';
import {sumPaidRefundCents} from './financial_reporting';
import {patchOrderState} from './release';
import {generateStripeIdempotencyKey} from '../payments/refunds';
import {
  insertRefundRequest,
  listOrderRefundRequests,
} from '../payments/refund_requests';

/** Nothing is left to do on the checkout once Stripe has taken the refund. */
export async function settleCheckoutSessionState(
  ctx: MutationCtx,
  order: Doc<'ticket_orders'>,
): Promise<void> {
  if (
    order.stripeCheckoutSessionId !== undefined ||
    order.stripeCheckoutSessionState !== undefined
  ) {
    await ctx.db.patch('ticket_orders', order._id, {
      stripeCheckoutSessionState: 'settled',
    });
  }
}

export async function markLateInvalidRefundedState(
  ctx: MutationCtx,
  args: {
    orderId: Id<'ticket_orders'>;
    stripeRefundId?: string;
    stripeEventId?: string;
    refundedAmountCents: number;
    processorFeeCents?: number;
    platformFeeCents?: number;
    connectedAccountNetCents?: number;
    now?: number;
  },
): Promise<void> {
  const order = await ctx.db.get('ticket_orders', args.orderId);
  if (!order) {
    return;
  }

  // Idempotent via stripeRefundId (or stripeEventId) dedupe in appendFinancialEvent.
  await appendFinancialEvent(ctx.db, {
    orderId: order._id,
    eventId: order.eventId,
    kind: 'payment_refunded',
    amountCents: args.refundedAmountCents,
    stripePaymentIntentId: order.stripePaymentIntentId,
    stripeChargeId: order.stripeChargeId,
    stripeRefundId: args.stripeRefundId,
    stripeEventId: args.stripeEventId,
    processorFeeCents: args.processorFeeCents,
    platformFeeCents: args.platformFeeCents,
    connectedAccountNetCents: args.connectedAccountNetCents,
    occurredAt: args.now,
  });

  await settleCheckoutSessionState(ctx, order);
}

/**
 * Releases an order that was paid for but can't be filled, and records the
 * refund the buyer is owed in the same transaction.
 */
export async function prepareLateInvalidRefundState(
  ctx: MutationCtx,
  args: {
    orderId: Id<'ticket_orders'>;
    stripeCheckoutSessionId?: string;
    stripePaymentIntentId?: string;
    stripeChargeId?: string;
    stripeEventId?: string;
    now?: number;
  },
): Promise<{
  order: Doc<'ticket_orders'>;
  /** False once Stripe has accepted or refused the refund. */
  refundNeedsSubmitting: boolean;
  refundRequestId?: Id<'refund_requests'>;
  refundedAmountCents: number;
  stripePaymentIntentId?: string;
  stripeChargeId?: string;
}> {
  const order = await ctx.db.get('ticket_orders', args.orderId);
  if (!order) {
    throwOrderError('INVALID_STATE', 'Order not found');
  }

  const now = args.now ?? Date.now();
  const resolvedSessionId =
    order.stripeCheckoutSessionId ?? args.stripeCheckoutSessionId;
  let nextSessionState = order.stripeCheckoutSessionState;
  if (
    resolvedSessionId !== undefined &&
    (nextSessionState === undefined || nextSessionState === 'creating')
  ) {
    nextSessionState = 'active';
  }

  await patchOrderState(ctx.db, order, {
    state: 'released',
    releaseReason: 'late_invalid',
    releasedAt: order.releasedAt ?? now,
    stripeCheckoutSessionId: resolvedSessionId,
    stripeCheckoutSessionState: nextSessionState,
    stripePaymentIntentId:
      args.stripePaymentIntentId ?? order.stripePaymentIntentId,
    stripeChargeId: args.stripeChargeId ?? order.stripeChargeId,
  });

  const existingLateInvalidEvent = await findExistingOrderFinancialEvent(
    ctx.db,
    {
      orderId: order._id,
      kind: 'late_payment_after_release',
    },
  );
  if (!existingLateInvalidEvent) {
    await appendFinancialEvent(ctx.db, {
      orderId: order._id,
      eventId: order.eventId,
      kind: 'late_payment_after_release',
      amountCents: order.amountCents,
      stripePaymentIntentId:
        args.stripePaymentIntentId ?? order.stripePaymentIntentId,
      stripeChargeId: args.stripeChargeId ?? order.stripeChargeId,
      stripeEventId: args.stripeEventId,
      occurredAt: now,
    });
  }

  const updatedOrder = await ctx.db.get('ticket_orders', order._id);
  if (!updatedOrder) {
    throwOrderError('INVALID_STATE', 'Order could not be reloaded');
  }

  const financialEvents: Doc<'order_financial_events'>[] = [];
  for await (const financialEvent of ctx.db
    .query('order_financial_events')
    .withIndex('by_order', (q) => q.eq('orderId', order._id))) {
    financialEvents.push(financialEvent);
  }
  const remainingCents =
    order.amountCents - sumPaidRefundCents(financialEvents);
  const requests = await listOrderRefundRequests(ctx.db, order._id);
  const existing = requests.find(
    (request) => request.kind === 'late_payment' && request.status !== 'closed',
  );

  let refundRequestId = existing?._id;
  let refundNeedsSubmitting = existing?.status === 'queued';
  if (!existing && remainingCents > 0) {
    refundNeedsSubmitting = true;
    if (updatedOrder.stripePaymentIntentId) {
      refundRequestId = await insertRefundRequest(ctx.db, updatedOrder, {
        kind: 'late_payment',
        amountCents: remainingCents,
        ticketIds: [],
        idempotencyKey: generateStripeIdempotencyKey(
          order._id,
          'late-invalid-refund',
        ),
      });
    }
  }
  if (remainingCents <= 0) await settleCheckoutSessionState(ctx, updatedOrder);

  return {
    order: updatedOrder,
    refundNeedsSubmitting,
    refundRequestId,
    refundedAmountCents: order.amountCents,
    stripePaymentIntentId:
      args.stripePaymentIntentId ?? updatedOrder.stripePaymentIntentId,
    stripeChargeId: args.stripeChargeId ?? updatedOrder.stripeChargeId,
  };
}
