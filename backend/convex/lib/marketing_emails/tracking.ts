import type {Doc, Id} from '../../_generated/dataModel';
import type {
  DatabaseReader,
  DatabaseWriter,
  MutationCtx,
  QueryCtx,
} from '../../_generated/server';
import {collectAllQueryUnsafe} from '../../lib/query_scan';
import {
  digestBearerToken,
  generateBearerToken,
  tokenPrefix,
} from '../token_digests';
import {
  incrementMarketingEmailClickStats,
  incrementMarketingEmailOpenStats,
  readShardedMarketingEmailStats,
  type MarketingDeliveryStats,
} from './stats_counter';

type DeliveryReader = Pick<DatabaseReader, 'query'>;
type DeliveryTrackingCtx = Pick<MutationCtx, 'db' | 'runMutation' | 'runQuery'>;
type DeliveryStatsReadCtx = Pick<QueryCtx, 'db' | 'runQuery'>;

function createEmptyMarketingDeliveryStats(): MarketingDeliveryStats {
  return {
    totalClickCount: 0,
    totalOpenCount: 0,
    uniqueClickCount: 0,
    uniqueOpenCount: 0,
  };
}

function readMarketingDeliveryStatsFromRecord(
  record: Pick<
    Doc<'eventMarketingEmails'>,
    | 'totalClickCount'
    | 'totalOpenCount'
    | 'uniqueClickCount'
    | 'uniqueOpenCount'
  >,
): MarketingDeliveryStats | null {
  if (
    record.totalClickCount === undefined ||
    record.totalOpenCount === undefined ||
    record.uniqueClickCount === undefined ||
    record.uniqueOpenCount === undefined
  ) {
    return null;
  }

  return {
    totalClickCount: record.totalClickCount,
    totalOpenCount: record.totalOpenCount,
    uniqueClickCount: record.uniqueClickCount,
    uniqueOpenCount: record.uniqueOpenCount,
  };
}

export async function readMarketingEmailStats(
  ctx: DeliveryStatsReadCtx,
  record: Pick<
    Doc<'eventMarketingEmails'>,
    | '_id'
    | 'totalClickCount'
    | 'totalOpenCount'
    | 'uniqueClickCount'
    | 'uniqueOpenCount'
  >,
): Promise<MarketingDeliveryStats> {
  const legacyBaseline = readMarketingDeliveryStatsFromRecord(record);
  if (legacyBaseline === null) {
    // Legacy rows created before the 4 count fields existed have no frozen
    // baseline on eventMarketingEmails. Scan marketingEmailDeliveries instead
    // without adding sharded deltas, because open/click writes still update
    // marketingEmailDeliveries and would otherwise double-count post-rollout events.
    return summarizeMarketingDeliveryStats(ctx.db, record._id);
  }

  const shardedDelta = await readShardedMarketingEmailStats(ctx, record._id);
  return {
    totalOpenCount: legacyBaseline.totalOpenCount + shardedDelta.totalOpenCount,
    uniqueOpenCount:
      legacyBaseline.uniqueOpenCount + shardedDelta.uniqueOpenCount,
    totalClickCount:
      legacyBaseline.totalClickCount + shardedDelta.totalClickCount,
    uniqueClickCount:
      legacyBaseline.uniqueClickCount + shardedDelta.uniqueClickCount,
  };
}

export function createMarketingTrackingToken(): string {
  return generateBearerToken();
}

export function buildMarketingTrackingUrls(args: {
  clickToken: string;
  openToken: string;
  apiBaseUrl: string;
}): {clickUrl: string; openPixelUrl: string} {
  const clickUrl = new URL('/api/marketing/click', args.apiBaseUrl);
  clickUrl.searchParams.set('token', args.clickToken);

  const openPixelUrl = new URL('/api/marketing/open', args.apiBaseUrl);
  openPixelUrl.searchParams.set('token', args.openToken);

  return {
    clickUrl: clickUrl.toString(),
    openPixelUrl: openPixelUrl.toString(),
  };
}

export async function createMarketingDelivery(
  db: Pick<DatabaseWriter, 'insert'>,
  args: {
    eventId: Id<'events'>;
    eventMarketingEmailId: Id<'eventMarketingEmails'>;
    organizerId: Id<'organizers'>;
    recipient: string;
    sentAt: number;
    targetUrl: string;
    userId: Id<'users'>;
    vettedViaOrganizerIds?: Id<'organizers'>[];
  },
): Promise<{clickToken: string; openToken: string}> {
  const clickToken = createMarketingTrackingToken();
  const openToken = createMarketingTrackingToken();
  const openTokenDigest = await digestBearerToken(
    'marketing_tracking_open',
    openToken,
  );
  const clickTokenDigest = await digestBearerToken(
    'marketing_tracking_click',
    clickToken,
  );

  await db.insert('marketingEmailDeliveries', {
    eventMarketingEmailId: args.eventMarketingEmailId,
    eventId: args.eventId,
    organizerId: args.organizerId,
    userId: args.userId,
    recipient: args.recipient,
    targetUrl: args.targetUrl,
    openTokenDigest,
    clickTokenDigest,
    openTokenPrefix: tokenPrefix(openToken),
    clickTokenPrefix: tokenPrefix(clickToken),
    sentAt: args.sentAt,
    openCount: 0,
    clickCount: 0,
    ...(args.vettedViaOrganizerIds !== undefined
      ? {vettedViaOrganizerIds: args.vettedViaOrganizerIds}
      : {}),
  });

  return {clickToken, openToken};
}

