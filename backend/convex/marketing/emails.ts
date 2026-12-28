import {v} from 'convex/values';
import {pruneNull} from 'convex-helpers';
import {
  action,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
} from '../_generated/server';
import {internal} from '../_generated/api';
import {throwAppError, throwInvalidInput} from '../lib/errors';
import type {DataModel, Id} from '../_generated/dataModel';
import {announcementPool} from '../lib/resilience';
import {getAuthUser, getAuthUserId, requireUser} from '../lib/auth_identity';
import {
  canOptOutOfCommunityMarketing,
  loadEventOrThrow,
  requireEditEvent,
  requireEventForEdit,
  requireManageCommunity,
} from '../lib/access';
import {
  getUserCommunities,
  listPublishedTrustedAudienceOrganizers,
} from '../lib/authz';
import {
  audienceScopeValidator,
  marketingEmailStatusValidator,
} from '../lib/validators/marketing';
import {readShardedMarketingEmailStats} from '../lib/marketing_emails/stats_counter';
import {
  recordMarketingDeliveryClick,
  recordMarketingDeliveryOpen,
} from '../lib/marketing_emails/tracking';
import {
  RECIPIENT_COUNT_PAGE_SIZE,
  resolveAnnouncementAudiencePage,
} from '../lib/marketing_emails/audience';
import {
  getUserMarketingPreferences,
  reEnableAllMarketingPreferencesForUser,
  unsubscribeAllMarketingPreferencesForUser,
  upsertMarketingPreference,
} from '../lib/marketing_emails/preferences';
import {
  getAddressMarketingPreferencesByToken,
  unsubscribeAllAddressMarketingPreferencesForEmail,
  updateAddressMarketingPreferenceInTokenScope,
  updateAddressMarketingPreferenceByToken,
  findAddressMarketingPreferenceByToken,
} from '../lib/marketing_emails/address_preferences';
import {
  getPreferencesByToken as getMarketingPreferencesByToken,
  updateMarketingPreferenceInTokenScope,
  updateMarketingPreferenceByToken,
  findMarketingPreferenceByToken,
} from '../lib/marketing_emails/tokens';
import {
  announcementDispatchCompleteContextValidator,
  announcementPageCompleteContextValidator,
  assertMarketingAnnouncementScheduleWindow,
  cancelScheduledAnnouncement,
  deliverScheduledAnnouncementPage,
  dispatchScheduledAnnouncementPage,
  handleAnnouncementDispatchComplete,
  handleAnnouncementPageComplete,
  replaceScheduledAnnouncement,
  sendScheduledAnnouncement,
  sendScheduledAnnouncementBatch,
} from '../lib/marketing_emails/announcements';

export const resolveRecipientCountScopeInternal = internalQuery({
  args: {
    eventId: v.optional(v.id('events')),
    organizerId: v.optional(v.id('organizers')),
    audienceScope: v.optional(audienceScopeValidator),
  },
  returns: v.object({
    hostOrganizerId: v.id('organizers'),
    trustedOrganizerIds: v.array(v.id('organizers')),
  }),
  handler: async (ctx, args) => {
    const {_id: actorId} = await requireUser(ctx);
    if (!!args.eventId === !!args.organizerId) {
      throwInvalidInput('Provide exactly one of eventId or organizerId.');
    }

    let hostOrganizerId: Id<'organizers'>;
    if (args.eventId !== undefined) {
      const event = await loadEventOrThrow(ctx, args.eventId);
      await requireEditEvent(ctx, actorId, event);
      hostOrganizerId = event.organizerId;
    } else {
      hostOrganizerId = args.organizerId!;
      await requireManageCommunity(ctx, actorId, hostOrganizerId);
    }

    const scope = args.audienceScope ?? 'community';
    const trustedOrganizerIds =
      scope === 'community_and_trusted'
        ? (
            await listPublishedTrustedAudienceOrganizers(ctx, hostOrganizerId)
          ).map((organizer) => organizer._id)
        : [];

    return {hostOrganizerId, trustedOrganizerIds};
  },
});

