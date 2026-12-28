'use node';

/* eslint-disable @convex-dev/import-wrong-runtime -- importer is 'use node'; plugin heuristic misses that. Same pattern as stripe/actions.ts. */

import type Stripe from 'stripe';
import type {ActionCtx} from '../../_generated/server';
import type {Doc, Id} from '../../_generated/dataModel';
import {internal} from '../../_generated/api';
import {isTestEnvironment} from '../../lib/environment';
import {logger} from '../../lib/logger';
import {
  MAX_REFUND_METADATA_TICKETS,
  REFUND_REQUEST_METADATA_KEY,
  REFUND_TICKETS_METADATA_KEY,
} from '../../lib/payments/refunds';
import type {StripeRefundSnapshot} from '../../lib/payments/refund_request_validators';
import {withRetry} from '../../lib/resilience';
import {summarizeStripeError} from '../../lib/stripe';
import {getStripeClient} from '../../lib/stripe_node';
import {
  extractBalanceTransactionLedgerFields,
  resolveExpandedBalanceTransaction,
} from './settlement';

type RefundSyncCtx = Pick<ActionCtx, 'runMutation'>;
type RefundedOrder = Pick<
  Doc<'ticket_orders'>,
  '_id' | 'connectedAccountId'
> & {
  stripePaymentIntentId: string;
};

const REFUND_EXPAND = [
  'balance_transaction',
  'failure_balance_transaction',
] as const;

function snapshotStatus(
  status: Stripe.Refund['status'],
): StripeRefundSnapshot['status'] {
  switch (status) {
    case 'pending':
    case 'requires_action':
      return 'pending';
    case 'failed':
    case 'canceled':
      return 'failed';
    default:
      return 'succeeded';
  }
}

function toSnapshot(refund: Stripe.Refund): StripeRefundSnapshot {
  const taken = resolveExpandedBalanceTransaction(refund.balance_transaction);
  const returned = resolveExpandedBalanceTransaction(
    refund.failure_balance_transaction,
  );
  const status = snapshotStatus(refund.status);
  const failureReason = refund.failure_reason ?? refund.status ?? undefined;
  const requestId = refund.metadata?.[REFUND_REQUEST_METADATA_KEY];
  const ticketIds = refund.metadata?.[REFUND_TICKETS_METADATA_KEY];
  return {
    stripeRefundId: refund.id,
    status,
    amountCents: refund.amount,
    metadataTicketIds: ticketIds ? ticketIds.split(',') : [],
    ...(requestId ? {requestId} : {}),
    ...(status === 'failed' && failureReason ? {failureReason} : {}),
    ...(taken ? pickLedgerFields(taken) : {}),
    ...(returned ? {returnedNetCents: returned.net} : {}),
  };
}

function pickLedgerFields(balanceTransaction: Stripe.BalanceTransaction) {
  const {processorFeeCents, platformFeeCents, connectedAccountNetCents} =
    extractBalanceTransactionLedgerFields(balanceTransaction);
  return {processorFeeCents, platformFeeCents, connectedAccountNetCents};
}

/**
 * Reads every refund Stripe has for the order's payment and applies it. Returns
 * whether one is still missing the fee details Stripe adds a moment later.
 */
export async function syncOrderRefundsFromStripe(
  ctx: RefundSyncCtx,
  stripe: Stripe,
  order: RefundedOrder,
): Promise<{isMissingBalance: boolean}> {
  const refunds: Stripe.Refund[] = [];
  const options = order.connectedAccountId
    ? {stripeAccount: order.connectedAccountId}
    : undefined;
  let page: Stripe.ApiList<Stripe.Refund> | undefined;
  do {
    page = await stripe.refunds.list(
      {
        payment_intent: order.stripePaymentIntentId,
        limit: 100,
        expand: REFUND_EXPAND.map((field) => `data.${field}`),
        ...(page ? {starting_after: page.data.at(-1)!.id} : {}),
      },
      options,
    );
    refunds.push(...page.data);
  } while (page.has_more);

  // Stripe lists the newest refund first.
  const snapshots = refunds.reverse().map(toSnapshot);
  const isMissingFees = (refund: StripeRefundSnapshot) =>
    refund.status === 'succeeded' &&
    refund.connectedAccountNetCents === undefined;
  // A refund Braket did not ask for waits for its fee details, because nothing
  // else would bring them later. Braket's own refunds are applied at once.
  const ready = snapshots.filter(
    (refund) => !isMissingFees(refund) || refund.requestId !== undefined,
  );
  if (ready.length > 0) {
    await ctx.runMutation(internal.orders.refund_requests.syncStripeRefunds, {
      orderId: order._id,
      refunds: ready,
    });
  }
  return {isMissingBalance: snapshots.some(isMissingFees)};
}

