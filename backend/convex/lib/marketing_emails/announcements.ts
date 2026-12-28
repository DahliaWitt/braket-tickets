import type {Doc, Id} from '../../_generated/dataModel';
import {internal} from '../../_generated/api';
import type {DatabaseWriter, MutationCtx} from '../../_generated/server';
import {ADMIN_AUDIT_ACTIONS} from '../../lib/admin_audit_actions';
import {listPublishedTrustedAudienceOrganizers} from '../../lib/authz';
import type {AudienceScope} from '../../lib/validators/marketing';
import {eventAnnouncementTemplate} from '../../email/templates';
import {guardEmailDedup, hasEmailDedup} from '../../lib/email_dedup';
import {enqueueEmailDelivery} from '../../lib/email_delivery_wrapper';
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
  trustedOrganizerIds: Id<'organizers'>[];
  laneIndex: number;
  cursor: string | null;
  sentAt: number;
  batchIndex: number;
};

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
      if (freshRecord?.status === 'sent') {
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

/**
 * Starts a scheduled announcement send. Transitions the record to `sent` and
 * processes the first bounded page of recipients inline; any remaining members
 * or trusted-community lanes continue through self-scheduled
 * `sendAnnouncementPage` mutations so large audiences never exceed Convex's
 * per-transaction read or write budgets.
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
  const trustedOrganizerIds =
    audienceScope === 'community_and_trusted'
      ? (
          await listPublishedTrustedAudienceOrganizers(ctx, event.organizerId)
        ).map((organizer) => organizer._id)
      : [];

  const sentAt = Date.now();
  await ctx.db.patch('eventMarketingEmails', record._id, {
    status: 'sent',
    recipientCount: 0,
    sentAt,
  });

  await sendScheduledAnnouncementPage(ctx, {
    eventMarketingEmailId: record._id,
    eventId: event._id,
    organizerId: event.organizerId,
    trustedOrganizerIds,
    laneIndex: 0,
    cursor: null,
    sentAt,
    batchIndex: 0,
  });
}

/**
 * Processes up to `MARKETING_ANNOUNCEMENT_BATCH_SIZE` community members across
 * direct (`laneIndex === 0`) and published trusted (`laneIndex >= 1`) lanes,
 * deduplicates recipients against `marketingEmailDeliveries` by email, enqueues
 * deliveries atomically, updates `eventMarketingEmails.recipientCount`, and
 * schedules the next page if more members or lanes remain.
 */
export async function sendScheduledAnnouncementPage(
  ctx: MutationCtx,
  args: AnnouncementPageArgs,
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

  const totalLanes = 1 + args.trustedOrganizerIds.length;
  let laneIndex = args.laneIndex;
  let cursor = args.cursor;
  let remainingBudget = MARKETING_ANNOUNCEMENT_BATCH_SIZE;
  const candidateRecipients: MarketingAnnouncementRecipient[] = [];
  const seenEmailsInBatch = new Set<string>();

  while (laneIndex < totalLanes && remainingBudget > 0) {
    const isDirectLane = laneIndex === 0;
    const laneOrganizerId = isDirectLane
      ? args.organizerId
      : args.trustedOrganizerIds[laneIndex - 1]!;

    const page = await resolveAnnouncementAudiencePage(ctx, {
      hostOrganizerId: args.organizerId,
      laneOrganizerId,
      lane: isDirectLane ? 'direct' : 'trusted',
      trustedOrganizerIds: args.trustedOrganizerIds,
      cursor,
      numItems: remainingBudget,
    });

    remainingBudget -= page.scannedMembers;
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

  // Exact per-send recipient deduplication across earlier batches and lanes.
  const existingDeliveryFlags = await Promise.all(
    candidateRecipients.map(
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
  const newRecipients = candidateRecipients.filter(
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

  const nextRecipientCount =
    (record.recipientCount ?? 0) + newRecipients.length;
  await ctx.db.patch('eventMarketingEmails', record._id, {
    recipientCount: nextRecipientCount,
  });

  if (laneIndex < totalLanes) {
    await ctx.scheduler.runAfter(
      MARKETING_ANNOUNCEMENT_BATCH_DELAY_MS,
      internal.marketing.emails.sendAnnouncementPage,
      {
        eventMarketingEmailId: args.eventMarketingEmailId,
        eventId: args.eventId,
        organizerId: args.organizerId,
        trustedOrganizerIds: args.trustedOrganizerIds,
        laneIndex,
        cursor,
        sentAt: args.sentAt,
        batchIndex: args.batchIndex + 1,
      },
    );
    return;
  }

  await ctx.runMutation(internal.communities.management.audit.logAdminAccess, {
    adminId: record.adminId,
    action: ADMIN_AUDIT_ACTIONS.MARKETING_EMAIL_SENT,
    eventId: record.eventId,
    source: `scheduler recipients:${nextRecipientCount}`,
  });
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