export const loadRecipientCountPageInternal = internalQuery({
  args: {
    hostOrganizerId: v.id('organizers'),
    laneOrganizerId: v.id('organizers'),
    lane: v.union(v.literal('direct'), v.literal('trusted')),
    cursor: v.union(v.string(), v.null()),
    numItems: v.number(),
  },
  returns: v.object({
    emails: v.array(v.string()),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const page = await resolveAnnouncementAudiencePage(ctx, {
      hostOrganizerId: args.hostOrganizerId,
      laneOrganizerId: args.laneOrganizerId,
      lane: args.lane,
      trustedOrganizerIds: [],
      cursor: args.cursor,
      numItems: args.numItems,
      includeAttribution: false,
    });

    return {
      emails: page.recipients.map((recipient) => recipient.email),
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

/**
 * Computes exact, email-deduplicated marketing recipient counts by paging
 * through direct and (optionally) trusted community memberships in bounded
 * transactions, avoiding Convex's 4,096 index-ranges-read limit on single
 * queries past ~4,000 members.
 */
export const getRecipientCount = action({
  args: {
    eventId: v.optional(v.id('events')),
    organizerId: v.optional(v.id('organizers')),
    audienceScope: v.optional(audienceScopeValidator),
  },
  returns: v.object({
    count: v.number(),
    cappedAt500: v.boolean(),
    directCount: v.number(),
    trustLinkedCount: v.number(),
    totalCount: v.number(),
  }),
  handler: async (ctx, args) => {
    const {hostOrganizerId, trustedOrganizerIds} = await ctx.runQuery(
      internal.marketing.emails.resolveRecipientCountScopeInternal,
      args,
    );

    const collectLaneEmails = async (
      laneOrganizerId: Id<'organizers'>,
      lane: 'direct' | 'trusted',
    ): Promise<Set<string>> => {
      const emails = new Set<string>();
      let cursor: string | null = null;
      while (true) {
        const page: {
          emails: string[];
          isDone: boolean;
          continueCursor: string;
        } =
          // eslint-disable-next-line no-sequential-db-queries/sequential-db-get -- Cursor pagination is inherently sequential: each page's cursor comes from the previous result. Not an N+1 per-id fetch.
          await ctx.runQuery(
            internal.marketing.emails.loadRecipientCountPageInternal,
            {
              hostOrganizerId,
              laneOrganizerId,
              lane,
              cursor,
              numItems: RECIPIENT_COUNT_PAGE_SIZE,
            },
          );
        for (const email of page.emails) {
          emails.add(email);
        }
        if (page.isDone) break;
        cursor = page.continueCursor;
      }
      return emails;
    };

    const [directEmails, ...trustedEmailSets] = await Promise.all([
      collectLaneEmails(hostOrganizerId, 'direct'),
      ...trustedOrganizerIds.map((trustedOrgId) =>
        collectLaneEmails(trustedOrgId, 'trusted'),
      ),
    ]);

    const trustLinkedEmails = new Set<string>();
    for (const laneEmails of trustedEmailSets) {
      for (const email of laneEmails) {
        if (!directEmails.has(email)) {
          trustLinkedEmails.add(email);
        }
      }
    }

    const directCount = directEmails.size;
    const trustLinkedCount = trustLinkedEmails.size;
    const count = directCount + trustLinkedCount;

    return {
      count,
      cappedAt500: false,
      directCount,
      trustLinkedCount,
      totalCount: count,
    };
  },
});

export const scheduleAnnouncement = mutation({
  args: {
    eventId: v.id('events'),
    scheduledFor: v.number(),
    audienceScope: v.optional(audienceScopeValidator),
  },
  returns: v.id('eventMarketingEmails'),
  handler: async (ctx, args) => {
    const {user, event} = await requireEventForEdit(ctx, args.eventId);
    const callerId = user._id;

    assertMarketingAnnouncementScheduleWindow(args.scheduledFor, Date.now());

    let audienceScope = args.audienceScope;
    if (audienceScope === 'community_and_trusted') {
      const publishedTrustLinks = await listPublishedTrustedAudienceOrganizers(
        ctx,
        event.organizerId,
      );
      if (publishedTrustLinks.length === 0) {
        audienceScope = 'community';
      }
    }

    return replaceScheduledAnnouncement({
      adminId: callerId,
      ctx: {
        db: ctx.db,
        runMutation: ctx.runMutation,
        scheduler: ctx.scheduler,
      },
      eventId: args.eventId,
      scheduledFor: args.scheduledFor,
      audienceScope,
    });
  },
});

export const cancelAnnouncement = mutation({
  args: {
    eventMarketingEmailId: v.id('eventMarketingEmails'),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const record = await ctx.db.get(
      'eventMarketingEmails',
      args.eventMarketingEmailId,
    );
    if (!record) throwAppError('RECORD_NOT_FOUND', 'record_not_found');

    const {user} = await requireEventForEdit(ctx, record.eventId);
    const callerId = user._id;

    if (record.status !== 'scheduled') {
      throwAppError('NOT_SCHEDULED', 'not_scheduled');
    }

    await cancelScheduledAnnouncement({
      adminId: callerId,
      ctx: {
        db: ctx.db,
        runMutation: ctx.runMutation,
        scheduler: ctx.scheduler,
      },
      record,
    });
    return null;
  },
});

export const sendAnnouncement = internalMutation({
  args: {
    eventMarketingEmailId: v.id('eventMarketingEmails'),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await sendScheduledAnnouncement(ctx, args.eventMarketingEmailId);
    return null;
  },
});

const announcementRecipientValidator = v.object({
  userId: v.id('users'),
  email: v.string(),
  marketingPreference: v.optional(
    v.object({
      _id: v.id('marketingEmailPreferences'),
      userId: v.id('users'),
      organizerId: v.id('organizers'),
    }),
  ),
  vettedViaOrganizerIds: v.optional(v.array(v.id('organizers'))),
  globalMarketingOptOut: v.optional(v.boolean()),
});

export const dispatchAnnouncementPage = internalMutation({
  args: {
    eventMarketingEmailId: v.id('eventMarketingEmails'),
    eventId: v.id('events'),
    organizerId: v.id('organizers'),
    audienceScope: v.optional(audienceScopeValidator),
    trustedOrganizerIds: v.optional(v.array(v.id('organizers'))),
    laneIndex: v.number(),
    cursor: v.union(v.string(), v.null()),
    sentAt: v.number(),
    batchIndex: v.number(),
    delayMs: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await dispatchScheduledAnnouncementPage(ctx, args);
    return null;
  },
});

export const onAnnouncementDispatchComplete = announcementPool.defineOnComplete<
  DataModel,
  typeof announcementDispatchCompleteContextValidator,
  ReturnType<typeof v.null>
>({
  context: announcementDispatchCompleteContextValidator,
  returnValue: v.null(),
  handler: async (ctx, args) => {
    await handleAnnouncementDispatchComplete(ctx, args);
  },
});

export const deliverAnnouncementPage = internalMutation({
  args: {
    eventMarketingEmailId: v.id('eventMarketingEmails'),
    eventId: v.id('events'),
    organizerId: v.id('organizers'),
    recipients: v.array(announcementRecipientValidator),
    sentAt: v.number(),
    batchIndex: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await deliverScheduledAnnouncementPage(ctx, args);
    return null;
  },
});

export const onAnnouncementPageComplete = announcementPool.defineOnComplete<
  DataModel,
  typeof announcementPageCompleteContextValidator,
  ReturnType<typeof v.null>
>({
  context: announcementPageCompleteContextValidator,
  returnValue: v.null(),
  handler: async (ctx, args) => {
    await handleAnnouncementPageComplete(ctx, args);
  },
});

/** Retained for any in-flight `sendAnnouncementBatch` jobs scheduled before deploy. */
export const sendAnnouncementBatch = internalMutation({
  args: {
    eventMarketingEmailId: v.id('eventMarketingEmails'),
    eventId: v.id('events'),
    organizerId: v.id('organizers'),
    recipients: v.array(announcementRecipientValidator),
    sentAt: v.number(),
    batchIndex: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await sendScheduledAnnouncementBatch(ctx, args);
    return null;
  },
});

export const updateMarketingPreference = mutation({
  args: {
    organizerId: v.id('organizers'),
    optedIn: v.boolean(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const {_id: userId} = await requireUser(ctx);

    await assertMarketingOptOutAllowed(
      ctx,
      userId,
      args.organizerId,
      args.optedIn,
    );

    await upsertMarketingPreference(ctx.db, {
      organizerId: args.organizerId,
      optedIn: args.optedIn,
      userId,
    });
    return null;
  },
});

async function applyUnsubscribeAllForUser(
  ctx: MutationCtx,
  userId: Id<'users'>,
): Promise<void> {
  const adminOrganizerIds = await getUserCommunities(ctx, userId);
  await unsubscribeAllMarketingPreferencesForUser(ctx.db, {
    userId,
    adminOrganizerIds,
  });
  await ctx.db.patch('users', userId, {globalMarketingOptOut: true});
}

export const unsubscribeAll = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const {_id: userId} = await requireUser(ctx);
    await applyUnsubscribeAllForUser(ctx, userId);
    return null;
  },
});

export const clearGlobalMarketingOptOut = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const {_id: userId} = await requireUser(ctx);
    await ctx.db.patch('users', userId, {globalMarketingOptOut: false});
    return null;
  },
});

