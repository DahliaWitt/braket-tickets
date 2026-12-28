import type {Id} from '../../_generated/dataModel';
import type {MutationCtx, QueryCtx} from '../../_generated/server';
import {requireUser} from '../../lib/auth_identity';
import {
  grantCommunityScannerRole,
  isCommunityAdmin,
  isCommunityScanner,
  listCommunityScannerIds,
  revokeCommunityScannerRole,
} from '../../lib/authz';
import {
  listScannableCommunityIds,
  requireManageCommunity,
} from '../../lib/access';
import {rateLimiter} from '../../lib/rate_limits';
import {insertAdminAuditLog} from '../../lib/admin_audit_log';
import {mapEventsWithPosterUrls} from '../../lib/events/read_models';
import {
  buildCommunityUserRows,
  type CommunityUserRow,
} from '../../lib/users/helpers';
import {searchCommunityMembers} from '../../lib/users/community_members';
import {throwAppError} from '../../lib/errors';

const GRANT_CANDIDATE_SEARCH_LIMIT = 10;
const GRANT_CANDIDATE_SEARCH_TERM_MAX_LENGTH = 100;

export async function grantCommunityScanner(
  ctx: MutationCtx,
  args: {userId: Id<'users'>; organizerId: Id<'organizers'>},
): Promise<null> {
  const {_id: callerId} = await requireUser(ctx);

  await requireManageCommunity(ctx, callerId, args.organizerId);

  if (await isCommunityAdmin(ctx, args.userId, args.organizerId)) {
    throwAppError(
      'ALREADY_COMMUNITY_ADMIN',
      'This user is already an admin. Admins can already check in guests.',
    );
  }

  const roleAdded = !(await isCommunityScanner(
    ctx,
    args.userId,
    args.organizerId,
  ));
  if (!roleAdded) return null;

  await rateLimiter.limit(ctx, 'grantCommunityScanner', {
    key: callerId,
    throws: true,
  });

  await grantCommunityScannerRole(ctx, args.userId, args.organizerId, {
    actorId: callerId,
  });

  await insertAdminAuditLog(
    {db: ctx.db, meta: ctx.meta},
    {
      adminId: callerId,
      action: 'community_scanner.grant',
      organizerId: args.organizerId,
      targetUserId: args.userId,
    },
  );

  return null;
}

export async function revokeCommunityScanner(
  ctx: MutationCtx,
  args: {userId: Id<'users'>; organizerId: Id<'organizers'>},
): Promise<null> {
  const {_id: callerId} = await requireUser(ctx);

  const isSelfResign = callerId === args.userId;
  if (!isSelfResign) {
    await requireManageCommunity(ctx, callerId, args.organizerId);
  }

  const roleRemoved = await isCommunityScanner(
    ctx,
    args.userId,
    args.organizerId,
  );
  if (!roleRemoved) return null;

  await rateLimiter.limit(ctx, 'revokeCommunityScanner', {
    key: callerId,
    throws: true,
  });

  await revokeCommunityScannerRole(ctx, args.userId, args.organizerId, {
    actorId: callerId,
  });

  await insertAdminAuditLog(
    {db: ctx.db, meta: ctx.meta},
    {
      adminId: callerId,
      action: 'community_scanner.revoke',
      organizerId: args.organizerId,
      targetUserId: args.userId,
    },
  );

  return null;
}

export async function listCommunityScanners(
  ctx: QueryCtx,
  args: {organizerId: Id<'organizers'>},
): Promise<CommunityUserRow[]> {
  const {_id: userId} = await requireUser(ctx);
  await requireManageCommunity(ctx, userId, args.organizerId);
  return await buildCommunityUserRows(
    ctx,
    args.organizerId,
    await listCommunityScannerIds(ctx, args.organizerId),
  );
}

/**
 * Searches the caller's community members for door-staff grant candidates.
 * Every candidate is verified against authz membership in `organizerId`, so
 * this cannot be used to enumerate platform users outside the community.
 * Preserves `searchCapped` from `searchCommunityMembers` so the UI never
 * presents an incomplete search as "no members match".
 */
export async function searchScannerGrantCandidates(
  ctx: QueryCtx,
  args: {organizerId: Id<'organizers'>; searchTerm: string},
): Promise<{results: CommunityUserRow[]; searchCapped: boolean}> {
  const {_id: callerId} = await requireUser(ctx);
  await requireManageCommunity(ctx, callerId, args.organizerId);

  const trimmedTerm = args.searchTerm
    .trim()
    .slice(0, GRANT_CANDIDATE_SEARCH_TERM_MAX_LENGTH);
  if (!trimmedTerm) return {results: [], searchCapped: false};

  const {results, searchCapped} = await searchCommunityMembers(
    ctx,
    args.organizerId,
    trimmedTerm,
    {source: 'ours', scopedLimit: GRANT_CANDIDATE_SEARCH_LIMIT},
  );

  return {
    results: await buildCommunityUserRows(
      ctx,
      args.organizerId,
      results.map((row) => row.user._id),
    ),
    searchCapped,
  };
}

export async function hasAnyAssignment(ctx: QueryCtx): Promise<boolean> {
  const {_id: callerId} = await requireUser(ctx);
  return (await listScannableCommunityIds(ctx, callerId)).length > 0;
}

export async function listMyScannerEvents(
  ctx: QueryCtx,
): Promise<Awaited<ReturnType<typeof mapEventsWithPosterUrls>>> {
  const {_id: callerId} = await requireUser(ctx);

  const organizerIds = await listScannableCommunityIds(ctx, callerId);
  if (organizerIds.length === 0) return [];

  const eventArrays = await Promise.all(
    organizerIds.map((organizerId) =>
      ctx.db
        .query('events')
        .withIndex('by_organizer_status', (q) =>
          q.eq('organizerId', organizerId).eq('status', 'published'),
        )
        .take(200),
    ),
  );

  return await mapEventsWithPosterUrls(ctx, eventArrays.flat());
}
