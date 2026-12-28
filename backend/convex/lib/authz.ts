import {Authz, definePermissions, defineRoles} from '@djpanda/convex-authz';
import type {PaginationOptions} from 'convex/server';

import {pruneNull} from 'convex-helpers';
import {getAll} from 'convex-helpers/server/relationships';
import type {Doc, Id} from '../_generated/dataModel';
import type {MutationCtx, QueryCtx} from '../_generated/server';
import {components} from '../_generated/api';

import {isPublishedCommunity} from './community_status';
import {assertTrustLinkLimit} from './trust_links';
import {
  decrementOrganizerMemberCount,
  getOrganizerMemberCount,
  incrementOrganizerMemberCount,
} from './communities/member_counter';

export const AUTHZ_NAMESPACE_ID = 'platform';

export const PERMISSIONS = definePermissions({
  platform: {admin: true},
  community: {view: true, members: true, admin: true},
  event: {
    purchase: true,
    roster: true,
    create: true,
    edit: true,
    manage: true,
    scan: true,
  },
});

// There is no `event:view` permission. Read access to an event is NOT a single
// grant: publicly visible published events need no permission; published
// private events in live communities resolve through `event:purchase` (see
// `resolvePurchaseAccessForUser`); and restricted-visibility events (draft,
// cancelled, orphaned, or in an unpublished community) are gated in
// `canViewEvent` on `event:manage`/`event:edit` — i.e. only organizers who can
// modify the event (community admins, and root admins via the global fallback).
//
// This deliberately withholds restricted-event reads from `member` and
// `community_scanner`. An earlier design granted those roles an `event:view`
// permission that was consulted only by the restricted branch, which let every
// vetted member and door-staff scanner read the full detail of a community's
// unpublished/cancelled events — inverting the visibility ladder (a scanner is
// already denied a published *private* event, yet gained the strictly-less-
// public draft). Gating on manage/edit closes that leak and, unlike a view
// permission, cannot be reopened by stale materialized permission rows: members
// and scanners never held manage/edit. Scanners still work *published* events
// via `event:roster`/`event:scan`, both lifecycle-gated to `published` in
// `canViewEventRoster`/`canScanEvent`.
export const ROLES = defineRoles(PERMISSIONS, {
  root_admin: {
    platform: ['admin'],
    community: ['view', 'members', 'admin'],
    event: ['purchase', 'roster', 'create', 'edit', 'manage', 'scan'],
  },
  community_admin: {
    community: ['view', 'members', 'admin'],
    event: ['purchase', 'roster', 'create', 'edit', 'manage', 'scan'],
  },
  community_scanner: {
    community: ['view'],
    event: ['roster', 'scan'],
  },
  member: {
    community: ['view'],
    event: ['purchase'],
  },
});

// Invariant: `backend/convex/lib/access/permissions.ts` (`getUserPermissionSnapshot`)
// reads effective permissions via `authz.getUserPermissions`, which omits ABAC
// `policyResult`/`policyName` and filters `expiresAt` after `.take(1000)`.
// Do NOT add ABAC `policies` or pass `expiresAt` to role/permission writes
// without updating those snapshot/cap guards first.
export const authz = new Authz(components.authz, {
  permissions: PERMISSIONS,
  roles: ROLES,
  tenantId: AUTHZ_NAMESPACE_ID,
});

const AUTHZ_LIST_PAGE_SIZE = 500;

export type AuthzScope = {
  type: string;
  id: string;
};

type AuthzCtx = QueryCtx | MutationCtx;
type AuthzQueryCtx = Pick<QueryCtx, 'runQuery'>;
type AuthzWriteOptions = {
  actorId?: Id<'users'>;
};

/**
 * Fetch unexpired effective permission rows for a single target scope and the
 * `'global'` scope in one parallel round-trip. `authz.getUserPermissions` can
 * read one entity scope or all of them, but not just `'global'`.
 *
 * Scoped queries keep unrelated communities out of a mutation's OCC read set
 * and avoid hitting `getUserPermissionsFast`'s 1,000-row cap for users who
 * belong to many communities.
 */