export const reEnableAll = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    await reEnableAllMarketingPreferencesForUser(ctx.db, {
      userId: user._id,
    });
    if (user.globalMarketingOptOut === true) {
      await ctx.db.patch('users', user._id, {globalMarketingOptOut: false});
    }
    return null;
  },
});

export const getGlobalOptOutStatus = query({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => {
    const user = await getAuthUser(ctx);
    return !!user?.globalMarketingOptOut;
  },
});

export const getUserPreferences = query({
  args: {},
  returns: v.array(
    v.object({
      organizerId: v.id('organizers'),
      organizerName: v.string(),
      organizerLogoStorageId: v.optional(v.nullable(v.id('_storage'))),
      optedIn: v.boolean(),
      isAdmin: v.boolean(),
    }),
  ),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const adminOrganizerIds = await getUserCommunities(ctx, userId);
    return getUserMarketingPreferences(ctx.db, userId, {adminOrganizerIds});
  },
});

export const unsubscribeByToken = internalMutation({
  args: {token: v.string()},
  returns: v.null(),
  handler: async (ctx, args) => {
    const userPreference = await findMarketingPreferenceByToken(
      ctx.db,
      args.token,
    );
    if (userPreference) {
      await assertMarketingOptOutAllowed(
        ctx,
        userPreference.userId,
        userPreference.organizerId,
        false,
      );
      await updateMarketingPreferenceByToken(ctx.db, {
        token: args.token,
        optedIn: false,
      });
      return null;
    }

    await updateAddressMarketingPreferenceByToken(ctx.db, {
      token: args.token,
      optedIn: false,
    });
    return null;
  },
});

