import type {Id} from '../../_generated/dataModel';
import type {MutationCtx} from '../../_generated/server';
import {enqueueEmailDelivery} from '../email_delivery_wrapper';
import {guardEmailDedup, releaseEmailDedup} from '../email_dedup';
import {logger} from '../logger';

/**
 * Attempts before a parked refund confirmation stops being retried by the
 * cron. The initial in-transaction enqueue counts as attempt 1.
 */
export const REFUND_CONFIRMATION_MAX_ATTEMPTS = 6;

export type RenderedRefundConfirmation = {
  orderId: Id<'ticket_orders'>;
  dedupKey: string;
  sourceId: string;
  recipient: string;
  subject: string;
  html: string;
};

export type RefundConfirmationEnqueueResult =
  'enqueued' | 'duplicate' | 'failed';

/**
 * Guard on the dedup key, then enqueue the rendered refund confirmation.
 *
 * An enqueue error is contained instead of thrown: the dedup key inserted by
 * the guard is released in the same transaction (so it never commits with no
 * email behind it) and the caller decides how to record the failure. Callers
 * run inside refund state application, which must never fail on email
 * plumbing after Stripe has accepted the refund.
 */
export async function guardAndEnqueueRefundConfirmation(
  ctx: MutationCtx,
  email: RenderedRefundConfirmation,
): Promise<{result: RefundConfirmationEnqueueResult; error?: string}> {
  const alreadySent = await guardEmailDedup(ctx, email.dedupKey);
  if (alreadySent) return {result: 'duplicate'};

  try {
    await enqueueEmailDelivery(
      ctx,
      {to: email.recipient, subject: email.subject, html: email.html},
      {
        source: 'refund',
        sourceId: email.sourceId,
        recipient: email.recipient,
        critical: true,
      },
    );
    return {result: 'enqueued'};
  } catch (error) {
    await releaseEmailDedup(ctx, email.dedupKey);
    return {
      result: 'failed',
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Park a refund confirmation whose enqueue failed so the retry cron can send
 * it after the refund state has converged. Idempotent per dedup key: a
 * second failure for the same key updates the existing row.
 */
export async function parkRefundConfirmationForRetry(
  ctx: MutationCtx,
  email: RenderedRefundConfirmation,
  error: string,
): Promise<void> {
  const now = Date.now();
  const existing = await ctx.db
    .query('refundConfirmationRetries')
    .withIndex('by_dedupKey', (q) => q.eq('dedupKey', email.dedupKey))
    .first();
  if (existing) {
    await ctx.db.patch('refundConfirmationRetries', existing._id, {
      attempts: existing.attempts + 1,
      lastError: error,
      lastFailedAt: now,
    });
  } else {
    await ctx.db.insert('refundConfirmationRetries', {
      ...email,
      attempts: 1,
      lastError: error,
      lastFailedAt: now,
    });
  }
  logger.error(
    'payments',
    'Refund confirmation enqueue failed; refund state is unaffected and the email was parked for retry',
    {orderId: email.orderId, sourceId: email.sourceId, error},
  );
}

/**
 * Highest cumulative refunded total (cents) already confirmed to the buyer
 * for this order, or 0 when no refund has been confirmed yet.
 */
export async function loadRefundConfirmationWatermark(
  ctx: MutationCtx,
  orderId: Id<'ticket_orders'>,
): Promise<number> {
  const row = await ctx.db
    .query('refundConfirmationWatermarks')
    .withIndex('by_orderId', (q) => q.eq('orderId', orderId))
    .unique();
  return row?.confirmedCumulativeCents ?? 0;
}

/**
 * Raise the order's confirmation watermark to `cumulativeCents`. Never
 * lowers it: a stale out-of-order webhook reports a smaller cumulative total
 * than one already applied.
 */
export async function advanceRefundConfirmationWatermark(
  ctx: MutationCtx,
  orderId: Id<'ticket_orders'>,
  cumulativeCents: number,
): Promise<void> {
  if (cumulativeCents <= 0) return;
  const row = await ctx.db
    .query('refundConfirmationWatermarks')
    .withIndex('by_orderId', (q) => q.eq('orderId', orderId))
    .unique();
  if (!row) {
    await ctx.db.insert('refundConfirmationWatermarks', {
      orderId,
      confirmedCumulativeCents: cumulativeCents,
    });
    return;
  }
  if (cumulativeCents > row.confirmedCumulativeCents) {
    await ctx.db.patch('refundConfirmationWatermarks', row._id, {
      confirmedCumulativeCents: cumulativeCents,
    });
  }
}
