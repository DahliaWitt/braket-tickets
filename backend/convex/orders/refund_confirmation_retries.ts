import {v} from 'convex/values';
import {internal} from '../_generated/api';
import {internalMutation} from '../_generated/server';
import {logger} from '../lib/logger';
import {guardAndEnqueueRefundConfirmation} from '../lib/orders/refund_confirmation';
import {REFUND_CONFIRMATION_MAX_ATTEMPTS} from '../lib/orders/validators';

const RETRY_BATCH_SIZE = 25;

/**
 * Re-enqueue refund confirmations parked by `applyExternalRefundHandler`
 * after an in-transaction enqueue failure. Runs from the
 * `retry pending refund confirmations` cron. Each row is re-guarded on its
 * original dedup key, so a confirmation that went out by another path is
 * dropped instead of sent twice.
 *
 * Pass `retryId` to force one row through regardless of its attempt count
 * (operator recovery for rows that exhausted the automatic attempts).
 */
export const retryPendingRefundConfirmations = internalMutation({
  args: {retryId: v.optional(v.id('refundConfirmationRetries'))},
  returns: v.object({enqueued: v.number(), failed: v.number()}),
  handler: async (ctx, args) => {
    const rows = args.retryId
      ? [await ctx.db.get('refundConfirmationRetries', args.retryId)].filter(
          (row) => row !== null,
        )
      : await ctx.db
          .query('refundConfirmationRetries')
          .withIndex('by_attempts', (q) =>
            q.lt('attempts', REFUND_CONFIRMATION_MAX_ATTEMPTS),
          )
          .take(RETRY_BATCH_SIZE);

    let enqueued = 0;
    let failed = 0;
    for (const row of rows) {
      const {result, error} = await guardAndEnqueueRefundConfirmation(ctx, {
        orderId: row.orderId,
        dedupKey: row.dedupKey,
        sourceId: row.sourceId,
        recipient: row.recipient,
        subject: row.subject,
        html: row.html,
      });
      if (result !== 'failed') {
        await ctx.db.delete('refundConfirmationRetries', row._id);
        if (result === 'enqueued') enqueued += 1;
        continue;
      }
      failed += 1;
      const attempts = row.attempts + 1;
      await ctx.db.patch('refundConfirmationRetries', row._id, {
        attempts,
        lastError: error ?? 'unknown enqueue error',
        lastFailedAt: Date.now(),
      });
      if (attempts >= REFUND_CONFIRMATION_MAX_ATTEMPTS) {
        logger.error(
          'payments',
          'Refund confirmation retries exhausted; operator action required',
          {retryId: row._id, orderId: row.orderId, sourceId: row.sourceId},
        );
      }
    }
    return {enqueued, failed};
  },
});

const EXHAUSTED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const CLEANUP_BATCH_SIZE = 100;

/**
 * Delete parked refund confirmations that exhausted their automatic
 * attempts more than 30 days ago. They hold the buyer's address and the
 * rendered email, so they must not live forever; by then the operator
 * window for a forced retry has passed. Runs from the
 * `cleanup exhausted refund confirmation retries` cron.
 */
export const cleanupExhaustedRefundConfirmations = internalMutation({
  args: {
    cursor: v.optional(v.union(v.string(), v.null())),
    // Set by the first (cron) run and carried through every continuation.
    // A pagination cursor is only valid against the exact index range it
    // came from, so recomputing the cutoff from each run's own clock would
    // make the next page throw an invalid-cursor error.
    cutoff: v.optional(v.number()),
  },
  returns: v.object({deleted: v.number()}),
  handler: async (ctx, args) => {
    const cutoff = args.cutoff ?? Date.now() - EXHAUSTED_RETENTION_MS;
    // Walk every row older than the cutoff, oldest failure first, carrying
    // the cursor across runs so rows still being retried can never pin the
    // scan on one page.
    const page = await ctx.db
      .query('refundConfirmationRetries')
      .withIndex('by_lastFailedAt', (q) => q.lt('lastFailedAt', cutoff))
      .paginate({numItems: CLEANUP_BATCH_SIZE, cursor: args.cursor ?? null});
    let deleted = 0;
    for (const row of page.page) {
      if (row.attempts >= REFUND_CONFIRMATION_MAX_ATTEMPTS) {
        await ctx.db.delete('refundConfirmationRetries', row._id);
        deleted += 1;
      }
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(
        0,
        internal.orders.refund_confirmation_retries
          .cleanupExhaustedRefundConfirmations,
        {cursor: page.continueCursor, cutoff},
      );
    }
    return {deleted};
  },
});