export async function getEffectivePermissionsForScopeAndGlobal(
  ctx: AuthzQueryCtx,
  userId: string,
  scope: AuthzScope,
) {
  const scopeKey = `${scope.type}:${scope.id}`;
  const [scoped, global] = await Promise.all([
    ctx.runQuery(components.authz.indexed.getUserPermissionsFast, {
      tenantId: AUTHZ_NAMESPACE_ID,
      userId,
      scopeKey,
    }),
    ctx.runQuery(components.authz.indexed.getUserPermissionsFast, {
      tenantId: AUTHZ_NAMESPACE_ID,
      userId,
      scopeKey: 'global',
    }),
  ]);
  return [...scoped, ...global];
}

export function organizerScope(organizerId: Id<'organizers'>): AuthzScope {
  return {type: 'organizer', id: organizerId as string};
}

export function authzUserId(userId: Id<'users'>): string {
  return userId;
}

function dedupeOrganizerIds(
  relations: ReadonlyArray<{objectId?: string; subjectId?: string}>,
): Id<'organizers'>[] {
  const organizerIds = new Set<Id<'organizers'>>();

  for (const relation of relations) {
    const organizerId = relation.objectId ?? relation.subjectId;
    if (!organizerId) continue;
    organizerIds.add(organizerId as Id<'organizers'>);
  }

  return [...organizerIds];
}

async function listOrganizersById(
  ctx: AuthzCtx,
  organizerIds: ReadonlyArray<Id<'organizers'>>,
): Promise<Doc<'organizers'>[]> {
  return pruneNull(await getAll(ctx.db, 'organizers', organizerIds));
}

/**
 * Authz pages with the convex-helpers `paginator`, which does not remember
 * where a page ended. A live list that loads several pages must pass
 * `endCursor` for every page but the last, or rows repeat or go missing when
 * members change.
 */
export async function paginateOrganizerMembers(
  ctx: AuthzQueryCtx,
  organizerId: Id<'organizers'>,
  paginationOpts: PaginationOptions,
  order: 'asc' | 'desc' = 'asc',
) {
  return await authz.listUsersWithRole(ctx, 'member', {
    scope: organizerScope(organizerId),
    order,
    paginationOpts,
  });
}

async function listRoleUserIds(
  ctx: AuthzQueryCtx,
  role: 'community_admin' | 'community_scanner' | 'member',
  scope: AuthzScope,
): Promise<string[]> {
  const userIds: string[] = [];
  let cursor: string | null = null;

  while (true) {
    const page = await authz.listUsersWithRole(ctx, role, {
      scope,
      paginationOpts: {cursor, numItems: AUTHZ_LIST_PAGE_SIZE},
    });
    for (const entry of page.page) {
      userIds.push(entry.userId);
    }
    if (page.isDone) {
      return userIds;
    }
    cursor = page.continueCursor;
  }
}

export async function listOrganizerMembers(
  ctx: AuthzQueryCtx,
  organizerId: Id<'organizers'>,
): Promise<string[]> {
  return listRoleUserIds(ctx, 'member', organizerScope(organizerId));
}

/**
 * Counts an organizer's direct members in O(1) via `@convex-dev/sharded-counter`
 * instead of scanning authz role assignments. Maintained synchronously by
 * `addMember` and `removeMember`, and reconciled by
 * `migrations:backfillOrganizerMemberCounts`.
 */
export async function countOrganizerMembers(
  ctx: AuthzQueryCtx,
  organizerId: Id<'organizers'>,
): Promise<number> {
  return await getOrganizerMemberCount(ctx, organizerId);
}

/**
 * Counts an organizer's direct members by paging `effectiveRoles` in authz.
 * Intended for `migrations:backfillOrganizerMemberCounts` reconciliation, not
 * hot-path UI reads.
 */
export async function countOrganizerMembersExactFromAuthz(
  ctx: AuthzQueryCtx,
  organizerId: Id<'organizers'>,
): Promise<number> {
  let total = 0;
  let cursor: string | null = null;

  while (true) {
    const page = await paginateOrganizerMembers(ctx, organizerId, {
      cursor,
      numItems: AUTHZ_LIST_PAGE_SIZE,
    });
    total += page.page.length;
    if (page.isDone) {
      return total;
    }
    cursor = page.continueCursor;
  }
}

