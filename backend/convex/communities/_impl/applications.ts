import {type Infer} from 'convex/values';
import type {PaginationOptions, PaginationResult} from 'convex/server';
import type {Doc, Id} from '../../_generated/dataModel';
import type {MutationCtx, QueryCtx} from '../../_generated/server';
import {batchGetUsers} from '../../lib/batch_utils';
import {guardEmailDedup} from '../../lib/email_dedup';
import {getAuthUserId, requireUser} from '../../lib/auth_identity';
import {
  validateApplicationAnswers,
  validateApplicationAnswersForVettingQuestions,
  validateStringLength,
  MAX_REASON_LENGTH,
} from '../../lib/validation';
import {
  canViewCommunityForVetting,
  isPlatformAdmin,
  requireManageCommunity,
  requirePlatformAdmin,
} from '../../lib/access';
import {
  getUserCommunities,
  addMember,
  isCommunityMember,
} from '../../lib/authz';
import {removeMemberWithAdminCascade} from '../../lib/users/membership';
import {rateLimiter} from '../../lib/rate_limits';
import {enqueueEmailDelivery} from '../../lib/email_delivery_wrapper';
import {communityReplyTo} from '../../lib/email/reply_to';
import {
  assertValidApplicationReinstateTransition,
  assertValidApplicationReviewTransition,
  assertValidApplicationRevocationTransition,
  buildApplicationReinstatePatch,
  buildApplicationReviewPatch,
  buildApplicationRevocationPatch,
} from '../../lib/application_transitions';
import {auditUserName, recordAuditLog} from '../../lib/audit_log';
import {loadApplicationSubmissionEmails} from '../../lib/applications/queries';
import {buildApplicationDecisionEmail} from '../../lib/applications/notifications';
import {ensureApprovedMarketingPreference} from '../../lib/marketing_emails/preferences';
import {
  buildApplicationListRows,
  getLatestApplicationForOrganizer,
  mapApplicationsWithOrganizers,
} from '../../lib/applications/read_models';
import {
  applicationsByUserAndOrganizerQuery,
  applicationsByUserAndOrganizerStatusQuery,
  applicationsByUserQuery,
  applicationsByUserStatusQuery,
} from '../../lib/applications/loaders';
import {APPLICATION_STATUSES} from '@shared/domain/application-status';
import {
  applicationAnswersValidator,
  type ApplicationStatus,
} from '../../lib/applications/validators';
import {throwConflict, throwNotFound} from '../../lib/errors';

type AuthCtx = Parameters<typeof getAuthUserId>[0];

const EMPTY_APPLICATIONS_PAGE = {
  page: [],
  isDone: true,
  continueCursor: '',
};

const GLOBAL_APPLICATION_SEARCH_CANDIDATE_LIMIT = 200;
const APPLICATION_EXACT_SCAN_LIMIT = 500;
const APPLICATION_SEARCH_USER_BATCH_SIZE = 50;
const DEFAULT_APPLICATION_SEARCH_LIMIT = 50;
const MAX_APPLICATION_SEARCH_LIMIT = 100;
const MAX_APPLICATIONS_PER_USER_SCAN = 50;

async function requireApplicationAdmin(
  ctx: AuthCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'> | undefined,
): Promise<void> {
  if (organizerId) {
    await requireManageCommunity(ctx, userId, organizerId);
    return;
  }

  await requirePlatformAdmin(ctx, userId);
}

async function sendApplicationDecisionEmail(
  ctx: MutationCtx,
  args: {
    applicationId: Id<'applications'>;
    organizerId?: Id<'organizers'>;
    recipientUserId: Id<'users'>;
    status: 'approved' | 'rejected';
    denyReason?: string;
  },
): Promise<void> {
  const [recipientUser, organizer] = await Promise.all([
    ctx.db.get('users', args.recipientUserId),
    args.organizerId ? ctx.db.get('organizers', args.organizerId) : null,
  ]);
  const emailPayload = buildApplicationDecisionEmail({
    status: args.status,
    recipient: recipientUser,
    communityName: organizer?.name,
    communityParam: organizer?.slug ?? args.organizerId,
    denyReason: args.denyReason,
  });
  if (!emailPayload) return;

  await enqueueEmailDelivery(
    ctx,
    {
      to: emailPayload.to,
      subject: emailPayload.subject,
      html: emailPayload.html,
      // The community made this decision, so the applicant's reply goes to
      // it. Platform-level vetting (no organizer) keeps the platform address.
      replyTo: communityReplyTo(organizer),
    },
    {
      source: 'application',
      sourceId: args.applicationId as string,
      recipient: emailPayload.to,
    },
  );
}

