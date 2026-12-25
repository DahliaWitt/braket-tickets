import {
  InjectionToken,
  computed,
  inject,
  linkedSignal,
  type Signal,
} from '@angular/core';
import {injectAuth} from 'convex-angular';

/**
 * True only while the Convex backend has accepted the current auth token.
 *
 * `AuthService.isAuthenticated()` means a Better Auth session exists. It stays
 * true while the Convex client has no accepted token: before the first token is
 * confirmed, while a token refresh is re-confirmed after `reauthVersion` bumps,
 * and after a refresh fails and convex-angular clears Convex auth. A query that
 * calls `requireUser` and subscribes in those windows runs with no identity and
 * throws UNAUTHENTICATED on the server.
 *
 * Gate auth-only subscriptions on this signal (`skipToken` when false) so they
 * subscribe only after Convex confirms the token and unsubscribe when Convex
 * drops it. The value comes from convex-angular's `injectAuth().isAuthenticated`
 * (provider session present AND backend confirmed), wired in `app.config.ts`
 * through `provideConvexAuthFromExisting(AuthService)`.
 *
 * Specs get a default of `true` from `src/test-setup.ts`; provide this token
 * with a writable signal to exercise the unconfirmed state.
 */
export const CONVEX_AUTH_READY = new InjectionToken<Signal<boolean>>(
  'CONVEX_AUTH_READY',
  {
    providedIn: 'root',
    factory: () => injectAuth().isAuthenticated,
  },
);

/** A settled handshake without an accepted token. A pending handshake can still succeed. */
export const CONVEX_AUTH_FAILED = new InjectionToken<Signal<boolean>>(
  'CONVEX_AUTH_FAILED',
  {
    providedIn: 'root',
    factory: () => {
      const auth = injectAuth();
      return computed(() => auth.status() === 'unauthenticated');
    },
  },
);

/** Injects {@link CONVEX_AUTH_READY}. Must run in an injection context. */
export function injectConvexAuthReady(): Signal<boolean> {
  return inject(CONVEX_AUTH_READY);
}

/**
 * True once a page may open its auth-only subscriptions, and still true if
 * Convex drops the token later.
 *
 * Gate page data on this, not on {@link injectConvexAuthReady}. A failed token
 * refresh (bad venue wifi) makes the ready signal false, and skipping a loaded
 * query clears its data. An open subscription keeps its last result instead,
 * reports the server's UNAUTHENTICATED error, and recovers on its own when the
 * token is accepted again. A handshake that fails outright also counts, so the
 * query runs and the page shows its load error instead of loading forever.
 */
export function injectConvexAuthSettled(): Signal<boolean> {
  const ready = inject(CONVEX_AUTH_READY);
  const failed = inject(CONVEX_AUTH_FAILED);
  const wasReady = linkedSignal<boolean, boolean>({
    source: ready,
    computation: (isReady, previous) => isReady || (previous?.value ?? false),
  });
  return computed(() => wasReady() || failed());
}
