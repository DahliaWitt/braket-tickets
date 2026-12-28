import {v} from 'convex/values';
import type {RunResult} from '@convex-dev/workpool';
import {sanitize} from '@shared/log-sanitizer';
import type {Doc, Id} from '../../_generated/dataModel';
import {internal} from '../../_generated/api';
import type {DatabaseWriter, MutationCtx} from '../../_generated/server';
import {ADMIN_AUDIT_ACTIONS} from '../../lib/admin_audit_actions';
import {listPublishedTrustedAudienceOrganizers} from '../../lib/authz';
import {
  audienceScopeValidator,
  type AudienceScope,
} from '../../lib/validators/marketing';
import {eventAnnouncementTemplate} from '../../email/templates';
import {guardEmailDedup, hasEmailDedup} from '../../lib/email_dedup';
import {enqueueEmailDelivery} from '../../lib/email_delivery_wrapper';
import {logger} from '../../lib/logger';
import {announcementPool} from '../../lib/resilience';
import {communityReplyTo} from '../email/reply_to';
import {collectAllQueryUnsafe} from '../../lib/query_scan';
import {resolveEmailApiBaseUrl} from '../../lib/public_site_urls';
import {resolveSiteUrl} from '../../lib/site_url';
import {ensureUserMarketingPreferenceForSend} from '../audience/eager_preference';
import {
  MARKETING_AUDIENCE_PAGE_SIZE,
  resolveAnnouncementAudiencePage,
  type MarketingAnnouncementRecipient,
} from './audience';
import {buildMarketingTrackingUrls, createMarketingDelivery} from './tracking';
import {throwAppError} from '../errors';

type AnnouncementWriteDb = Pick<
  DatabaseWriter,
  'get' | 'insert' | 'patch' | 'query'
>;
type AnnouncementMutationCtx = Pick<
  MutationCtx,
  'db' | 'runMutation' | 'scheduler'
>;

const MIN_SCHEDULE_DELAY_MS = 60_000;
const MAX_SCHEDULE_AHEAD_MS = 90 * 24 * 60 * 60 * 1000;
export const MARKETING_ANNOUNCEMENT_BATCH_SIZE = MARKETING_AUDIENCE_PAGE_SIZE;
export const MARKETING_ANNOUNCEMENT_BATCH_DELAY_MS = 1_000;

export type AnnouncementBatchArgs = {
  eventMarketingEmailId: Id<'eventMarketingEmails'>;
  eventId: Id<'events'>;
  organizerId: Id<'organizers'>;
  recipients: MarketingAnnouncementRecipient[];
  sentAt: number;
  /** Position of this batch within the parent send. Part of the dedup key
   * so a retried scheduled job does not double-send the same batch. */
  batchIndex: number;
};

export type AnnouncementPageArgs = {
  eventMarketingEmailId: Id<'eventMarketingEmails'>;
  eventId: Id<'events'>;
  organizerId: Id<'organizers'>;
  audienceScope?: AudienceScope;
  trustedOrganizerIds?: Id<'organizers'>[];
  laneIndex: number;
  cursor: string | null;
  sentAt: number;
  batchIndex: number;
  delayMs?: number;
};

export const announcementDispatchCompleteContextValidator = v.object({
  eventMarketingEmailId: v.id('eventMarketingEmails'),
  eventId: v.id('events'),
  batchIndex: v.number(),
});

export type AnnouncementDispatchCompleteContext = {
  eventMarketingEmailId: Id<'eventMarketingEmails'>;
  eventId: Id<'events'>;
  batchIndex: number;
};

export const announcementPageCompleteContextValidator = v.object({
  eventMarketingEmailId: v.id('eventMarketingEmails'),
  eventId: v.id('events'),
  organizerId: v.id('organizers'),
  audienceScope: v.optional(audienceScopeValidator),
  trustedOrganizerIds: v.array(v.id('organizers')),
  nextLaneIndex: v.number(),
  nextCursor: v.union(v.string(), v.null()),
  hasMore: v.boolean(),
  sentAt: v.number(),
  batchIndex: v.number(),
});

