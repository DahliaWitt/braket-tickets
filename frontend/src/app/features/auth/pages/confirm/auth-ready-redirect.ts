import {effect, inject, signal, untracked} from '@angular/core';
import {AuthService} from '@/core/services/auth.service';

export interface AuthReadyRedirectOptions {
  /** Signal/predicate returning true once the confirm action has succeeded. */
  when: () => boolean;
  /** Runs the one-shot navigation once auth is settled with a user. */
  navigate: () => Promise<boolean | void> | void;
  /**
   * Optional callback invoked when `when()` is true and auth has initialized
   * without an authenticated session.
   */
  onUnauthenticated?: () => void;
}

export interface AuthReadyRedirectHandle {
  /** Navigates immediately if auth is already initialized, authenticated, and user is loaded. */
  tryRedirectIfReady: () => Promise<void>;
  /** Navigates once unconditionally (for manual "Continue" buttons). */
  redirectNow: () => Promise<void>;
}

/**
 * Coordinates the one-shot post-confirmation redirect shared by `/confirm/*`
 * pages: waits for `when()` + `auth.authInitialized()` + `auth.isAuthenticated()`
 * + `auth.user()` and ensures navigation fires at most once.
 */
export function injectAuthReadyRedirect(
  options: AuthReadyRedirectOptions,
): AuthReadyRedirectHandle {
  const auth = inject(AuthService);
  const redirectHandled = signal(false);

  const redirectNow = async (): Promise<void> => {
    if (untracked(() => redirectHandled())) {
      return;
    }
    redirectHandled.set(true);
    await options.navigate();
  };

  const tryRedirectIfReady = async (): Promise<void> => {
    if (
      untracked(() => redirectHandled()) ||
      !auth.authInitialized() ||
      !auth.isAuthenticated() ||
      !auth.user()
    ) {
      return;
    }
    await redirectNow();
  };

  effect(() => {
    const ready = options.when();
    const initialized = auth.authInitialized();
    const authenticated = auth.isAuthenticated();
    const user = auth.user();
    const alreadyHandled = untracked(() => redirectHandled());

    if (alreadyHandled || !ready || !initialized) {
      return;
    }

    if (!authenticated) {
      options.onUnauthenticated?.();
      return;
    }

    if (!user) {
      return;
    }

    void redirectNow();
  });

  return {tryRedirectIfReady, redirectNow};
}
