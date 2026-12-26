import {
  matchesPermissionPattern,
  type PermissionArg,
} from '@djpanda/convex-authz';
import type {Id} from '../../_generated/dataModel';
import type {MutationCtx, QueryCtx} from '../../_generated/server';
import {authz, type AuthzScope, PERMISSIONS} from '../authz';
import {logger} from '../logger';

export type AccessCtx = QueryCtx | MutationCtx;

/** Matches `@djpanda/convex-authz`'s `getUserPermissionsFast` `.take(1000)` cap. */
export const USER_PERMISSIONS_SNAPSHOT_CAP = 1000;

const ORGANIZER_SCOPE_PREFIX = 'organizer:';

type ScopePermissions = {allows: string[]; denies: string[]};

export interface UserPermissionSnapshot {
  readonly isPlatformAdmin: boolean;
  canInScope(
    permission: PermissionArg<typeof PERMISSIONS>,
    scope?: AuthzScope,
  ): boolean;
  listAllowedOrganizerIds(
    permission: PermissionArg<typeof PERMISSIONS>,
  ): ReadonlySet<Id<'organizers'>>;
}

/** True only for read-only `QueryCtx`; mutations must bypass all caches. */
function isReadOnlyQueryCtx(ctx: AccessCtx): ctx is QueryCtx {
  return (
    typeof ctx.db === 'object' &&
    ctx.db !== null &&
    !('insert' in ctx.db) &&
    !('runMutation' in ctx)
  );
}

/**
 * Memoize an async lookup per read-only `QueryCtx` and key. Coalesces
 * in-flight Promises, evicts rejections, and bypasses caching on `MutationCtx`.
 */
export function memoizeOnQueryCtx<T>(
  cache: WeakMap<QueryCtx, Map<string, Promise<T>>>,
  ctx: AccessCtx,
  key: string,
  compute: () => Promise<T>,
): Promise<T> {
  if (!isReadOnlyQueryCtx(ctx)) {
    return compute();
  }

  let perCtx = cache.get(ctx);
  if (perCtx === undefined) {
    perCtx = new Map();
    cache.set(ctx, perCtx);
  }
  const ctxCache = perCtx;

  const cached = ctxCache.get(key);
  if (cached !== undefined) {
    return cached;
  }

  const promise = compute().catch((error: unknown) => {
    if (ctxCache.get(key) === promise) {
      ctxCache.delete(key);
    }
    throw error;
  });
  ctxCache.set(key, promise);
  return promise;
}

function matchesAnyPattern(
  permission: string,
  patterns: ReadonlyArray<string>,
): boolean {
  return patterns.some((pattern) =>
    matchesPermissionPattern(permission, pattern),
  );
}

/**
 * Build an in-memory evaluator from `authz.getUserPermissions` rows. The rows
 * must include every scope the caller will ask about, plus `'global'`.
 * Returns `null` when they may have been cut off at the row cap.
 *
 * Coupled to `authz` in `backend/convex/lib/authz.ts`: `getUserPermissionsFast`
 * omits ABAC `policyResult`/`policyName` and filters `expiresAt` after
 * `.take(1000)`, so this assumes no configured policies or expiring grants.
 */