export type AnnouncementPageCompleteContext = {
  eventMarketingEmailId: Id<'eventMarketingEmails'>;
  eventId: Id<'events'>;
  organizerId: Id<'organizers'>;
  audienceScope?: AudienceScope;
  trustedOrganizerIds: Id<'organizers'>[];
  nextLaneIndex: number;
  nextCursor: string | null;
  hasMore: boolean;
  sentAt: number;
  batchIndex: number;
};

const MAX_FAILURE_ERROR_LENGTH = 500;

export function assertMarketingAnnouncementScheduleWindow(
  scheduledFor: number,
  now: number,
): void {
  if (scheduledFor < now + MIN_SCHEDULE_DELAY_MS) {
    throwAppError('SCHEDULED_TOO_SOON', 'scheduled_too_soon');
  }
  if (scheduledFor > now + MAX_SCHEDULE_AHEAD_MS) {
    throwAppError('SCHEDULED_TOO_FAR', 'scheduled_too_far');
  }
}

export async function replaceScheduledAnnouncement(args: {
  adminId: Id<'users'>;
  ctx: {
    db: AnnouncementWriteDb;
    runMutation: AnnouncementMutationCtx['runMutation'];
    scheduler: AnnouncementMutationCtx['scheduler'];
  };
  eventId: Id<'events'>;
  scheduledFor: number;
  audienceScope?: AudienceScope;
}): Promise<Id<'eventMarketingEmails'>> {
  // Deliberate full scan: scoped to one event's 'scheduled' rows (at most one
  // in steady state); rescheduling must cancel and supersede every pending
  // scheduled announcement so no stale job can fire.
  const existingRecords = await collectAllQueryUnsafe(
    args.ctx.db
      .query('eventMarketingEmails')
      .withIndex('by_event_and_status', (query) =>
        query.eq('eventId', args.eventId).eq('status', 'scheduled'),
      ),
  );

  await Promise.all(
    existingRecords.map(async (record) => {
      if (record.schedulerJobId) {
        try {
          await args.ctx.scheduler.cancel(record.schedulerJobId);
        } catch {
          // Job may already be running or completed.
        }
      }
      await args.ctx.db.patch('eventMarketingEmails', record._id, {
        status: 'cancelled',
      });
    }),
  );

  const recordId = await args.ctx.db.insert('eventMarketingEmails', {
    eventId: args.eventId,
    adminId: args.adminId,
    scheduledFor: args.scheduledFor,
    status: 'scheduled',
    ...(args.audienceScope !== undefined
      ? {audienceScope: args.audienceScope}
      : {}),
  });

  const delay = args.scheduledFor - Date.now();
  const schedulerJobId = await args.ctx.scheduler.runAfter(
    Math.max(delay, 0),
    internal.marketing.emails.sendAnnouncement,
    {eventMarketingEmailId: recordId},
  );

  await args.ctx.db.patch('eventMarketingEmails', recordId, {schedulerJobId});
  await args.ctx.runMutation(
    internal.communities.management.audit.logAdminAccess,
    {
      adminId: args.adminId,
      action: 'marketing_email.scheduled',
      eventId: args.eventId,
      source: 'community-admin',
    },
  );

  return recordId;
}

