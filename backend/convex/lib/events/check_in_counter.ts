import {ShardedCounter} from '@convex-dev/sharded-counter';
import {components} from '../../_generated/api';
import type {Id} from '../../_generated/dataModel';
import type {MutationCtx, QueryCtx} from '../../_generated/server';

const EVENT_CHECK_IN_SHARDS = 16;

type EventCheckInCounterKey = `event-check-in:${Id<'events'>}`;

type CounterReadCtx = Pick<QueryCtx | MutationCtx, 'runQuery'>;
type CounterWriteCtx = Pick<MutationCtx, 'runQuery' | 'runMutation'>;

function createEventCheckInCounter(): ShardedCounter<EventCheckInCounterKey> {
  // Instantiate per call rather than at module scope: ShardedCounter caches a
  // `stickyShard` per key on the instance before the outer mutation commits,
  // which would pin warm isolates, OCC retries, and convex-test runs to one shard.
  return new ShardedCounter<EventCheckInCounterKey>(components.shardedCounter, {
    defaultShards: EVENT_CHECK_IN_SHARDS,
  });
}

function checkInCounterKey(eventId: Id<'events'>): EventCheckInCounterKey {
  return `event-check-in:${eventId}`;
}

export async function incrementEventCheckInCount(
  ctx: CounterWriteCtx,
  eventId: Id<'events'>,
): Promise<void> {
  await createEventCheckInCounter().inc(ctx, checkInCounterKey(eventId));
}

export async function decrementEventCheckInCount(
  ctx: CounterWriteCtx,
  eventId: Id<'events'>,
  ticketCount = 1,
): Promise<void> {
  await createEventCheckInCounter().subtract(
    ctx,
    checkInCounterKey(eventId),
    ticketCount,
  );
}

/**
 * Returns the sharded check-in delta for an event. May be negative when a
 * ticket checked in before the sharded-counter rollout (stored in legacy
 * `events.checkedInCount`) is later reverted.
 */
export async function getEventCheckInCount(
  ctx: CounterReadCtx,
  eventId: Id<'events'>,
): Promise<number> {
  return await createEventCheckInCounter().count(
    ctx,
    checkInCounterKey(eventId),
  );
}