export async function reconcileOrderRefundsImpl(
  ctx: ActionCtx,
  args: {orderId: Id<'ticket_orders'>},
): Promise<null> {
  if (isTestEnvironment()) return null;
  const order = await ctx.runQuery(internal.orders.core.getInternal, args);
  const stripePaymentIntentId = order?.stripePaymentIntentId;
  if (!order || !stripePaymentIntentId) return null;
  await withRetry(() =>
    syncOrderRefundsFromStripe(ctx, getStripeClient(), {
      ...order,
      stripePaymentIntentId,
    }),
  );
  return null;
}

/** True only when Stripe answered that it will not make this refund. */
function isRefusal(error: unknown): error is Stripe.errors.StripeError {
  // An idempotency, rate limit, auth or server error says nothing about whether
  // a refund exists, so those leave the request queued.
  return (
    error instanceof Error &&
    'type' in error &&
    (error.type === 'StripeInvalidRequestError' ||
      error.type === 'StripeCardError')
  );
}

/**
 * Asks Stripe to pay one recorded refund. Safe to call again at any time: it
 * first looks for refunds Stripe already made, then sends the same key.
 *
 * Throws when Stripe's answer is unknown. The request stays `queued`, and the
 * sweep calls this again.
 */
export async function submitRefundRequestImpl(
  ctx: ActionCtx,
  args: {requestId: Id<'refund_requests'>},
): Promise<null> {
  const request = await ctx.runQuery(internal.orders.refund_requests.get, args);
  if (request?.status !== 'queued') return null;

  if (isTestEnvironment()) {
    await ctx.runMutation(internal.orders.refund_requests.syncStripeRefunds, {
      orderId: request.orderId,
      refunds: [
        {
          stripeRefundId: `re_mock_${request.idempotencyKey}`,
          status: 'succeeded',
          amountCents: request.amountCents,
          requestId: request._id,
          metadataTicketIds: [],
        },
      ],
    });
    return null;
  }

  const stripe = getStripeClient();
  const order: RefundedOrder = {
    _id: request.orderId,
    connectedAccountId: request.connectedAccountId,
    stripePaymentIntentId: request.stripePaymentIntentId,
  };
  await withRetry(() => syncOrderRefundsFromStripe(ctx, stripe, order));
  const amountCents = await ctx.runMutation(
    internal.orders.refund_requests.beginSubmission,
    args,
  );
  if (amountCents === null) return null;

  let refund: Stripe.Refund;
  try {
    refund = await withRetry(
      () =>
        stripe.refunds.create(
          {
            payment_intent: request.stripePaymentIntentId,
            amount: amountCents,
            expand: [...REFUND_EXPAND],
            reason: 'requested_by_customer',
            metadata: {
              [REFUND_REQUEST_METADATA_KEY]: request._id,
              ...(request.kind === 'admin' && request.ticketIds.length > 0
                ? {
                    [REFUND_TICKETS_METADATA_KEY]: request.ticketIds
                      .slice(0, MAX_REFUND_METADATA_TICKETS)
                      .join(','),
                  }
                : {}),
            },
            // Direct charges only: give the organizer back Braket's fee too.
            ...(request.connectedAccountId
              ? {refund_application_fee: true}
              : {}),
          },
          {
            idempotencyKey: request.idempotencyKey,
            ...(request.connectedAccountId
              ? {stripeAccount: request.connectedAccountId}
              : {}),
          },
        ),
      {
        onRetry: (attempt, error) => {
          logger.warn('stripe', `Refund create retry ${attempt}`, error);
        },
      },
    );
  } catch (error: unknown) {
    if (!isRefusal(error)) {
      logger.warn(
        'stripe',
        'Refund result unknown; it stays queued',
        summarizeStripeError(error),
        {requestId: request._id},
      );
      throw error;
    }
    await ctx.runMutation(internal.orders.refund_requests.recordRejected, {
      requestId: request._id,
      reason: error.code ?? error.message,
    });
    return null;
  }

  await ctx.runMutation(internal.orders.refund_requests.syncStripeRefunds, {
    orderId: request.orderId,
    refunds: [{...toSnapshot(refund), requestId: request._id}],
  });
  return null;
}