export async function cancelScheduledAnnouncement(args: {
  adminId: Id<'users'>;
  ctx: {
    db: Pick<DatabaseWriter, 'get' | 'patch'>;
    runMutation: AnnouncementMutationCtx['runMutation'];
    scheduler: AnnouncementMutationCtx['scheduler'];
  };
  record: Doc<'eventMarketingEmails'>;
}): Promise<void> {
  if (args.record.schedulerJobId) {
    try {
      await args.ctx.scheduler.cancel(args.record.schedulerJobId);
    } catch {
      const freshRecord = await args.ctx.db.get(
        'eventMarketingEmails',
        args.record._id,
      );
      if (
        freshRecord?.status === 'sent' ||
        freshRecord?.status === 'sending' ||
        freshRecord?.status === 'partial'
      ) {
        throwAppError('ALREADY_SENT', 'already_sent');
      }
      return;
    }
  }

  await args.ctx.db.patch('eventMarketingEmails', args.record._id, {
    status: 'cancelled',
  });

  await args.ctx.runMutation(
    internal.communities.management.audit.logAdminAccess,
    {
      adminId: args.adminId,
      action: 'marketing_email.cancelled',
      eventId: args.record.eventId,
      source: 'community-admin',
    },
  );
}

async function deliverAnnouncementRecipients(
  ctx: MutationCtx,
  args: {
    eventMarketingEmailId: Id<'eventMarketingEmails'>;
    event: Doc<'events'>;
    organizerId: Id<'organizers'>;
    recipients: ReadonlyArray<MarketingAnnouncementRecipient>;
    sentAt: number;
  },
): Promise<void> {
  if (args.recipients.length === 0) return;

  const organizer = await ctx.db.get('organizers', args.organizerId);
  const organizerName = organizer?.name ?? 'your organizer';
  const replyTo = communityReplyTo(organizer);
  const siteUrl = resolveSiteUrl();
  const apiSiteUrl = resolveEmailApiBaseUrl(siteUrl);
  const targetUrl = `${siteUrl}/events/${args.event._id}`;

  // Pre-fetch names for all trusted organizer IDs referenced by any recipient.
  const uniqueOrgIds = new Set(
    args.recipients.flatMap((r) => r.vettedViaOrganizerIds ?? []),
  );
  const orgNameMap = new Map<Id<'organizers'>, string>();
  await Promise.all(
    [...uniqueOrgIds].map(async (orgId) => {
      const org = await ctx.db.get('organizers', orgId);
      if (org) orgNameMap.set(orgId, org.name);
    }),
  );

  await Promise.all(
    args.recipients.map(async (recipient) => {
      // Mint a digest-only unsubscribe token for this email send. This keeps
      // already-sent links valid without requiring preference rows to retain
      // a recoverable raw token for future sends.
      const unsubToken = await ensureUserMarketingPreferenceForSend(ctx.db, {
        userId: recipient.userId,
        organizerId: args.organizerId,
        userGlobalOptOut: recipient.globalMarketingOptOut === true,
        existingPreference: recipient.marketingPreference,
      });

      const {clickToken, openToken} = await createMarketingDelivery(ctx.db, {
        eventMarketingEmailId: args.eventMarketingEmailId,
        eventId: args.event._id,
        organizerId: args.organizerId,
        recipient: recipient.email,
        sentAt: args.sentAt,
        targetUrl,
        userId: recipient.userId,
        vettedViaOrganizerIds: recipient.vettedViaOrganizerIds,
      });
      const delivery = buildMarketingTrackingUrls({
        clickToken,
        openToken,
        apiBaseUrl: apiSiteUrl,
      });
      const vettedViaCommunityNames = (recipient.vettedViaOrganizerIds ?? [])
        .map((id) => orgNameMap.get(id))
        .filter((name): name is string => !!name);

      const {subject, html, text, headers} = eventAnnouncementTemplate({
        delivery,
        event: {
          _id: args.event._id,
          title: args.event.title,
          date: args.event.date,
          endDate: args.event.endDate,
          location: args.event.location,
          description: args.event.description,
        },
        organizer: {id: args.event.organizerId, name: organizerName},
        unsubToken,
        siteUrl,
        apiSiteUrl,
        vettedViaCommunityNames:
          vettedViaCommunityNames.length > 0
            ? vettedViaCommunityNames
            : undefined,
      });

      return enqueueEmailDelivery(
        ctx,
        {to: recipient.email, subject, html, text, headers, replyTo},
        {
          source: 'announcement',
          sourceId: args.eventMarketingEmailId as string,
          recipient: recipient.email,
        },
      );
    }),
  );
}