export async function submitApplication(
  ctx: MutationCtx,
  args: {
    organizerId?: Id<'organizers'>;
    answers: Infer<typeof applicationAnswersValidator>;
  },
): Promise<Id<'applications'>> {
  const {_id: userId} = await requireUser(ctx);

  if (
    args.organizerId &&
    (await isCommunityMember(ctx, userId, args.organizerId))
  ) {
    throwConflict('You are already a member of this community.');
  }

  const organizer = args.organizerId
    ? await ctx.db.get('organizers', args.organizerId)
    : null;
  if (args.organizerId && !organizer) {
    throwNotFound('Community');
  }
  if (organizer) {
    if (!(await canViewCommunityForVetting(ctx, userId, organizer))) {
      throwNotFound('Community');
    }
    validateApplicationAnswersForVettingQuestions(
      args.answers,
      organizer.vettingQuestions ?? [],
    );
  } else {
    validateApplicationAnswers(args.answers);
  }

  await rateLimiter.limit(ctx, 'submitApplication', {
    key: userId,
    throws: true,
  });

  const existing = args.organizerId
    ? await applicationsByUserAndOrganizerStatusQuery(
        ctx.db,
        userId,
        args.organizerId,
        'pending',
      ).first()
    : ((
        await applicationsByUserStatusQuery(ctx.db, userId, 'pending').take(100)
      ).find((application) => application.organizerId === undefined) ?? null);

  if (existing) {
    throwConflict('You already have a pending application for this community.');
  }

  const applicationId = await ctx.db.insert('applications', {
    userId,
    organizerId: args.organizerId,
    status: 'pending',
    answers: args.answers,
  });

  if (args.organizerId) {
    const emailPayloads = await loadApplicationSubmissionEmails(ctx, {
      applicantUserId: userId,
      organizerId: args.organizerId,
    });

    await Promise.all(
      emailPayloads.map(async (emailPayload) => {
        const dedupKey = `vetting-notify-${applicationId}-${emailPayload.recipientUserId}`;
        const alreadySent = await guardEmailDedup(ctx, dedupKey);
        if (alreadySent) return;

        await enqueueEmailDelivery(
          ctx,
          {
            to: emailPayload.to,
            subject: emailPayload.subject,
            html: emailPayload.html,
          },
          {
            source: 'application',
            sourceId: applicationId as string,
            recipient: emailPayload.to,
          },
        );
      }),
    );
  }

  return applicationId;
}

export async function getMyApplication(ctx: QueryCtx) {
  const userId = await getAuthUserId(ctx);
  if (!userId) return null;

  return await applicationsByUserQuery(ctx.db, userId).order('desc').first();
}

export async function getMyApplicationForOrganizer(
  ctx: QueryCtx,
  args: {organizerId: Id<'organizers'>},
) {
  const userId = await getAuthUserId(ctx);
  if (!userId) return null;

  const organizerApp = await getLatestApplicationForOrganizer(ctx, {
    userId,
    organizerId: args.organizerId,
  });

  return organizerApp ?? null;
}

export async function getMyApplications(ctx: QueryCtx) {
  const userId = await getAuthUserId(ctx);
  if (!userId) return [];

  // TODO(BRA-410): Cursor-paginate this list API; avoid all-results reads in queries.
  // eslint-disable-next-line @convex-dev/no-collect-in-query -- Temporary all-results API until pagination is added.
  const rows = await applicationsByUserQuery(ctx.db, userId)
    .order('desc')
    .collect();

  if (rows.length === 0) return [];
  return mapApplicationsWithOrganizers(ctx, rows);
}

