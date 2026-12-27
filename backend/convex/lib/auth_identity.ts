/**
 * Identity resolution helpers for Convex, backed by Better Auth.
 *
 * This is the canonical helper-only module for resolving the calling user from
 * a Better Auth session and for looking up app `users` documents by Better Auth
 * id or by normalized email (with collision detection). Feature code should
 * import `requireUser` / `getAuthUser` / `getAuthUserId` / `getAuthUserInAction`
 * here rather than touching `better_auth.ts` or `auth_helpers.ts` directly.
 *
 * Kept free of `better_auth.ts` and registered Convex functions so importing auth
 * helpers does not pull in `better-auth`, email templates, or Resend/`svix`.
 */

import type {ActionCtx, MutationCtx, QueryCtx} from '../_generated/server';
import type {Doc, Id} from '../_generated/dataModel';
import {adapterFindOne} from './better_auth_adapter';
import {collectMatchingInQuery} from './query_scan';
import {throwAppError, throwUnauthenticated} from './errors';
import {normalizeEmail} from './validation';

type UserLookupResult = {
  user: Doc<'users'> | null;
  collision: boolean;
};

// ---------------------------------------------------------------------------
// User lookup helpers with collision detection
// ---------------------------------------------------------------------------

export async function lookupUserByBetterAuthUserId(
  ctx: QueryCtx | MutationCtx | Pick<MutationCtx, 'db'>,
  betterAuthUserId: string,
): Promise<UserLookupResult> {
  const matches = await collectMatchingInQuery(
    ctx.db
      .query('users')
      .withIndex('by_betterAuthUserId', (q) =>
        q.eq('betterAuthUserId', betterAuthUserId),
      ),
    () => true,
    2,
  );

  // Strong invariant: non-null `user` implies exactly one match. Callers that
  // destructure `user` without checking `collision` still get safe behavior
  // (they see `null` and fall through to the no-match branch) instead of
  // silently acting on an arbitrary collision winner.
  return {
    user: matches.length === 1 ? matches[0]! : null,
    collision: matches.length > 1,
  };
}

export async function lookupUserByNormalizedEmail(
  ctx: QueryCtx | MutationCtx | Pick<MutationCtx, 'db'>,
  normalizedEmail: string,
): Promise<UserLookupResult> {
  const matches = await collectMatchingInQuery(
    ctx.db
      .query('users')
      .withIndex('email', (q) => q.eq('email', normalizedEmail)),
    (user) =>
      user.email !== undefined &&
      normalizeEmail(user.email) === normalizedEmail,
    2,
  );

  // See lookupUserByBetterAuthUserId for invariant rationale.
  return {
    user: matches.length === 1 ? matches[0]! : null,
    collision: matches.length > 1,
  };
}

export async function lookupUserByBetterAuthUserIdOrThrow(
  ctx: QueryCtx | MutationCtx | Pick<MutationCtx, 'db'>,
  betterAuthUserId: string,
): Promise<Doc<'users'> | null> {
  const {user, collision} = await lookupUserByBetterAuthUserId(
    ctx,
    betterAuthUserId,
  );
  if (collision) {
    // Message omits the Better Auth user id — it leaks to client-visible
    // ConvexError payloads and server logs. Forensic detail belongs in
    // structured `data`, which stays server-side unless the caller explicitly
    // surfaces it.
    throwAppError(
      'AUTH_IDENTITY_COLLISION',
      'Data integrity error: multiple app users share a Better Auth identity',
      {reason: 'betterAuthUserId'},
    );
  }
  return user;
}

export async function lookupUserByNormalizedEmailOrThrow(
  ctx: QueryCtx | MutationCtx | Pick<MutationCtx, 'db'>,
  normalizedEmail: string,
): Promise<Doc<'users'> | null> {
  const {user, collision} = await lookupUserByNormalizedEmail(
    ctx,
    normalizedEmail,
  );
  if (collision) {
    // Email intentionally omitted from the message — it is PII and propagates
    // to client error payloads + logs. See lib/logger.ts for the project's
    // scrubbing policy.
    throwAppError(
      'AUTH_IDENTITY_COLLISION',
      'Data integrity error: multiple app users share an email',
      {reason: 'email'},
    );
  }
  return user;
}

/**
 * Returns any *other* app user that owns the given normalized email. Use when
 * blocking a mutation that would otherwise create a second owner for the same
 * email (email change, auth sync, etc.). Callers throw their own domain-
 * specific message on non-null.
 */