async function finalizeAnnouncementSend(
  ctx: MutationCtx,
  eventMarketingEmailId: Id<'eventMarketingEmails'>,
): Promise<void> {
  const record = await ctx.db.get(
    'eventMarketingEmails',
    eventMarketingEmailId,
  );
  if (!record || record.status === 'cancelled') return;

  const recipientCount = record.recipientCount ?? 0;
  const failedBatchCount = record.failedBatchCount ?? 0;
  const finalStatus = failedBatchCount > 0 ? 'partial' : 'sent';

  await ctx.db.patch('eventMarketingEmails', record._id, {
    status: finalStatus,
  });

  await ctx.runMutation(internal.communities.management.audit.logAdminAccess, {
    adminId: record.adminId,
    action: ADMIN_AUDIT_ACTIONS.MARKETING_EMAIL_SENT,
    eventId: record.eventId,
    source:
      failedBatchCount > 0
        ? `scheduler partial recipients:${recipientCount} failedBatches:${failedBatchCount}`
        : `scheduler recipients:${recipientCount}`,
  });
}

async function recordAnnouncementFailure(
  ctx: MutationCtx,
  args: {
    record: Doc<'eventMarketingEmails'>;
    eventId: Id<'events'>;
    batchIndex: number;
    kind: 'failed' | 'canceled';
    rawError: unknown;
    phase: 'dispatch' | 'delivery';
  },
): Promise<void> {
  const sanitizedError = String(sanitize(args.rawError)).slice(
    0,
    MAX_FAILURE_ERROR_LENGTH,
  );
  const failedBatchCount = (args.record.failedBatchCount ?? 0) + 1;
  await ctx.db.patch('eventMarketingEmails', args.record._id, {
    failedBatchCount,
    lastFailureError: sanitizedError,
  });
  logger.error(
    'marketing',
    args.phase === 'dispatch'
      ? 'Announcement page lookup failed'
      : 'Announcement page delivery failed',
    {
      eventMarketingEmailId: args.record._id,
      eventId: args.eventId,
      batchIndex: args.batchIndex,
      kind: args.kind,
      failedBatchCount,
      error: sanitizedError,
    },
  );
}

async function enqueueDispatchAnnouncementPage(
  ctx: MutationCtx,
  args: AnnouncementPageArgs,
): Promise<void> {
  await announcementPool.enqueueMutation(
    ctx,
    internal.marketing.emails.dispatchAnnouncementPage,
    {
      eventMarketingEmailId: args.eventMarketingEmailId,
      eventId: args.eventId,
      organizerId: args.organizerId,
      ...(args.audienceScope !== undefined
        ? {audienceScope: args.audienceScope}
        : {}),
      ...(args.trustedOrganizerIds !== undefined
        ? {trustedOrganizerIds: args.trustedOrganizerIds}
        : {}),
      laneIndex: args.laneIndex,
      cursor: args.cursor,
      sentAt: args.sentAt,
      batchIndex: args.batchIndex,
      ...(args.delayMs !== undefined ? {delayMs: args.delayMs} : {}),
    },
    {
      runAfter: 0,
      onComplete: internal.marketing.emails.onAnnouncementDispatchComplete,
      onCompleteExcludeKinds: ['success'],
      context: {
        eventMarketingEmailId: args.eventMarketingEmailId,
        eventId: args.eventId,
        batchIndex: args.batchIndex,
      },
    },
  );
}