export async function listDirectTrustedOrganizers(
  ctx: AuthzQueryCtx,
  organizerId: Id<'organizers'>,
): Promise<Array<{objectId: string; relation: string}>> {
  const relations: Array<{objectId: string; relation: string}> = [];
  let cursor: string | null = null;

  while (true) {
    const page = await authz.listSubjectRelations(
      ctx,
      {type: 'organizer', id: organizerId as string},
      'trusts',
      {
        objectType: 'organizer',
        paginationOpts: {cursor, numItems: AUTHZ_LIST_PAGE_SIZE},
      },
    );
    for (const entry of page.page) {
      relations.push({objectId: entry.objectId, relation: entry.relation});
    }
    if (page.isDone) {
      return relations;
    }
    cursor = page.continueCursor;
  }
}

export async function hasDirectTrustedOrganizers(
  ctx: AuthzQueryCtx,
  organizerId: Id<'organizers'>,
): Promise<boolean> {
  const page = await authz.listSubjectRelations(
    ctx,
    {type: 'organizer', id: organizerId as string},
    'trusts',
    {
      objectType: 'organizer',
      paginationOpts: {cursor: null, numItems: 1},
    },
  );
  return page.page.length > 0;
}

export async function hasDirectTrustLink(
  ctx: AuthzQueryCtx,
  trustingOrgId: Id<'organizers'>,
  trustedOrgId: Id<'organizers'>,
): Promise<boolean> {
  return await authz.hasRelation(
    ctx,
    {type: 'organizer', id: trustingOrgId as string},
    'trusts',
    {type: 'organizer', id: trustedOrgId as string},
  );
}

export async function listDirectTrustingOrganizers(
  ctx: AuthzQueryCtx,
  organizerId: Id<'organizers'>,
): Promise<Array<{subjectId: string; relation: string}>> {
  const relations: Array<{subjectId: string; relation: string}> = [];
  let cursor: string | null = null;

  while (true) {
    const page = await authz.listObjectRelations(
      ctx,
      {type: 'organizer', id: organizerId as string},
      'trusts',
      {paginationOpts: {cursor, numItems: AUTHZ_LIST_PAGE_SIZE}},
    );
    for (const entry of page.page) {
      if (entry.subjectType === 'organizer') {
        relations.push({
          subjectId: entry.subjectId,
          relation: entry.relation,
        });
      }
    }
    if (page.isDone) {
      return relations;
    }
    cursor = page.continueCursor;
  }
}

export async function listOneHopSharedAccessOrganizers(
  ctx: AuthzCtx,
  organizerId: Id<'organizers'>,
): Promise<Doc<'organizers'>[]> {
  const organizerIds = dedupeOrganizerIds(
    await listDirectTrustedOrganizers(ctx, organizerId),
  );
  assertTrustLinkLimit(organizerIds.length);
  return listOrganizersById(ctx, organizerIds);
}

export async function listOneHopTrustingAccessOrganizers(
  ctx: AuthzCtx,
  organizerId: Id<'organizers'>,
): Promise<Doc<'organizers'>[]> {
  const organizerIds = dedupeOrganizerIds(
    await listDirectTrustingOrganizers(ctx, organizerId),
  );
  return listOrganizersById(ctx, organizerIds);
}

export async function paginateTrustingOrganizerIds(
  ctx: AuthzQueryCtx,
  trustedOrganizerId: Id<'organizers'>,
  paginationOpts: {
    cursor: string | null;
    numItems: number;
  },
): Promise<{
  page: Array<{trustingOrganizerId: Id<'organizers'>}>;
  isDone: boolean;
  continueCursor: string;
}> {
  const result = await authz.listObjectRelations(
    ctx,
    {type: 'organizer', id: trustedOrganizerId as string},
    'trusts',
    {paginationOpts},
  );
  return {
    page: result.page
      .filter((entry) => entry.subjectType === 'organizer')
      .map((entry) => ({
        trustingOrganizerId: entry.subjectId as Id<'organizers'>,
      })),
    isDone: result.isDone,
    continueCursor: result.continueCursor,
  };
}

export async function listPublishedTrustedAudienceOrganizers(
  ctx: AuthzCtx,
  organizerId: Id<'organizers'>,
): Promise<Doc<'organizers'>[]> {
  const organizers = await listOneHopSharedAccessOrganizers(ctx, organizerId);
  return organizers
    .filter((organizer) => isPublishedCommunity(organizer))
    .sort((left, right) => left.name.localeCompare(right.name));
}