export async function recordMarketingDeliveryOpen(
  ctx: DeliveryTrackingCtx,
  args: {
    occurredAt?: number;
    token: string;
  },
): Promise<boolean> {
  const openTokenDigest = await digestBearerToken(
    'marketing_tracking_open',
    args.token,
  );
  const delivery = await ctx.db
    .query('marketingEmailDeliveries')
    .withIndex('by_open_tokenDigest', (query) =>
      query.eq('openTokenDigest', openTokenDigest),
    )
    .first();

  const legacyDelivery =
    delivery ??
    (await ctx.db
      .query('marketingEmailDeliveries')
      .withIndex('by_open_token', (query) => query.eq('openToken', args.token))
      .first());

  if (!legacyDelivery) {
    return false;
  }

  const deliveryDoc = legacyDelivery;
  const occurredAt = args.occurredAt ?? Date.now();
  const isFirstOpen = deliveryDoc.openedAt === undefined;
  await ctx.db.patch('marketingEmailDeliveries', deliveryDoc._id, {
    openTokenDigest: deliveryDoc.openTokenDigest ?? openTokenDigest,
    openTokenPrefix: deliveryDoc.openTokenPrefix ?? tokenPrefix(args.token),
    openToken: undefined,
    openCount: deliveryDoc.openCount + 1,
    openedAt: deliveryDoc.openedAt ?? occurredAt,
  });
  await incrementMarketingEmailOpenStats(
    ctx,
    deliveryDoc.eventMarketingEmailId,
    isFirstOpen,
  );

  return true;
}

export async function recordMarketingDeliveryClick(
  ctx: DeliveryTrackingCtx,
  args: {
    occurredAt?: number;
    token: string;
  },
): Promise<string | null> {
  const clickTokenDigest = await digestBearerToken(
    'marketing_tracking_click',
    args.token,
  );
  const delivery = await ctx.db
    .query('marketingEmailDeliveries')
    .withIndex('by_click_tokenDigest', (query) =>
      query.eq('clickTokenDigest', clickTokenDigest),
    )
    .first();

  const legacyDelivery =
    delivery ??
    (await ctx.db
      .query('marketingEmailDeliveries')
      .withIndex('by_click_token', (query) =>
        query.eq('clickToken', args.token),
      )
      .first());

  if (!legacyDelivery) {
    return null;
  }

  const deliveryDoc = legacyDelivery;
  const occurredAt = args.occurredAt ?? Date.now();
  const isFirstClick = deliveryDoc.clickedAt === undefined;
  await ctx.db.patch('marketingEmailDeliveries', deliveryDoc._id, {
    clickTokenDigest: deliveryDoc.clickTokenDigest ?? clickTokenDigest,
    clickTokenPrefix: deliveryDoc.clickTokenPrefix ?? tokenPrefix(args.token),
    clickToken: undefined,
    clickCount: deliveryDoc.clickCount + 1,
    clickedAt: deliveryDoc.clickedAt ?? occurredAt,
  });
  await incrementMarketingEmailClickStats(
    ctx,
    deliveryDoc.eventMarketingEmailId,
    isFirstClick,
  );

  return deliveryDoc.targetUrl;
}

/**
 * Full-scan summary of `marketingEmailDeliveries` for one campaign.
 * Used as the temporary widen-stage read fallback for rows without numeric
 * legacy counts and by `migrations:backfillMarketingEmailShardedStats` to
 * reconcile sharded counters from the durable delivery ledger. Never called
 * on the open/click tracking write path.
 */
export async function summarizeMarketingDeliveryStats(
  db: DeliveryReader,
  eventMarketingEmailId: Id<'eventMarketingEmails'>,
): Promise<MarketingDeliveryStats> {
  // Deliberate full scan: fallback aggregation for legacy announcement rows
  // created before denormalized stats counters existed on eventMarketingEmails;
  // scoped to one send (bounded by MAX_MARKETING_AUDIENCE_USERS) and must read
  // every delivery row for exact open/click totals.
  const deliveries = await collectAllQueryUnsafe(
    db
      .query('marketingEmailDeliveries')
      .withIndex('by_eventMarketingEmail', (query) =>
        query.eq('eventMarketingEmailId', eventMarketingEmailId),
      ),
  );

  return deliveries.reduce<MarketingDeliveryStats>(
    (stats, delivery) => ({
      totalClickCount: stats.totalClickCount + delivery.clickCount,
      totalOpenCount: stats.totalOpenCount + delivery.openCount,
      uniqueClickCount: stats.uniqueClickCount + (delivery.clickedAt ? 1 : 0),
      uniqueOpenCount: stats.uniqueOpenCount + (delivery.openedAt ? 1 : 0),
    }),
    createEmptyMarketingDeliveryStats(),
  );
}