async function advanceAnnouncementSend(
  ctx: MutationCtx,
  args: AnnouncementPageArgs,
): Promise<void> {
  const record = await ctx.db.get(
    'eventMarketingEmails',
    args.eventMarketingEmailId,
  );
  if (!record || record.status === 'cancelled') return;
  if (record.eventId !== args.eventId) return;

  const audienceScope =
    args.audienceScope ?? record.audienceScope ?? 'community';
  const trustedOrganizerIds =
    args.trustedOrganizerIds ??
    (audienceScope === 'community_and_trusted'
      ? (
          await listPublishedTrustedAudienceOrganizers(ctx, args.organizerId)
        ).map((organizer) => organizer._id)
      : []);

  const totalLanes = 1 + trustedOrganizerIds.length;
  let laneIndex = args.laneIndex;
  let cursor = args.cursor;
  let remainingBudget = MARKETING_ANNOUNCEMENT_BATCH_SIZE;
  const candidateRecipients: MarketingAnnouncementRecipient[] = [];
  const seenEmailsInBatch = new Set<string>();

  while (laneIndex < totalLanes && remainingBudget > 0) {
    const isDirectLane = laneIndex === 0;
    const laneOrganizerId = isDirectLane
      ? args.organizerId
      : trustedOrganizerIds[laneIndex - 1]!;
    // Scale trusted-lane page size by trusted link count so attribution
    // lookups stay bounded within a single Convex mutation even at 20 links.
    const costPerMember = isDirectLane
      ? 1
      : Math.max(1, trustedOrganizerIds.length);
    const numItems = Math.max(1, Math.floor(remainingBudget / costPerMember));

    const page = await resolveAnnouncementAudiencePage(ctx, {
      hostOrganizerId: args.organizerId,
      laneOrganizerId,
      lane: isDirectLane ? 'direct' : 'trusted',
      trustedOrganizerIds,
      cursor,
      numItems,
    });

    remainingBudget -= page.scannedMembers * costPerMember;
    for (const recipient of page.recipients) {
      if (seenEmailsInBatch.has(recipient.email)) continue;
      seenEmailsInBatch.add(recipient.email);
      candidateRecipients.push(recipient);
    }

    if (page.isDone) {
      laneIndex += 1;
      cursor = null;
    } else {
      cursor = page.continueCursor;
      break;
    }
  }

  const hasMore = laneIndex < totalLanes;

  if (candidateRecipients.length === 0) {
    if (hasMore) {
      await enqueueDispatchAnnouncementPage(ctx, {
        eventMarketingEmailId: args.eventMarketingEmailId,
        eventId: args.eventId,
        organizerId: args.organizerId,
        audienceScope,
        trustedOrganizerIds,
        laneIndex,
        cursor,
        sentAt: args.sentAt,
        batchIndex: args.batchIndex + 1,
        delayMs: 0,
      });
      return;
    }
    await finalizeAnnouncementSend(ctx, args.eventMarketingEmailId);
    return;
  }

  await announcementPool.enqueueMutation(
    ctx,
    internal.marketing.emails.deliverAnnouncementPage,
    {
      eventMarketingEmailId: args.eventMarketingEmailId,
      eventId: args.eventId,
      organizerId: args.organizerId,
      recipients: candidateRecipients,
      sentAt: args.sentAt,
      batchIndex: args.batchIndex,
    },
    {
      runAfter: args.delayMs ?? 0,
      onComplete: internal.marketing.emails.onAnnouncementPageComplete,
      context: {
        eventMarketingEmailId: args.eventMarketingEmailId,
        eventId: args.eventId,
        organizerId: args.organizerId,
        audienceScope,
        trustedOrganizerIds,
        nextLaneIndex: laneIndex,
        nextCursor: cursor,
        hasMore,
        sentAt: args.sentAt,
        batchIndex: args.batchIndex,
      },
    },
  );
}

/**
 * Starts a scheduled announcement send. Transitions the record to `sending`
 * and enqueues the first audience-lookup job through `announcementPool` so even
 * a first-page lookup failure is captured by `onAnnouncementDispatchComplete`
 * and transitions the record to `'partial'` rather than getting stuck.
 */