export async function addMember(
  ctx: MutationCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
  options?: AuthzWriteOptions,
): Promise<void> {
  if (
    await authz.hasRole(
      ctx,
      authzUserId(userId),
      'member',
      organizerScope(organizerId),
    )
  ) {
    return; // idempotent
  }
  await authz.assignRole(
    ctx,
    authzUserId(userId),
    'member',
    organizerScope(organizerId),
    undefined,
    options?.actorId,
  );
  await incrementOrganizerMemberCount(ctx, organizerId);
}

/** Removes a member, along with every other role they hold in the community. */
export async function removeMember(
  ctx: MutationCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
  options?: AuthzWriteOptions,
): Promise<void> {
  if (
    !(await authz.hasRole(
      ctx,
      authzUserId(userId),
      'member',
      organizerScope(organizerId),
    ))
  ) {
    return; // idempotent
  }
  await authz.revokeAllRoles(
    ctx,
    authzUserId(userId),
    organizerScope(organizerId),
    options?.actorId,
  );
  await decrementOrganizerMemberCount(ctx, organizerId);
}

/**
 * Grant community admin role AND ensure member edge for a user in an organizer scope.
 *
 * Idempotent. Returns booleans indicating which edges were newly created so callers
 * can gate audit logs, rate limits, and side effects (directory, marketing) on real changes.
 *
 * Preserves the invariant that a community admin is always also a community member.
 */
export async function grantCommunityAdminMembership(
  ctx: MutationCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
  opts: {actorId: Id<'users'>},
): Promise<{roleAdded: boolean; memberAdded: boolean}> {
  const scope = organizerScope(organizerId);
  const [hasRole, hasMember] = await Promise.all([
    authz.hasRole(ctx, authzUserId(userId), 'community_admin', scope),
    authz.hasRole(ctx, authzUserId(userId), 'member', scope),
  ]);

  if (!hasRole) {
    await authz.assignRole(
      ctx,
      authzUserId(userId),
      'community_admin',
      scope,
      undefined,
      authzUserId(opts.actorId),
    );
  }
  if (!hasMember) {
    await addMember(ctx, userId, organizerId, {
      actorId: opts.actorId,
    });
  }

  return {roleAdded: !hasRole, memberAdded: !hasMember};
}

/**
 * Revoke the community admin role. Leaves the member edge intact — a demoted admin
 * remains a community member.
 */
export async function revokeCommunityAdminRole(
  ctx: MutationCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
  opts: {actorId: Id<'users'>},
): Promise<{roleRemoved: boolean}> {
  const scope = organizerScope(organizerId);
  const hasRole = await authz.hasRole(
    ctx,
    authzUserId(userId),
    'community_admin',
    scope,
  );
  if (!hasRole) return {roleRemoved: false};
  await authz.revokeRole(
    ctx,
    authzUserId(userId),
    'community_admin',
    scope,
    authzUserId(opts.actorId),
  );
  return {roleRemoved: true};
}

/**
 * Grant the community scanner role. Scanner is a single-edge role (no member coupling).
 */
export async function grantCommunityScannerRole(
  ctx: MutationCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
  opts: {actorId: Id<'users'>},
): Promise<{roleAdded: boolean}> {
  const scope = organizerScope(organizerId);
  const hasRole = await authz.hasRole(
    ctx,
    authzUserId(userId),
    'community_scanner',
    scope,
  );
  if (hasRole) return {roleAdded: false};
  await authz.assignRole(
    ctx,
    authzUserId(userId),
    'community_scanner',
    scope,
    undefined,
    authzUserId(opts.actorId),
  );
  return {roleAdded: true};
}

/**
 * Revoke the community scanner role. Idempotent; returns whether the role was present.
 */
export async function revokeCommunityScannerRole(
  ctx: MutationCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
  opts: {actorId: Id<'users'>},
): Promise<{roleRemoved: boolean}> {
  const scope = organizerScope(organizerId);
  const hasRole = await authz.hasRole(
    ctx,
    authzUserId(userId),
    'community_scanner',
    scope,
  );
  if (!hasRole) return {roleRemoved: false};
  await authz.revokeRole(
    ctx,
    authzUserId(userId),
    'community_scanner',
    scope,
    authzUserId(opts.actorId),
  );
  return {roleRemoved: true};
}

