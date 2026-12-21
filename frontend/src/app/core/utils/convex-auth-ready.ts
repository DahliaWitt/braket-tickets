import {InjectionToken, computed, inject, type Signal} from '@angular/core';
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
