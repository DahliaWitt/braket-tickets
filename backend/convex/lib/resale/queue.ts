import type {UpdateEventInput} from '../events/writes';
import {internal} from '../../_generated/api';
import type {Doc} from '../../_generated/dataModel';
import type {MutationCtx} from '../../_generated/server';
import {resaleCancelledTemplate} from '../../email/templates';
import {guardEmailDedup} from '../email_dedup';
import {enqueueEmailDelivery} from '../email_delivery_wrapper';
import {MANAGEMENT_DATASET_LIMITS} from '../management_limits';
import {throwInvalidInput} from '../errors';
import {
  assertValidListingTransition,
  buildCancellationPatch,
} from '../resale_listing_transitions';

const BATCH_SIZE = 40;

export function acceptsResalePurchases(event: Doc<'events'>) {
  return event.resaleEnabled || event.resaleQueueOpen || false;
}

export async function resaleQueuePatch(
  ctx: MutationCtx,
  event: Doc<'events'>,
  enabled: boolean | undefined,
  confirmation: UpdateEventInput['cancelResaleQueue'],
): Promise<Partial<Doc<'events'>>> {
  if (enabled === undefined && !confirmation) return {};
  const active = (status: 'listed' | 'pending') =>
    ctx.db
      .query('resale_listings')
      .withIndex('by_event_status', (q) =>
        q.eq('eventId', event._id).eq('status', status),
      );
  if (!confirmation) {
    const first = await active('listed').first();
    if (first && first._creationTime <= (event.resaleCancelledThrough ?? 0)) {
      throwInvalidInput('Wait for the queue cancellation to finish.');
    }
    return {
      resaleQueueOpen:
        !enabled && !!(first || (await active('pending').first())),
    };
  }

  const {count: confirmedSize, newestCreationTime} = confirmation;
  if (
    enabled !== false ||
    !Number.isSafeInteger(confirmedSize) ||
    confirmedSize < 1 ||
    confirmedSize > MANAGEMENT_DATASET_LIMITS.resaleListings
  ) {
    throwInvalidInput('Confirm the number of listings to cancel.');
  }
  const [listed, pending] = await Promise.all([
    active('listed')
      .order('desc')
      .take(confirmedSize + 1),
    active('pending')
      .order('desc')
      .take(confirmedSize + 1),
  ]);
  const newest = Math.max(
    listed[0]?._creationTime ?? 0,
    pending[0]?._creationTime ?? 0,
  );
  if (
    listed.length + pending.length !== confirmedSize ||
    newest !== newestCreationTime
  ) {
    throwInvalidInput('The queue changed. Refresh and confirm again.');
  }
  // Capture actual creation times, including fractional milliseconds. A hold
  // released after resale reopens still belongs to the cancelled queue.
  return {
    resaleQueueOpen: false,
    resaleCancelledThrough: Math.max(event.resaleCancelledThrough ?? 0, newest),
  };
}

export async function cancelQueuedListing(
  ctx: MutationCtx,
  event: Doc<'events'>,
  listing: Doc<'resale_listings'>,
) {
  assertValidListingTransition(listing.status, 'cancelled');
  await ctx.db.patch(
    'resale_listings',
    listing._id,
    buildCancellationPatch({now: Date.now()}),
  );
  const seller = await ctx.db.get('users', listing.sellerId);
  const email = seller?.email?.trim();
  if (!email || (await guardEmailDedup(ctx, `resale-cancelled:${listing._id}`)))
    return;
  await enqueueEmailDelivery(
    ctx,
    {to: email, ...resaleCancelledTemplate(event.title)},
    {
      source: 'ticket',
      sourceId: listing._id,
      recipient: email,
    },
  );
}

export async function cancelQueuedListings(
  ctx: MutationCtx,
  event: Doc<'events'>,
) {
  const through = event.resaleCancelledThrough;
  if (through === undefined) return;
  const rows = await ctx.db
    .query('resale_listings')
    .withIndex('by_event_status', (q) =>
      q
        .eq('eventId', event._id)
        .eq('status', 'listed')
        .lte('_creationTime', through),
    )
    .take(BATCH_SIZE + 1);
  for (const row of rows.slice(0, BATCH_SIZE))
    await cancelQueuedListing(ctx, event, row);
  if (rows.length > BATCH_SIZE) {
    await ctx.scheduler.runAfter(
      0,
      internal.resale.listings.continueQueueCancellation,
      {eventId: event._id},
    );
  }
}