export async function sendScheduledAnnouncement(
  ctx: MutationCtx,
  eventMarketingEmailId: Id<'eventMarketingEmails'>,
): Promise<void> {
  const record = await ctx.db.get(
    'eventMarketingEmails',
    eventMarketingEmailId,
  );
  if (!record || record.status !== 'scheduled') return;

  const event = await ctx.db.get('events', record.eventId);
  if (!event) {
    await ctx.db.patch('eventMarketingEmails', record._id, {
      status: 'cancelled',
    });
    return;
  }

  const audienceScope = record.audienceScope ?? 'community';
  const sentAt = Date.now();
  await ctx.db.patch('eventMarketingEmails', record._id, {
    status: 'sending',
    recipientCount: 0,
    failedBatchCount: 0,
    sentAt,
  });

  await enqueueDispatchAnnouncementPage(ctx, {
    eventMarketingEmailId: record._id,
    eventId: event._id,
    organizerId: event.organizerId,
    audienceScope,
    laneIndex: 0,
    cursor: null,
    sentAt,
    batchIndex: 0,
    delayMs: 0,
  });
}

/**
 * Resolves one bounded page of audience members inside `announcementPool` and
 * enqueues `deliverAnnouncementPage` (or the next dispatch page if empty).
 */
export async function dispatchScheduledAnnouncementPage(
  ctx: MutationCtx,
  args: AnnouncementPageArgs,
): Promise<void> {
  await advanceAnnouncementSend(ctx, args);
}

/**
 * Workpool completion callback for failed or canceled `dispatchAnnouncementPage`
 * jobs. Records the failure and finalizes the announcement as `'partial'` so a
 * lookup failure on the first or any subsequent page never leaves the record
 * stuck in `'sending'`.
 */
export async function handleAnnouncementDispatchComplete(
  ctx: MutationCtx,
  args: {
    context: AnnouncementDispatchCompleteContext;
    result: RunResult<null>;
  },
): Promise<void> {
  const {context, result} = args;
  if (result.kind === 'success') return;

  const record = await ctx.db.get(
    'eventMarketingEmails',
    context.eventMarketingEmailId,
  );
  if (
    !record ||
    record.status === 'cancelled' ||
    record.status === 'sent' ||
    record.status === 'partial'
  ) {
    return;
  }

  const rawError =
    result.kind === 'failed'
      ? result.error
      : 'announcement page lookup canceled';
  await recordAnnouncementFailure(ctx, {
    record,
    eventId: context.eventId,
    batchIndex: context.batchIndex,
    kind: result.kind,
    rawError,
    phase: 'dispatch',
  });

  await finalizeAnnouncementSend(ctx, context.eventMarketingEmailId);
}

/**
 * Delivers one isolated page of candidate announcement recipients inside
 * `announcementPool`. Deduplicates against `marketingEmailDeliveries` by
 * `(eventMarketingEmailId, recipient)` before claiming `guardEmailDedup` so a
 * failed page rolls back cleanly and no email is ever sent twice across pages
 * or lanes.
 */
