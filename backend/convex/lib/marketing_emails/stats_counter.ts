import {ShardedCounter} from '@convex-dev/sharded-counter';
import {components} from '../../_generated/api';
import type {Id} from '../../_generated/dataModel';
import type {MutationCtx, QueryCtx} from '../../_generated/server';

const MARKETING_EMAIL_STATS_SHARDS = 16;

export type MarketingDeliveryStats = {
  totalClickCount: number;
  totalOpenCount: number;
  uniqueClickCount: number;
  uniqueOpenCount: number;
};

type MarketingEmailStatKind =
  'total-open' | 'unique-open' | 'total-click' | 'unique-click';

type MarketingEmailStatKey =
  `marketing-email:${Id<'eventMarketingEmails'>}:${MarketingEmailStatKind}`;

type MarketingStatsWriteCtx = Pick<MutationCtx, 'runMutation' | 'runQuery'>;

type MarketingStatsReadCtx = Pick<QueryCtx, 'runQuery'>;

/**
 * Instantiate per call rather than at module scope: ShardedCounter caches a
 * mutable `stickyShard[key]` map on the instance before commit, which can pin
 * reused isolates, OCC retries, and convex-test runs onto one shard and retain
 * unbounded per-campaign keys.
 */
function createMarketingEmailStatsCounter(): ShardedCounter<MarketingEmailStatKey> {
  return new ShardedCounter<MarketingEmailStatKey>(components.shardedCounter, {
    defaultShards: MARKETING_EMAIL_STATS_SHARDS,
  });
}

function marketingEmailStatKey(
  eventMarketingEmailId: Id<'eventMarketingEmails'>,
  kind: MarketingEmailStatKind,
): MarketingEmailStatKey {
  return `marketing-email:${eventMarketingEmailId}:${kind}`;
}

export async function incrementMarketingEmailOpenStats(
  ctx: MarketingStatsWriteCtx,
  eventMarketingEmailId: Id<'eventMarketingEmails'>,
  isFirstOpen: boolean,
): Promise<void> {
  const counter = createMarketingEmailStatsCounter();
  if (isFirstOpen) {
    await Promise.all([
      counter.inc(
        ctx,
        marketingEmailStatKey(eventMarketingEmailId, 'total-open'),
      ),
      counter.inc(
        ctx,
        marketingEmailStatKey(eventMarketingEmailId, 'unique-open'),
      ),
    ]);
    return;
  }

  await counter.inc(
    ctx,
    marketingEmailStatKey(eventMarketingEmailId, 'total-open'),
  );
}

export async function incrementMarketingEmailClickStats(
  ctx: MarketingStatsWriteCtx,
  eventMarketingEmailId: Id<'eventMarketingEmails'>,
  isFirstClick: boolean,
): Promise<void> {
  const counter = createMarketingEmailStatsCounter();
  if (isFirstClick) {
    await Promise.all([
      counter.inc(
        ctx,
        marketingEmailStatKey(eventMarketingEmailId, 'total-click'),
      ),
      counter.inc(
        ctx,
        marketingEmailStatKey(eventMarketingEmailId, 'unique-click'),
      ),
    ]);
    return;
  }

  await counter.inc(
    ctx,
    marketingEmailStatKey(eventMarketingEmailId, 'total-click'),
  );
}

export async function readShardedMarketingEmailStats(
  ctx: MarketingStatsReadCtx,
  eventMarketingEmailId: Id<'eventMarketingEmails'>,
): Promise<MarketingDeliveryStats> {
  const counter = createMarketingEmailStatsCounter();
  const [totalOpenCount, uniqueOpenCount, totalClickCount, uniqueClickCount] =
    await Promise.all([
      counter.count(
        ctx,
        marketingEmailStatKey(eventMarketingEmailId, 'total-open'),
      ),
      counter.count(
        ctx,
        marketingEmailStatKey(eventMarketingEmailId, 'unique-open'),
      ),
      counter.count(
        ctx,
        marketingEmailStatKey(eventMarketingEmailId, 'total-click'),
      ),
      counter.count(
        ctx,
        marketingEmailStatKey(eventMarketingEmailId, 'unique-click'),
      ),
    ]);

  return {
    totalOpenCount,
    uniqueOpenCount,
    totalClickCount,
    uniqueClickCount,
  };
}

/**
 * Reconciles a campaign's four sharded counters to exact `targetStats` by
 * adding the per-metric difference (`target - current`). No-op when all four
 * counters already match. Intended for migrations and drift repair inside a
 * single transaction alongside reading `marketingEmailDeliveries`.
 */
export async function reconcileShardedMarketingEmailStats(
  ctx: MarketingStatsWriteCtx,
  eventMarketingEmailId: Id<'eventMarketingEmails'>,
  targetStats: MarketingDeliveryStats,
): Promise<boolean> {
  const currentStats = await readShardedMarketingEmailStats(
    ctx,
    eventMarketingEmailId,
  );
  const adjustments: Array<[MarketingEmailStatKind, number]> = [
    ['total-open', targetStats.totalOpenCount - currentStats.totalOpenCount],
    ['unique-open', targetStats.uniqueOpenCount - currentStats.uniqueOpenCount],
    ['total-click', targetStats.totalClickCount - currentStats.totalClickCount],
    [
      'unique-click',
      targetStats.uniqueClickCount - currentStats.uniqueClickCount,
    ],
  ];

  const nonZeroAdjustments = adjustments.filter(([, delta]) => delta !== 0);
  if (nonZeroAdjustments.length === 0) {
    return false;
  }

  const counter = createMarketingEmailStatsCounter();
  await Promise.all(
    nonZeroAdjustments.map(([kind, delta]) =>
      counter.add(
        ctx,
        marketingEmailStatKey(eventMarketingEmailId, kind),
        delta,
      ),
    ),
  );
  return true;
}