export async function findConflictingEmailOwner(
  ctx: QueryCtx | MutationCtx | Pick<MutationCtx, 'db'>,
  normalizedEmail: string,
  excludeUserId: Id<'users'>,
): Promise<Doc<'users'> | null> {
  const matches = await collectMatchingInQuery(
    ctx.db
      .query('users')
      .withIndex('email', (q) => q.eq('email', normalizedEmail)),
    (user) =>
      user._id !== excludeUserId &&
      user.email !== undefined &&
      normalizeEmail(user.email) === normalizedEmail,
    1,
  );
  return matches[0] ?? null;
}

type ConvexCtx = QueryCtx | MutationCtx;
type AuthReadCtx = QueryCtx | MutationCtx | ActionCtx;

/**
 * Validates the caller's Better Auth JWT identity against the Better Auth
 * component's `session` table in a single component query with static `_id`
 * args (avoiding a cache-busting `Date.now()` argument and skipping the
 * redundant Better Auth `user` lookup).
 *
 * Security invariant: because this check does not load the Better Auth `user`
 * doc, any code or operator path that deletes a Better Auth `user` row must
 * delete all of that user's `session` rows first so active sessions are
 * immediately revoked.
 *
 * Returns the validated Better Auth user id (`identity.subject`) or `null` if
 * unauthenticated, missing `sessionId`, missing/expired session, or mismatched
 * `session.userId`.
 */
async function resolveValidatedBetterAuthUserId(
  ctx: AuthReadCtx,
): Promise<string | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return null;

  const betterAuthUserId = identity.subject;
  const sessionId = identity['sessionId'];
  if (
    typeof betterAuthUserId !== 'string' ||
    betterAuthUserId.length === 0 ||
    typeof sessionId !== 'string' ||
    sessionId.length === 0
  ) {
    return null;
  }

  const session = await adapterFindOne(ctx, {
    model: 'session',
    where: [{field: '_id', value: sessionId}],
  });
  if (!session) return null;

  if (session['userId'] !== betterAuthUserId) return null;

  const expiresAt = session['expiresAt'];
  if (
    typeof expiresAt !== 'number' ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= Date.now()
  ) {
    return null;
  }

  return betterAuthUserId;
}

/**
 * Get the currently authenticated app user from the Better Auth session.
 *
 * Use this when unauthenticated access is allowed but the caller needs the
 * user document. Use `requireUser(ctx)` when authentication is mandatory, and
 * `getAuthUserId(ctx)` when only the id is needed.
 */
export async function getAuthUser(
  ctx: ConvexCtx,
): Promise<Doc<'users'> | null> {
  // In test environment, many call sites use convex-test's `withIdentity`
  // and set `identity.subject` to the app user id. Prefer that fast-path
  // when it's available, and fall back to Better Auth session resolution so
  // unit tests can exercise real session validation too.
  if (typeof process !== 'undefined' && process.env?.VITEST) {
    const identity = await ctx.auth.getUserIdentity();
    if (identity?.subject) {
      const normalizedUserId = ctx.db.normalizeId('users', identity.subject);
      if (normalizedUserId) {
        const user = await ctx.db.get('users', normalizedUserId);
        if (user) return user;
      }
    }
  }

  const betterAuthUserId = await resolveValidatedBetterAuthUserId(ctx);
  if (!betterAuthUserId) return null;

  return await lookupUserByBetterAuthUserIdOrThrow(ctx, betterAuthUserId);
}

/**
 * Get the currently authenticated user ID from Better Auth session.
 *
 * Maps from Better Auth's validated session subject to our application's
 * `users` table.
 *
 * Note: For use in queries and mutations only. In actions, call
 * `getAuthUserInAction` (returns `{_id}` for the Better Auth user) and/or
 * `getAuthUserIdInternal` via `ctx.runQuery` (returns the app user id).
 *
 * Throws a `ConvexError` with code `AUTH_IDENTITY_COLLISION` if two app users
 * are linked to the same Better Auth identity.
 *
 * @param ctx - Convex query or mutation context
 * @returns User ID if authenticated, null otherwise
 */
export async function getAuthUserId(
  ctx: ConvexCtx,
): Promise<Id<'users'> | null> {
  const user = await getAuthUser(ctx);
  return user?._id ?? null;
}

/**
 * Get the validated Better Auth user id from the current session in an action
 * context.
 *
 * Returns `{_id}` directly since actions don't have db access and callers only
 * need the Better Auth user id to query component adapter tables.
 *
 * @param ctx - Convex action context
 * @returns Better Auth user id object if authenticated, null otherwise
 */
export async function getAuthUserInAction(
  ctx: ActionCtx,
): Promise<{_id: string} | null> {
  const betterAuthUserId = await resolveValidatedBetterAuthUserId(ctx);
  if (!betterAuthUserId) return null;
  return {_id: betterAuthUserId};
}

export async function requireUser(ctx: ConvexCtx): Promise<Doc<'users'>> {
  const user = await getAuthUser(ctx);
  if (!user) throwUnauthenticated();
  return user;
}