export async function deliverScheduledAnnouncementPage(
  ctx: MutationCtx,
  args: AnnouncementBatchArgs,
): Promise<void> {
  const dedupKey = `announcement-page:${args.eventMarketingEmailId}:${args.batchIndex}`;
  if (await hasEmailDedup(ctx, dedupKey)) return;

  const record = await ctx.db.get(
    'eventMarketingEmails',
    args.eventMarketingEmailId,
  );
  if (!record || record.status === 'cancelled') return;
  if (record.eventId !== args.eventId) return;

  const event = await ctx.db.get('events', args.eventId);
  if (!event) return;

  // Exact per-send recipient deduplication across earlier completed batches.
  const existingDeliveryFlags = await Promise.all(
    args.recipients.map(
      async (recipient) =>
        (await ctx.db
          .query('marketingEmailDeliveries')
          .withIndex('by_eventMarketingEmail_and_recipient', (query) =>
            query
              .eq('eventMarketingEmailId', args.eventMarketingEmailId)
              .eq('recipient', recipient.email),
          )
          .first()) !== null,
    ),
  );
  const newRecipients = args.recipients.filter(
    (_recipient, index) => !existingDeliveryFlags[index],
  );

  // Dedup INSERT — only burns the slot when committed to sending this page.
  const alreadyProcessed = await guardEmailDedup(ctx, dedupKey);
  if (alreadyProcessed) return;

  await deliverAnnouncementRecipients(ctx, {
    eventMarketingEmailId: args.eventMarketingEmailId,
    event,
    organizerId: args.organizerId,
    recipients: newRecipients,
    sentAt: args.sentAt,
  });

  await ctx.db.patch('eventMarketingEmails', record._id, {
    recipientCount: (record.recipientCount ?? 0) + newRecipients.length,
  });
}

/**
 * Workpool completion callback for `deliverAnnouncementPage`. Runs in its own
 * transaction whether the delivery page succeeded, threw, or was canceled:
 * records batch failures visibly on `eventMarketingEmails`, always advances to
 * remaining pages so one failed page never stops later recipients, and marks
 * the finished send `'partial'` (never `'sent'`) when any batch failed.
 */
export async function handleAnnouncementPageComplete(
  ctx: MutationCtx,
  args: {
    context: AnnouncementPageCompleteContext;
    result: RunResult<null>;
  },
): Promise<void> {
  const {context, result} = args;
  const record = await ctx.db.get(
    'eventMarketingEmails',
    context.eventMarketingEmailId,
  );
  if (!record || record.status === 'cancelled') return;

  if (result.kind !== 'success') {
    const rawError =
      result.kind === 'failed' ? result.error : 'announcement batch canceled';
    await recordAnnouncementFailure(ctx, {
      record,
      eventId: context.eventId,
      batchIndex: context.batchIndex,
      kind: result.kind,
      rawError,
      phase: 'delivery',
    });
  }

  if (context.hasMore) {
    await enqueueDispatchAnnouncementPage(ctx, {
      eventMarketingEmailId: context.eventMarketingEmailId,
      eventId: context.eventId,
      organizerId: context.organizerId,
      ...(context.audienceScope !== undefined
        ? {audienceScope: context.audienceScope}
        : {}),
      trustedOrganizerIds: context.trustedOrganizerIds,
      laneIndex: context.nextLaneIndex,
      cursor: context.nextCursor,
      sentAt: context.sentAt,
      batchIndex: context.batchIndex + 1,
      delayMs: MARKETING_ANNOUNCEMENT_BATCH_DELAY_MS,
    });
    return;
  }

  await finalizeAnnouncementSend(ctx, context.eventMarketingEmailId);
}

export async function sendScheduledAnnouncementBatch(
  ctx: MutationCtx,
  args: AnnouncementBatchArgs,
): Promise<void> {
  // Per-batch idempotency: a scheduler retry on a completed batch must not
  // re-fan-out the same emails.
  const dedupKey = `announcement:${args.eventMarketingEmailId}:${args.batchIndex}`;
  if (await hasEmailDedup(ctx, dedupKey)) return;

  const record = await ctx.db.get(
    'eventMarketingEmails',
    args.eventMarketingEmailId,
  );
  if (!record || record.status === 'cancelled') return;
  if (record.eventId !== args.eventId) return;

  const event = await ctx.db.get('events', args.eventId);
  if (!event) return;

  const alreadySent = await guardEmailDedup(ctx, dedupKey);
  if (alreadySent) return;

  await deliverAnnouncementRecipients(ctx, {
    eventMarketingEmailId: args.eventMarketingEmailId,
    event,
    organizerId: args.organizerId,
    recipients: args.recipients,
    sentAt: args.sentAt,
  });
}