async function assertMarketingOptOutAllowed(
  ctx: MutationCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
  optedIn: boolean,
): Promise<void> {
  if (optedIn) return;
  if (await canOptOutOfCommunityMarketing(ctx, userId, organizerId)) return;

  throwAppError(
    'ADMIN_CANNOT_OPT_OUT',
    'Community admins cannot opt out of their own community marketing emails.',
  );
}

export const getPreferencesByToken = internalQuery({
  args: {token: v.string()},
  returns: v.nullable(
    v.object({
      unsubscribedFrom: v.nullable(
        v.object({
          organizerName: v.string(),
          organizerId: v.id('organizers'),
        }),
      ),
      globalMarketingOptOut: v.boolean(),
      preferences: v.array(
        v.object({
          organizerName: v.string(),
          organizerId: v.id('organizers'),
          optedIn: v.boolean(),
          isAdmin: v.boolean(),
        }),
      ),
    }),
  ),
  handler: async (ctx, args) => {
    const userPreferences = await getMarketingPreferencesByToken(
      ctx.db,
      args.token,
      {getAdminOrganizerIds: (userId) => getUserCommunities(ctx, userId)},
    );
    if (userPreferences) {
      return userPreferences;
    }

    return getAddressMarketingPreferencesByToken(ctx.db, args.token);
  },
});

export const toggleByToken = internalMutation({
  args: {
    token: v.string(),
    optedIn: v.boolean(),
    organizerId: v.optional(v.id('organizers')),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (args.organizerId) {
      const userPreference = await findMarketingPreferenceByToken(
        ctx.db,
        args.token,
      );
      if (userPreference) {
        await assertMarketingOptOutAllowed(
          ctx,
          userPreference.userId,
          args.organizerId,
          args.optedIn,
        );
        await updateMarketingPreferenceInTokenScope(ctx.db, {
          token: args.token,
          organizerId: args.organizerId,
          optedIn: args.optedIn,
        });
        return null;
      }

      await updateAddressMarketingPreferenceInTokenScope(ctx.db, {
        token: args.token,
        organizerId: args.organizerId,
        optedIn: args.optedIn,
      });
      return null;
    }

    const userPreference = await findMarketingPreferenceByToken(
      ctx.db,
      args.token,
    );
    if (userPreference) {
      await assertMarketingOptOutAllowed(
        ctx,
        userPreference.userId,
        userPreference.organizerId,
        args.optedIn,
      );
      await updateMarketingPreferenceByToken(ctx.db, {
        token: args.token,
        optedIn: args.optedIn,
      });
      return null;
    }

    await updateAddressMarketingPreferenceByToken(ctx.db, {
      token: args.token,
      optedIn: args.optedIn,
    });
    return null;
  },
});