function withReason(summary: string, reason: string | undefined): string {
  return reason ? `${summary}: ${reason}` : summary;
}

export async function reviewApplication(
  ctx: MutationCtx,
  args: {
    applicationId: Id<'applications'>;
    status: 'approved' | 'rejected';
    denyReason?: string;
    reason?: string;
  },
) {
  const {_id: actorId} = await requireUser(ctx);
  const denyReason = args.denyReason ?? args.reason;
  validateStringLength(denyReason, 'Deny reason', MAX_REASON_LENGTH);

  const app = await ctx.db.get('applications', args.applicationId);
  if (!app) throwNotFound('Application');

  await requireApplicationAdmin(ctx, actorId, app.organizerId);

  assertValidApplicationReviewTransition(app.status);

  await ctx.db.patch(
    'applications',
    args.applicationId,
    buildApplicationReviewPatch(args.status, actorId, denyReason),
  );

  if (args.status === 'approved') {
    await ensureApprovedMarketingPreference(ctx.db, {
      userId: app.userId,
      organizerId: app.organizerId,
    });

    if (app.organizerId) {
      await addMember(ctx, app.userId, app.organizerId, {actorId});
    }

    await sendApplicationDecisionEmail(ctx, {
      applicationId: args.applicationId,
      organizerId: app.organizerId,
      recipientUserId: app.userId,
      status: 'approved',
    });
  } else if (args.status === 'rejected') {
    await sendApplicationDecisionEmail(ctx, {
      applicationId: args.applicationId,
      organizerId: app.organizerId,
      recipientUserId: app.userId,
      status: 'rejected',
      denyReason,
    });
  }

  if (app.organizerId) {
    await recordAuditLog(ctx, {
      organizerId: app.organizerId,
      actorId,
      type: 'application.review',
      summary: withReason(
        `${args.status === 'approved' ? 'Approved' : 'Rejected'} ${await auditUserName(ctx, app.userId)}'s application`,
        args.status === 'rejected' ? denyReason : undefined,
      ),
    });
  }

  return null;
}

export async function revokeApplication(
  ctx: MutationCtx,
  args: {
    applicationId: Id<'applications'>;
    reason?: string;
  },
) {
  const {_id: actorId} = await requireUser(ctx);

  validateStringLength(args.reason, 'Reason', MAX_REASON_LENGTH);

  const app = await ctx.db.get('applications', args.applicationId);
  if (!app) throwNotFound('Application');

  await requireApplicationAdmin(ctx, actorId, app.organizerId);

  assertValidApplicationRevocationTransition(app.status);

  await ctx.db.patch(
    'applications',
    args.applicationId,
    buildApplicationRevocationPatch(actorId, args.reason),
  );

  if (app.organizerId) {
    await removeMemberWithAdminCascade(ctx, {
      userId: app.userId,
      organizerId: app.organizerId,
      actorId,
    });
  }

  if (app.organizerId) {
    await recordAuditLog(ctx, {
      organizerId: app.organizerId,
      actorId,
      type: 'application.revoke',
      summary: withReason(
        `Revoked ${await auditUserName(ctx, app.userId)}'s membership`,
        args.reason,
      ),
    });
  }

  return null;
}