export function buildUserPermissionSnapshot(
  rows: ReadonlyArray<{permission: string; effect: string; scopeKey: string}>,
): UserPermissionSnapshot | null {
  if (rows.length >= USER_PERMISSIONS_SNAPSHOT_CAP) {
    return null;
  }

  const byScope = new Map<string, ScopePermissions>();
  for (const row of rows) {
    let entry = byScope.get(row.scopeKey);
    if (entry === undefined) {
      entry = {allows: [], denies: []};
      byScope.set(row.scopeKey, entry);
    }
    if (row.effect === 'deny') {
      entry.denies.push(row.permission);
    } else if (row.effect === 'allow') {
      entry.allows.push(row.permission);
    }
  }

  const globalDenies = byScope.get('global')?.denies ?? [];

  const canInScope = (
    permission: PermissionArg<typeof PERMISSIONS>,
    scope?: AuthzScope,
  ): boolean => {
    if (matchesAnyPattern(permission, globalDenies)) return false;
    const scopeKey = scope ? `${scope.type}:${scope.id}` : 'global';
    const entry = byScope.get(scopeKey);
    if (entry === undefined) return false;
    if (scopeKey !== 'global' && matchesAnyPattern(permission, entry.denies)) {
      return false;
    }
    return matchesAnyPattern(permission, entry.allows);
  };

  const scopedOrganizerIds: Id<'organizers'>[] = [];
  for (const scopeKey of byScope.keys()) {
    if (!scopeKey.startsWith(ORGANIZER_SCOPE_PREFIX)) continue;
    const orgId = scopeKey.slice(
      ORGANIZER_SCOPE_PREFIX.length,
    ) as Id<'organizers'>;
    if (orgId.length > 0) {
      scopedOrganizerIds.push(orgId);
    }
  }

  const allowedOrgIdsByPermission = new Map<
    string,
    ReadonlySet<Id<'organizers'>>
  >();
  const listAllowedOrganizerIds = (
    permission: PermissionArg<typeof PERMISSIONS>,
  ): ReadonlySet<Id<'organizers'>> => {
    let cached = allowedOrgIdsByPermission.get(permission);
    if (cached === undefined) {
      const allowed = new Set<Id<'organizers'>>();
      for (const orgId of scopedOrganizerIds) {
        if (canInScope(permission, {type: 'organizer', id: orgId})) {
          allowed.add(orgId);
        }
      }
      cached = allowed;
      allowedOrgIdsByPermission.set(permission, cached);
    }
    return cached;
  };

  return {
    isPlatformAdmin: canInScope('platform:admin'),
    canInScope,
    listAllowedOrganizerIds,
  };
}

const userPermissionSnapshotCache = new WeakMap<
  QueryCtx,
  Map<string, Promise<UserPermissionSnapshot | null>>
>();

/**
 * Load all effective permissions for `userId` in one component query, memoized
 * on read-only `QueryCtx`. Returns `null` on `MutationCtx` or cap truncation.
 */
export function getUserPermissionSnapshot(
  ctx: AccessCtx,
  userId: string,
): Promise<UserPermissionSnapshot | null> {
  if (!isReadOnlyQueryCtx(ctx)) {
    return Promise.resolve(null);
  }
  return memoizeOnQueryCtx(
    userPermissionSnapshotCache,
    ctx,
    userId,
    async () => {
      const rows = await authz.getUserPermissions(ctx, userId);
      const snapshot = buildUserPermissionSnapshot(rows);
      if (snapshot === null) {
        logger.warn(
          'authz',
          `User ${userId} has \u2265${USER_PERMISSIONS_SNAPSHOT_CAP} permissions; falling back to one authz check per scope.`,
        );
      }
      return snapshot;
    },
  );
}

const platformAdminFallbackCache = new WeakMap<
  QueryCtx,
  Map<string, Promise<boolean>>
>();

export async function isPlatformAdminCached(
  ctx: AccessCtx,
  userId: string,
): Promise<boolean> {
  const snapshot = await getUserPermissionSnapshot(ctx, userId);
  if (snapshot !== null) {
    return snapshot.isPlatformAdmin;
  }
  return memoizeOnQueryCtx(platformAdminFallbackCache, ctx, userId, () =>
    authz.can(ctx, userId, 'platform:admin'),
  );
}

/**
 * Check a scoped permission with automatic fallback to the global
 * `platform:admin` grant.
 */
export async function canWithFallback(
  ctx: AccessCtx,
  userId: string,
  permission: PermissionArg<typeof PERMISSIONS>,
  scope: AuthzScope,
): Promise<boolean> {
  const snapshot = await getUserPermissionSnapshot(ctx, userId);
  if (snapshot !== null) {
    return snapshot.isPlatformAdmin || snapshot.canInScope(permission, scope);
  }
  if (await authz.can(ctx, userId, permission, scope)) return true;
  return isPlatformAdminCached(ctx, userId);
}