export const unsubscribeAllByToken = internalMutation({
  args: {token: v.string()},
  returns: v.null(),
  handler: async (ctx, args) => {
    const userPreference = await findMarketingPreferenceByToken(
      ctx.db,
      args.token,
    );
    if (userPreference) {
      await applyUnsubscribeAllForUser(ctx, userPreference.userId);
      return null;
    }

    const addressPreference = await findAddressMarketingPreferenceByToken(
      ctx.db,
      args.token,
    );
    if (!addressPreference) {
      throwAppError('INVALID_TOKEN', 'invalid_token');
    }

    await unsubscribeAllAddressMarketingPreferencesForEmail(ctx.db, {
      email: addressPreference.email,
    });
    return null;
  },
});

export const recordDeliveryOpen = internalMutation({
  args: {token: v.string()},
  returns: v.boolean(),
  handler: async (ctx, args) =>
    recordMarketingDeliveryOpen(ctx, {
      token: args.token,
    }),
});

export const recordDeliveryClick = internalMutation({
  args: {token: v.string()},
  returns: v.nullable(v.string()),
  handler: async (ctx, args) =>
    recordMarketingDeliveryClick(ctx, {
      token: args.token,
    }),
});

export const getAnnouncementStatus = query({
  args: {eventId: v.id('events')},
  returns: v.nullable(
    v.object({
      _id: v.id('eventMarketingEmails'),
      status: marketingEmailStatusValidator,
      // The last one that went out or is going out now, even if a later one was
      // scheduled or cancelled since. The other fields describe the newest one.
      lastSent: v.union(
        v.null(),
        v.object({
          sentAt: v.number(),
          recipientCount: v.optional(v.number()),
        }),
      ),
      scheduledFor: v.number(),
      recipientCount: v.optional(v.number()),
      failedBatchCount: v.optional(v.number()),
      lastFailureError: v.optional(v.string()),
      sentAt: v.optional(v.number()),
      uniqueOpenCount: v.number(),
      totalOpenCount: v.number(),
      uniqueClickCount: v.number(),
      totalClickCount: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    const statusEvent = await ctx.db.get('events', args.eventId);
    if (!statusEvent) return null;
    const {_id: userId} = await requireUser(ctx);
    await requireEditEvent(ctx, userId, statusEvent);

    const latest = await ctx.db
      .query('eventMarketingEmails')
      .withIndex('by_event', (query) => query.eq('eventId', args.eventId))
      .order('desc')
      .first();

    if (!latest) return null;

    // An announcement counts as sent from the moment it starts going out, so
    // publishing again mid-send doesn't default to emailing everyone twice.
    const [sent] = pruneNull(
      await Promise.all(
        (['sending', 'sent', 'partial'] as const).map((status) =>
          ctx.db
            .query('eventMarketingEmails')
            .withIndex('by_event_and_status', (query) =>
              query.eq('eventId', args.eventId).eq('status', status),
            )
            .order('desc')
            .first(),
        ),
      ),
    ).sort((left, right) => right._creationTime - left._creationTime);

    const stats = await readShardedMarketingEmailStats(ctx, latest._id);
    return {
      _id: latest._id,
      status: latest.status,
      lastSent: sent
        ? {
            sentAt: sent.sentAt ?? sent.scheduledFor,
            // Still climbing while the announcement is going out.
            ...(sent.status === 'sending'
              ? {}
              : {recipientCount: sent.recipientCount}),
          }
        : null,
      scheduledFor: latest.scheduledFor,
      recipientCount: latest.recipientCount,
      ...(latest.failedBatchCount !== undefined
        ? {failedBatchCount: latest.failedBatchCount}
        : {}),
      ...(latest.lastFailureError !== undefined
        ? {lastFailureError: latest.lastFailureError}
        : {}),
      sentAt: latest.sentAt,
      uniqueOpenCount: stats.uniqueOpenCount,
      totalOpenCount: stats.totalOpenCount,
      uniqueClickCount: stats.uniqueClickCount,
      totalClickCount: stats.totalClickCount,
    };
  },
});