export async function reinstateApplication(
  ctx: MutationCtx,
  args: {
    applicationId: Id<'applications'>;
    force?: boolean;
  },
) {
  const {_id: actorId} = await requireUser(ctx);

  const app = await ctx.db.get('applications', args.applicationId);
  if (!app) throwNotFound('Application');

  await requireApplicationAdmin(ctx, actorId, app.organizerId);

  assertValidApplicationReinstateTransition(app.status);

  if (app.organizerId && !args.force) {
    const latestApp = await getLatestApplicationForOrganizer(ctx, {
      userId: app.userId,
      organizerId: app.organizerId,
    });
    if (latestApp && latestApp._id !== args.applicationId) {
      return {
        conflict: 'newer_application' as const,
        newerStatus: latestApp.status,
      };
    }
  }

  await ctx.db.patch(
    'applications',
    args.applicationId,
    buildApplicationReinstatePatch(actorId),
  );

  if (app.organizerId) {
    await ensureApprovedMarketingPreference(ctx.db, {
      userId: app.userId,
      organizerId: app.organizerId,
    });
    await addMember(ctx, app.userId, app.organizerId, {actorId});

    await sendApplicationDecisionEmail(ctx, {
      applicationId: args.applicationId,
      organizerId: app.organizerId,
      recipientUserId: app.userId,
      status: 'approved',
    });
  }

  if (app.organizerId) {
    await recordAuditLog(ctx, {
      organizerId: app.organizerId,
      actorId,
      type: 'application.reinstate',
      summary: `Reinstated ${await auditUserName(ctx, app.userId)}'s membership`,
    });
  }

  return null;
}

async function paginateSingleOrganizerApplications(
  ctx: QueryCtx,
  organizerId: Id<'organizers'>,
  args: {
    paginationOpts: PaginationOptions;
    status?: ApplicationStatus;
    excludeStatus?: ApplicationStatus;
  },
): Promise<PaginationResult<Doc<'applications'>>> {
  if (args.status !== undefined) {
    return await ctx.db
      .query('applications')
      .withIndex('by_organizer_status', (query) =>
        query.eq('organizerId', organizerId).eq('status', args.status!),
      )
      .order('desc')
      .paginate(args.paginationOpts);
  }
  if (args.excludeStatus !== undefined) {
    // Native `.paginate()` is required so Convex pins page boundaries in live
    // queries (`onPaginatedUpdate_experimental`). `by_organizer_and_creation`
    // scopes reads to one community, and excluding `'pending'` is
    // high-selectivity (~95%+) because pending apps are a small transient queue.
    return await ctx.db
      .query('applications')
      .withIndex('by_organizer_and_creation', (query) =>
        query.eq('organizerId', organizerId),
      )
      .order('desc')
      // eslint-disable-next-line @convex-dev/no-filter-in-query -- Native paginate pins live page ends; single-organizer index range with high-selectivity exclusion.
      .filter((query) => query.neq(query.field('status'), args.excludeStatus!))
      .paginate(args.paginationOpts);
  }
  return await ctx.db
    .query('applications')
    .withIndex('by_organizer_and_creation', (query) =>
      query.eq('organizerId', organizerId),
    )
    .order('desc')
    .paginate(args.paginationOpts);
}

async function resolveAdminApplicationScope(
  ctx: QueryCtx,
  organizerId?: Id<'organizers'>,
): Promise<
  | {allowed: false}
  | {allowed: true; isRoot: boolean; communityIds: Id<'organizers'>[]}
> {
  const userId = await getAuthUserId(ctx);
  if (!userId) return {allowed: false};

  const isRoot = await isPlatformAdmin(ctx, userId);
  if (isRoot) {
    return {allowed: true, isRoot: true, communityIds: []};
  }

  const communityIds = await getUserCommunities(ctx, userId);
  if (communityIds.length === 0) return {allowed: false};
  if (organizerId && !communityIds.includes(organizerId)) {
    return {allowed: false};
  }
  return {allowed: true, isRoot: false, communityIds};
}

