import {ShardedCounter} from '@convex-dev/sharded-counter';
import {components} from '../../_generated/api';
import type {Id} from '../../_generated/dataModel';
import type {MutationCtx, QueryCtx} from '../../_generated/server';

const ORGANIZER_MEMBER_COUNT_SHARDS = 4;

type OrganizerMemberCounterKey = `organizer-member:${Id<'organizers'>}`;

type CounterReadCtx = Pick<QueryCtx | MutationCtx, 'runQuery'>;
type CounterWriteCtx = Pick<MutationCtx, 'runQuery' | 'runMutation'>;

function createOrganizerMemberCounter(): ShardedCounter<OrganizerMemberCounterKey> {
  // Instantiate per call rather than at module scope: ShardedCounter caches a
  // `stickyShard` per key on the instance before commit, which would pin warm
  // isolates, OCC retries, and convex-test runs onto one shard.
  return new ShardedCounter<OrganizerMemberCounterKey>(
    components.shardedCounter,
    {
      defaultShards: ORGANIZER_MEMBER_COUNT_SHARDS,
    },
  );
}

function organizerMemberCounterKey(
  organizerId: Id<'organizers'>,
): OrganizerMemberCounterKey {
  return `organizer-member:${organizerId}`;
}

export async function incrementOrganizerMemberCount(
  ctx: CounterWriteCtx,
  organizerId: Id<'organizers'>,
): Promise<void> {
  await createOrganizerMemberCounter().inc(
    ctx,
    organizerMemberCounterKey(organizerId),
  );
}

export async function decrementOrganizerMemberCount(
  ctx: CounterWriteCtx,
  organizerId: Id<'organizers'>,
): Promise<void> {
  await createOrganizerMemberCounter().dec(
    ctx,
    organizerMemberCounterKey(organizerId),
  );
}

/**
 * Returns the organizer's active direct member count from `@convex-dev/sharded-counter`.
 * Clamped at 0 so a revocation before `migrations:backfillOrganizerMemberCounts`
 * completes never displays a negative member count.
 */
export async function getOrganizerMemberCount(
  ctx: CounterReadCtx,
  organizerId: Id<'organizers'>,
): Promise<number> {
  const count = await createOrganizerMemberCounter().count(
    ctx,
    organizerMemberCounterKey(organizerId),
  );
  return Math.max(0, count);
}

/**
 * Reconciles an organizer's sharded member counter to `targetCount` by adding
 * the signed difference (`targetCount - rawCurrent`). Idempotent no-op when
 * already aligned.
 */
export async function reconcileOrganizerMemberCount(
  ctx: CounterWriteCtx,
  organizerId: Id<'organizers'>,
  targetCount: number,
): Promise<boolean> {
  const counter = createOrganizerMemberCounter();
  const key = organizerMemberCounterKey(organizerId);
  const currentCount = await counter.count(ctx, key);
  const delta = targetCount - currentCount;
  if (delta === 0) {
    return false;
  }
  await counter.add(ctx, key, delta);
  return true;
}
