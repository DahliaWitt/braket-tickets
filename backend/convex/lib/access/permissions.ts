import {
  matchesPermissionPattern,
  type PermissionArg,
} from '@djpanda/convex-authz';
import type {MutationCtx, QueryCtx} from '../../_generated/server';
import {
  authz,
  type AuthzScope,
  type EffectivePermissionRow,
  PERMISSIONS,
} from '../authz';

export type AccessCtx = QueryCtx | MutationCtx;

/**
 * Matches `@djpanda/convex-authz`'s `getUserPermissionsFast` `.take(1000)` cap
 * per `(tenantId, userId, scopeKey)` slice. Because we query only the target
 * organizer scope and `'global'` (under a 10-permission schema), hitting this
 * cap is unreachable in normal operation; if either slice reaches 1,000 rows,
 * callers fall back to targeted `can*` checks.
 *
 * Caveat: `getUserPermissionsFast` applies `.take(1000)` before filtering
 * expired rows, so if expiring permission grants were ever introduced in huge
 * volume within a single scope, the cap check would need a dedicated check.
 */
export const AUTHZ_USER_PERMISSIONS_CAP = 1000;

/**
 * Evaluate whether `permission` is allowed for `scopeKey` given the effective
 * permission rows for `scopeKey` and `'global'`.
 *
 * Mirrors `@djpanda/convex-authz`'s `checkPermissionUnified` precedence:
 * 1. Explicit `deny` in `scopeKey` or `'global'` (exact or wildcard) wins.
 * 2. Otherwise, any `allow` in `scopeKey` (exact or wildcard) grants access.
 */
export function hasEffectivePermission(
  rows: ReadonlyArray<EffectivePermissionRow>,
  permission: PermissionArg<typeof PERMISSIONS>,
  scopeKey: string,
): boolean {
  let allowed = false;
  for (const row of rows) {
    const inTargetScope = row.scopeKey === scopeKey;
    const isGlobalDeny =
      scopeKey !== 'global' &&
      row.scopeKey === 'global' &&
      row.effect === 'deny';

    if (!inTargetScope && !isGlobalDeny) continue;

    if (row.effect === 'deny') {
      if (matchesPermissionPattern(permission, row.permission)) {
        return false;
      }
      continue;
    }

    if (
      inTargetScope &&
      row.effect === 'allow' &&
      !allowed &&
      matchesPermissionPattern(permission, row.permission)
    ) {
      allowed = true;
    }
  }
  return allowed;
}

/**
 * Per-request memo for the `platform:admin` probe.
 *
 * `canWithFallback` runs inside query/mutation handlers that resolve access
 * for many entities in a single call. Each of those entity-level checks would
 * otherwise re-issue the same "is this user a root_admin?" component query.
 * The WeakMap keys on the live ctx so the cache is scoped to one Convex
 * function invocation.
 */
const platformAdminCache = new WeakMap<
  AccessCtx,
  Map<string, Promise<boolean>>
>();

export function isPlatformAdminCached(
  ctx: AccessCtx,
  userId: string,
): Promise<boolean> {
  let perCtx = platformAdminCache.get(ctx);
  if (perCtx === undefined) {
    perCtx = new Map();
    platformAdminCache.set(ctx, perCtx);
  }
  let cached = perCtx.get(userId);
  if (cached === undefined) {
    cached = authz.can(ctx, userId, 'platform:admin');
    perCtx.set(userId, cached);
  }
  return cached;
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
  if (await authz.can(ctx, userId, permission, scope)) return true;
  return isPlatformAdminCached(ctx, userId);
}