export async function listApplications(
  ctx: QueryCtx,
  args: {
    paginationOpts: PaginationOptions;
    status?: ApplicationStatus;
    excludeStatus?: ApplicationStatus;
    organizerId?: Id<'organizers'>;
  },
) {
  const scope = await resolveAdminApplicationScope(ctx, args.organizerId);
  if (!scope.allowed) return EMPTY_APPLICATIONS_PAGE;

  if (args.paginationOpts.numItems <= 0) {
    return {
      page: [],
      isDone: false,
      continueCursor: args.paginationOpts.cursor ?? '',
    };
  }

  if (args.status !== undefined && args.status === args.excludeStatus) {
    return EMPTY_APPLICATIONS_PAGE;
  }

  let result: PaginationResult<Doc<'applications'>>;
  const singleOrganizerId =
    args.organizerId ??
    (!scope.isRoot && scope.communityIds.length === 1
      ? scope.communityIds[0]
      : undefined);

  if (singleOrganizerId) {
    result = await paginateSingleOrganizerApplications(ctx, singleOrganizerId, {
      paginationOpts: args.paginationOpts,
      status: args.status,
      excludeStatus: args.excludeStatus,
    });
  } else if (scope.isRoot) {
    if (args.status !== undefined) {
      result = await ctx.db
        .query('applications')
        .withIndex('by_status', (query) => query.eq('status', args.status!))
        .order('desc')
        .paginate(args.paginationOpts);
    } else if (args.excludeStatus !== undefined) {
      result = await ctx.db
        .query('applications')
        .order('desc')
        // eslint-disable-next-line @convex-dev/no-filter-in-query -- Native paginate pins live page ends for unscoped root history listing.
        .filter((query) =>
          query.neq(query.field('status'), args.excludeStatus!),
        )
        .paginate(args.paginationOpts);
    } else {
      result = await ctx.db
        .query('applications')
        .order('desc')
        .paginate(args.paginationOpts);
    }
  } else {
    // Unscoped multi-community admin (rare: UI always passes organizerId).
    const baseQuery =
      args.status !== undefined
        ? ctx.db
            .query('applications')
            .withIndex('by_status', (query) => query.eq('status', args.status!))
        : ctx.db.query('applications');
    result = await baseQuery
      .order('desc')
      // eslint-disable-next-line @convex-dev/no-filter-in-query -- Native paginate pins live page ends across a multi-community admin's managed communities.
      .filter((query) => {
        const orgPredicate = query.or(
          ...scope.communityIds.map((orgId) =>
            query.eq(query.field('organizerId'), orgId),
          ),
        );
        if (args.excludeStatus !== undefined && args.status === undefined) {
          return query.and(
            orgPredicate,
            query.neq(query.field('status'), args.excludeStatus),
          );
        }
        return orgPredicate;
      })
      .paginate(args.paginationOpts);
  }

  return {
    ...result,
    page: await buildApplicationListRows(ctx, result.page),
  };
}

function nextLexicographicPrefix(prefix: string): string | null {
  if (prefix.length === 0) return null;
  const lastCode = prefix.charCodeAt(prefix.length - 1);
  if (lastCode === 0xffff) return null;
  return prefix.slice(0, -1) + String.fromCharCode(lastCode + 1);
}

async function tryLoadAllTabApplicationsBounded(
  ctx: QueryCtx,
  args: {
    singleOrganizerId?: Id<'organizers'>;
    isRoot: boolean;
    communityIds: ReadonlyArray<Id<'organizers'>>;
    statuses?: ReadonlyArray<ApplicationStatus>;
  },
): Promise<Doc<'applications'>[] | null> {
  const cap = APPLICATION_EXACT_SCAN_LIMIT + 1;
  const targetStatuses = args.statuses;

  if (args.singleOrganizerId) {
    const orgId = args.singleOrganizerId;
    const chunks = targetStatuses
      ? await Promise.all(
          targetStatuses.map((status) =>
            ctx.db
              .query('applications')
              .withIndex('by_organizer_status', (query) =>
                query.eq('organizerId', orgId).eq('status', status),
              )
              .order('desc')
              .take(cap),
          ),
        )
      : [
          await ctx.db
            .query('applications')
            .withIndex('by_organizer_and_creation', (query) =>
              query.eq('organizerId', orgId),
            )
            .order('desc')
            .take(cap),
        ];
    const combined = chunks.flat();
    return combined.length <= APPLICATION_EXACT_SCAN_LIMIT ? combined : null;
  }

  if (args.isRoot) {
    const chunks = targetStatuses
      ? await Promise.all(
          targetStatuses.map((status) =>
            ctx.db
              .query('applications')
              .withIndex('by_status', (query) => query.eq('status', status))
              .order('desc')
              .take(cap),
          ),
        )
      : [await ctx.db.query('applications').order('desc').take(cap)];
    const combined = chunks.flat();
    return combined.length <= APPLICATION_EXACT_SCAN_LIMIT ? combined : null;
  }

  const queries = args.communityIds.flatMap((orgId) =>
    targetStatuses
      ? targetStatuses.map((status) =>
          ctx.db
            .query('applications')
            .withIndex('by_organizer_status', (query) =>
              query.eq('organizerId', orgId).eq('status', status),
            )
            .order('desc')
            .take(cap),
        )
      : [
          ctx.db
            .query('applications')
            .withIndex('by_organizer_and_creation', (query) =>
              query.eq('organizerId', orgId),
            )
            .order('desc')
            .take(cap),
        ],
  );
  const chunks = await Promise.all(queries);
  const combined = chunks.flat();
  return combined.length <= APPLICATION_EXACT_SCAN_LIMIT ? combined : null;
}

