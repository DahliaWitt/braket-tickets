import type {WithoutSystemFields} from 'convex/server';
import type {Doc, Id} from '../_generated/dataModel';
import type {MutationCtx} from '../_generated/server';

/**
 * Seeds a payout batch and its allocations with chosen ages and statuses. The
 * production `createPayoutIntent` always creates a pending batch stamped with
 * the current time, so it cannot produce a stale one. Allocations take their
 * account, payout ID and times from the batch.
 */
export async function insertSeedPayoutBatch(
  ctx: MutationCtx,
  batch: Omit<WithoutSystemFields<Doc<'payout_batches'>>, 'currency'>,
  allocations: Array<
    Pick<Doc<'payout_allocations'>, 'eventId' | 'amountCents' | 'status'>
  > = [],
): Promise<Id<'payout_batches'>> {
  /* eslint-disable no-raw-db-mutations/no-raw-db-mutation -- Test seed helper: old and half-finished payouts */
  const batchId = await ctx.db.insert('payout_batches', {
    ...batch,
    currency: 'usd',
  });
  for (const allocation of allocations) {
    await ctx.db.insert('payout_allocations', {
      ...allocation,
      batchId,
      connectedAccountId: batch.connectedAccountId,
      stripePayoutId: batch.stripePayoutId,
      createdAt: batch.createdAt,
      confirmedAt: batch.confirmedAt,
    });
  }
  /* eslint-enable no-raw-db-mutations/no-raw-db-mutation */
  return batchId;
}

/**
 * Seeds the record of a received Stripe webhook with a chosen age and status.
 * Production stamps these rows with the current time.
 */
export async function insertSeedWebhookClaim(
  ctx: MutationCtx,
  claim: Pick<
    Doc<'stripe_webhook_events'>,
    | 'stripeEventId'
    | 'status'
    | 'claimedAt'
    | 'completedAt'
    | 'failedAt'
    | 'failureReason'
  >,
): Promise<Id<'stripe_webhook_events'>> {
  // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Test seed helper: chosen claim ages and statuses
  return await ctx.db.insert('stripe_webhook_events', {
    stripeEventType: 'checkout.session.completed',
    attempts: 1,
    ...claim,
  });
}