export async function addTrustLink(
  ctx: MutationCtx,
  trustingOrgId: Id<'organizers'>,
  trustedOrgId: Id<'organizers'>,
  options?: AuthzWriteOptions,
): Promise<void> {
  await authz.addRelation(
    ctx,
    {type: 'organizer', id: trustingOrgId as string},
    'trusts',
    {type: 'organizer', id: trustedOrgId as string},
    {createdBy: options?.actorId},
  );
}

export async function removeTrustLink(
  ctx: MutationCtx,
  trustingOrgId: Id<'organizers'>,
  trustedOrgId: Id<'organizers'>,
  options?: AuthzWriteOptions,
): Promise<void> {
  await authz.removeRelation(
    ctx,
    {type: 'organizer', id: trustingOrgId as string},
    'trusts',
    {type: 'organizer', id: trustedOrgId as string},
    options?.actorId,
  );
}

export async function listCommunityAdminIds(
  ctx: AuthzQueryCtx,
  organizerId: Id<'organizers'>,
): Promise<Id<'users'>[]> {
  const userIds = await listRoleUserIds(
    ctx,
    'community_admin',
    organizerScope(organizerId),
  );
  return userIds.map((userId) => userId as Id<'users'>);
}

export async function listCommunityScannerIds(
  ctx: AuthzQueryCtx,
  organizerId: Id<'organizers'>,
): Promise<Id<'users'>[]> {
  const userIds = await listRoleUserIds(
    ctx,
    'community_scanner',
    organizerScope(organizerId),
  );
  return userIds.map((userId) => userId as Id<'users'>);
}

export async function getCommunityMembers(
  ctx: AuthzCtx,
  organizerId: Id<'organizers'>,
): Promise<Doc<'users'>[]> {
  const memberIds = await listOrganizerMembers(ctx, organizerId);
  return pruneNull(await getAll(ctx.db, 'users', memberIds as Id<'users'>[]));
}

export async function listUserOrganizerIdsByRoles(
  ctx: AuthzCtx,
  userId: Id<'users'>,
  allowedRoles: ReadonlyArray<
    'community_admin' | 'community_scanner' | 'member'
  >,
): Promise<Id<'organizers'>[]> {
  const roles = await authz.getUserRoles(ctx, authzUserId(userId));
  const roleSet = new Set<string>(allowedRoles);
  const organizerIds = new Set<Id<'organizers'>>();

  for (const role of roles) {
    if (!roleSet.has(role.role)) {
      continue;
    }

    if (role.scope?.type === 'organizer') {
      const organizerId = ctx.db.normalizeId('organizers', role.scope.id);
      if (organizerId !== null) {
        organizerIds.add(organizerId);
      }
    }
  }

  return [...organizerIds];
}

export async function getUserCommunities(
  ctx: AuthzCtx,
  userId: Id<'users'>,
): Promise<Id<'organizers'>[]> {
  return listUserOrganizerIdsByRoles(ctx, userId, ['community_admin']);
}

/**
 * Whether a user currently holds the 'member' role in an organizer.
 *
 * Used by the magic link redemption flow to distinguish between
 * "already redeemed but still a member" and "redeemed then removed".
 */
export async function isCommunityMember(
  ctx: AuthzCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
): Promise<boolean> {
  return authz.hasRole(
    ctx,
    authzUserId(userId),
    'member',
    organizerScope(organizerId),
  );
}

/**
 * Whether a user currently holds the 'community_admin' role in an organizer.
 *
 * Used by the community admin grant/revoke flow to short-circuit idempotent
 * operations without leaking role membership through observable response
 * differences.
 */
export async function isCommunityAdmin(
  ctx: AuthzCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
): Promise<boolean> {
  return authz.hasRole(
    ctx,
    authzUserId(userId),
    'community_admin',
    organizerScope(organizerId),
  );
}

/**
 * Whether a user currently holds the 'community_scanner' role in an organizer.
 *
 * Used by the community scanner grant/revoke flow to short-circuit idempotent
 * operations without leaking role membership through observable response
 * differences.
 */
export async function isCommunityScanner(
  ctx: AuthzCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
): Promise<boolean> {
  return authz.hasRole(
    ctx,
    authzUserId(userId),
    'community_scanner',
    organizerScope(organizerId),
  );
}
