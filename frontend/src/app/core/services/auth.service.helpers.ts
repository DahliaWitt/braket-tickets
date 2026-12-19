import type {injectConvex} from 'convex-angular';

export type SessionChannelMessage = {type: 'LOGIN'} | {type: 'LOGOUT'};

/**
 * Hard upper bound for the auth-settled wait. If auth never reaches a decidable
 * state (Convex WebSocket died mid-handshake, browser offline during cold load,
 * profile query hung with a live session) the route guards would otherwise wait
 * forever. Shared by `waitForAuthSettled$` (guards) and the optimistic
 * reconciliation (AuthService) so both bail on the same budget. 15s is
 * comfortably above the normal cold-connect budget for Convex + Better Auth +
 * user profile sync.
 */
export const AUTH_SETTLE_TIMEOUT_MS = 15_000;

/**
 * Upper bound on how many times the missing-user repair loop will tolerate the
 * current-user profile query being in an errored state before it gives up.
 *
 * The repair loop polls `getMissingUserRepairDecision` while the profile query
 * settles. A transient query error (Convex re-evaluating a subscription) should
 * be retried, but a *persistent* error leaves `data()` undefined forever — with
 * no terminal state the loop would poll for the entire session lifetime and the
 * repair mutation would never run. Counting errored decisions and bailing after
 * this bound gives Convex several chances to recover while guaranteeing the loop
 * terminates. Kept comfortably under `AUTH_SETTLE_TIMEOUT_MS` worth of backoff
 * so the loop stops well before the auth-settle give-up latch fires.
 */
export const MISSING_USER_REPAIR_MAX_QUERY_ERRORS = 6;

/**
 * Delays before each attempt to restore Convex auth after a token fetch
 * returned no token for a live Better Auth session. Convex clears its auth when
 * that happens and convex-angular does not retry on its own, so without these
 * attempts the tab stays unauthenticated until reload. The list is bounded:
 * after the last attempt, recovery waits for the tab to become visible or come
 * back online.
 */
export const CONVEX_AUTH_RECOVERY_DELAYS_MS = [2_000, 10_000, 30_000] as const;

/**
 * Minimum gap between recovery attempts started by `visibilitychange` or
 * `online`. Matches Better Auth's own focus refetch limit
 * (`FOCUS_REFETCH_RATE_LIMIT_SECONDS` in better-auth/client session-refresh),
 * so switching tabs quickly does not stack session checks.
 */
export const CONVEX_AUTH_RESUME_MIN_INTERVAL_MS = 5_000;

/**
 * Minimal shape auth guards and reconciliation need from the authenticated
 * user. Kept loose so individual callers can read other fields without a new
 * cast. Lives here (not auth.guards.ts) so AuthService can share the predicate
 * without a service→guards→service import cycle.
 */
export type SettledUser =
  {socialSignupCompletionRequired?: boolean; _id?: string} | null | undefined;

export function requiresSocialSignupCompletion(user: SettledUser): boolean {
  return user?.socialSignupCompletionRequired === true;
}

export type ConvexClientWithErrorHandling = ReturnType<typeof injectConvex> & {
  __braketAuthWrapped?: boolean;
};

function isSessionMessageType(
  value: unknown,
): value is SessionChannelMessage['type'] {
  return value === 'LOGIN' || value === 'LOGOUT';
}

export function isValidSessionMessage(
  data: unknown,
): data is SessionChannelMessage {
  if (typeof data !== 'object' || data === null) return false;
  if (!Object.hasOwn(data, 'type')) return false;
  return isSessionMessageType(Reflect.get(data, 'type'));
}