/**
 * Searches all applications in an admin's current tab (pending or history) by
 * applicant name or email without requiring manual "load more" clicks.
 *
 * Tabs with at most `APPLICATION_EXACT_SCAN_LIMIT` (500) rows run an exact
 * case-insensitive substring scan over every applicant's name and email, so
 * partial matches are never missed and `searchCapped` is true only when matches
 * exceed `limit`.
 *
 * Above 500 rows, falls back to indexed lookup (exact email, full-text name,
 * and email prefix) and always sets `searchCapped: true` so the admin is warned
 * whenever arbitrary substring matches could have been missed.
 */
export async function searchApplications(
  ctx: QueryCtx,
  args: {
    searchTerm: string;
    status?: ApplicationStatus;
    excludeStatus?: ApplicationStatus;
    organizerId?: Id<'organizers'>;
    limit?: number;
  },
) {
  const scope = await resolveAdminApplicationScope(ctx, args.organizerId);
  if (!scope.allowed) {
    return {results: [], searchCapped: false};
  }

  const trimmedTerm = args.searchTerm.trim();
  if (!trimmedTerm) {
    return {results: [], searchCapped: false};
  }

  if (args.status !== undefined && args.status === args.excludeStatus) {
    return {results: [], searchCapped: false};
  }

  const scopedLimit = Math.max(
    1,
    Math.min(
      args.limit ?? DEFAULT_APPLICATION_SEARCH_LIMIT,
      MAX_APPLICATION_SEARCH_LIMIT,
    ),
  );
  const singleOrganizerId =
    args.organizerId ??
    (!scope.isRoot && scope.communityIds.length === 1
      ? scope.communityIds[0]
      : undefined);
  const allowedOrgSet =
    !scope.isRoot && !singleOrganizerId ? new Set(scope.communityIds) : null;
  const statuses: ReadonlyArray<ApplicationStatus> | undefined =
    args.status !== undefined
      ? [args.status]
      : args.excludeStatus !== undefined
        ? APPLICATION_STATUSES.filter((status) => status !== args.excludeStatus)
        : undefined;

  const lowerTerm = trimmedTerm.toLowerCase();

  // Exact tab scan first whenever the tab has <= 500 rows, guaranteeing every
  // name or email substring match is found without relying on prefix/token indexes.
  const allTabApps = await tryLoadAllTabApplicationsBounded(ctx, {
    singleOrganizerId,
    isRoot: scope.isRoot,
    communityIds: scope.communityIds,
    statuses,
  });
  if (allTabApps !== null) {
    const userMap = await batchGetUsers(
      ctx,
      allTabApps.map((app) => app.userId),
    );
    const exactMatches = allTabApps
      .filter((app) => {
        const user = userMap.get(app.userId);
        const name = user?.name?.toLowerCase() ?? '';
        const email = user?.email?.toLowerCase() ?? '';
        return name.includes(lowerTerm) || email.includes(lowerTerm);
      })
      .sort((left, right) => right._creationTime - left._creationTime);

    return {
      results: await buildApplicationListRows(
        ctx,
        exactMatches.slice(0, scopedLimit),
      ),
      searchCapped: exactMatches.length > scopedLimit,
    };
  }

  // Tab exceeds 500 rows: use indexed lookup (exact email, full-text name,
  // email prefix) and report `searchCapped: true` because mid-string substrings
  // cannot be checked exhaustively without scanning every row.
  const emailPrefixEnd = nextLexicographicPrefix(lowerTerm);

  const [exactEmailMatches, nameCandidates, emailPrefixCandidates] =
    await Promise.all([
      ctx.db
        .query('users')
        .withIndex('email', (query) => query.eq('email', lowerTerm))
        .take(10),
      ctx.db
        .query('users')
        .withSearchIndex('search_name_email', (query) =>
          query.search('name', trimmedTerm),
        )
        .take(GLOBAL_APPLICATION_SEARCH_CANDIDATE_LIMIT + 1),
      emailPrefixEnd
        ? ctx.db
            .query('users')
            .withIndex('email', (query) =>
              query.gte('email', lowerTerm).lt('email', emailPrefixEnd),
            )
            .take(GLOBAL_APPLICATION_SEARCH_CANDIDATE_LIMIT + 1)
        : Promise.resolve([]),
    ]);

  const seenUsers = new Set<Id<'users'>>();
  const candidateUsers: Doc<'users'>[] = [];
  for (const branch of [
    exactEmailMatches,
    nameCandidates.slice(0, GLOBAL_APPLICATION_SEARCH_CANDIDATE_LIMIT),
    emailPrefixCandidates.slice(0, GLOBAL_APPLICATION_SEARCH_CANDIDATE_LIMIT),
  ]) {
    for (const user of branch) {
      if (seenUsers.has(user._id)) continue;
      const name = user.name?.toLowerCase() ?? '';
      const email = user.email?.toLowerCase() ?? '';
      if (!name.includes(lowerTerm) && !email.includes(lowerTerm)) continue;
      seenUsers.add(user._id);
      candidateUsers.push(user);
    }
  }

  const matchedApps: Doc<'applications'>[] = [];
  const loadAppsForCandidate = async (
    candidateUserId: Id<'users'>,
  ): Promise<Doc<'applications'>[]> => {
    if (singleOrganizerId && args.status !== undefined) {
      return await applicationsByUserAndOrganizerStatusQuery(
        ctx.db,
        candidateUserId,
        singleOrganizerId,
        args.status,
      )
        .order('desc')
        .take(MAX_APPLICATIONS_PER_USER_SCAN);
    }
    if (singleOrganizerId) {
      return await applicationsByUserAndOrganizerQuery(
        ctx.db,
        candidateUserId,
        singleOrganizerId,
      )
        .order('desc')
        .take(MAX_APPLICATIONS_PER_USER_SCAN);
    }
    if (args.status !== undefined) {
      return await applicationsByUserStatusQuery(
        ctx.db,
        candidateUserId,
        args.status,
      )
        .order('desc')
        .take(MAX_APPLICATIONS_PER_USER_SCAN);
    }
    return await applicationsByUserQuery(ctx.db, candidateUserId)
      .order('desc')
      .take(MAX_APPLICATIONS_PER_USER_SCAN);
  };

  for (
    let offset = 0;
    offset < candidateUsers.length;
    offset += APPLICATION_SEARCH_USER_BATCH_SIZE
  ) {
    const batch = candidateUsers.slice(
      offset,
      offset + APPLICATION_SEARCH_USER_BATCH_SIZE,
    );
    const perUserApps = await Promise.all(
      batch.map((candidate) => loadAppsForCandidate(candidate._id)),
    );
    for (const apps of perUserApps) {
      for (const app of apps) {
        if (args.status !== undefined && app.status !== args.status) continue;
        if (
          args.excludeStatus !== undefined &&
          app.status === args.excludeStatus
        ) {
          continue;
        }
        if (
          allowedOrgSet &&
          (!app.organizerId || !allowedOrgSet.has(app.organizerId))
        ) {
          continue;
        }
        matchedApps.push(app);
      }
    }
  }

  matchedApps.sort((left, right) => right._creationTime - left._creationTime);
  const limited = matchedApps.slice(0, scopedLimit);

  return {
    results: await buildApplicationListRows(ctx, limited),
    searchCapped: true,
  };
}
