import {Component, DestroyRef, inject} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {provideRouter, Router, withRouterConfig} from '@angular/router';
import {RouterTestingHarness} from '@angular/router/testing';
import {LoginComponent} from '@/features/auth/pages/login/login.component';
import {authGuard} from '@/core/guards/auth.guards';
import {unsavedChangesGuard} from '@/features/admin/guards/unsaved-changes.guard';
import {createDeferred} from '@/testing/deferred';
import {AUTH_SETTLE_TIMEOUT_MS} from './auth.service.helpers';
import {injectAuth, provideConvexAuthFromExisting} from 'convex-angular';
import {MockConvexClient, provideConvexTesting} from 'convex-angular/testing';
import {getFunctionName, type FunctionReference} from 'convex/server';
import {ConvexError} from 'convex/values';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import {api} from '@convex/_generated/api';
import {AuthService} from '@/core/services/auth.service';
import {
  CONVEX_AUTH_CONFIRMED,
  CONVEX_AUTH_READY,
  createConvexAuthConfirmed,
} from '@/core/utils/convex-auth-ready';
import {logger} from '@/utils/logger';
import {BraAlertDialogService} from '@ui/components/composites/alert-dialog/alert-dialog.service';
import {BraToastService} from '@ui/components/composites/toast/toast.service';
import {AUTH_CLIENT, type AuthClient} from './auth-client.token';

/**
 * Drives the real convex-angular auth state with AuthService as its provider.
 * convex-angular's MockConvexClient records each `setAuth` registration; the
 * tests stand in for the Convex client by calling the registered `fetchToken`
 * and reporting server confirmation through `setAuthenticated`.
 */
describe('AuthService Convex auth recovery', () => {
  const session = {
    session: {id: 'session-1'},
    user: {id: 'user-1', email: 'member@example.com'},
  };
  const currentUserQueryName = getFunctionName(api.users.profile['current']);

  let client: MockConvexClient;
  let authClient: {
    $fetch: ReturnType<typeof vi.fn>;
    verifyEmail: ReturnType<typeof vi.fn>;
    getSession: ReturnType<typeof vi.fn>;
    convex: {token: ReturnType<typeof vi.fn>};
  };
  @Component({template: ''})
  class ProtectedPage {
    readonly destroyRef = inject(DestroyRef);
    isDirty() {
      return true;
    }
  }

  @Component({template: ''})
  class CompletionPage {}

  let lazyPage: ReturnType<typeof createDeferred<typeof ProtectedPage>>;

  @Component({template: ''})
  class InvitePage {
    readonly destroyRef = inject(DestroyRef);
  }
  let toastSpy: {error: ReturnType<typeof vi.fn>};
  let mutation: Mock<
    (fn: FunctionReference<'mutation'>, args: unknown) => Promise<unknown>
  >;
  let convexAccepted: boolean;

  beforeEach(() => {
    vi.useFakeTimers();
    lazyPage = createDeferred<typeof ProtectedPage>();
    for (const level of ['info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(logger, level).mockImplementation(() => undefined);
    }

    authClient = {
      $fetch: vi.fn().mockResolvedValue({error: null}),
      verifyEmail: vi.fn().mockResolvedValue({error: null}),
      getSession: vi.fn().mockResolvedValue({data: session, error: null}),
      convex: {token: vi.fn()},
    };
    toastSpy = {error: vi.fn()};

    client = new MockConvexClient();
    // `syncCurrentUser` resolves the caller from the Convex identity, so it
    // fails exactly like production until Convex has accepted a token.
    convexAccepted = false;
    mutation = vi.fn((_fn: FunctionReference<'mutation'>, _args: unknown) =>
      convexAccepted
        ? Promise.resolve({status: 'synced'})
        : Promise.reject(
            new ConvexError({
              code: 'UNAUTHENTICATED',
              message: 'Unauthenticated',
            }),
          ),
    );
    client.mutation = mutation;

    TestBed.configureTestingModule({
      providers: [
        provideConvexTesting(client),
        provideConvexAuthFromExisting(AuthService),
        // test-setup.ts defaults these tokens to `true`; use the real sources.
        {
          provide: CONVEX_AUTH_READY,
          useFactory: () => injectAuth().isAuthenticated,
        },
        {
          provide: CONVEX_AUTH_CONFIRMED,
          useFactory: createConvexAuthConfirmed,
        },
        provideRouter(
          [
            {
              path: 'account',
              component: ProtectedPage,
              canActivate: [authGuard],
              data: {requiresAuth: true},
            },
            {
              path: 'tickets',
              component: ProtectedPage,
              canActivate: [authGuard],
              data: {requiresAuth: true},
            },
            {
              path: 'admin',
              canActivate: [authGuard],
              data: {requiresAuth: true},
              children: [
                {
                  path: 'edit',
                  component: ProtectedPage,
                  canDeactivate: [unsavedChangesGuard],
                },
              ],
            },
            {
              path: 'protected-lazy',
              canActivate: [authGuard],
              data: {requiresAuth: true},
              loadComponent: () => lazyPage.promise,
            },
            {path: 'login', component: LoginComponent},
            {path: 'confirm/social-signup-complete', component: CompletionPage},
            {path: 'invite/:token', component: InvitePage},
          ],
          withRouterConfig({onSameUrlNavigation: 'reload'}),
        ),
        {provide: BraToastService, useValue: toastSpy},
        {provide: AUTH_CLIENT, useValue: authClient as unknown as AuthClient},
      ],
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function settle(ms = 0): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
  }

  /** Starts the app with a valid session whose first Convex token fetch fails. */
  async function startWithFailedTokenFetch(): Promise<AuthService> {
    authClient.convex.token
      .mockRejectedValueOnce(new Error('token endpoint unreachable'))
      .mockResolvedValue({data: {token: 'fresh-token'}, error: null});
    const service = TestBed.inject(AuthService);
    await settle();

    const firstRegistration = client.requireLastAuthRegistration();
    await expect(
      firstRegistration.fetchToken({forceRefreshToken: false}),
    ).resolves.toBeNull();
    await settle();
    return service;
  }

  function currentUserSubscription() {
    return client.querySubscriptions.findLast(
      (s) =>
        // MockConvexClient types `query` as unknown; it is the reference
        // AuthService passed to `onUpdate`.
        getFunctionName(s.query as FunctionReference<'query'>) ===
          currentUserQueryName && !s.unsubscribed,
    );
  }

  function emitCurrentUser(value: unknown): void {
    const subscription = currentUserSubscription();
    if (!subscription) {
      throw new Error('users.profile.current is not subscribed');
    }
    subscription.emit(value);
  }

  it('does not call syncCurrentUser while Convex has no accepted token', async () => {
    const service = await startWithFailedTokenFetch();
    expect(service.isAuthenticated()).toBe(true);

    // Without an accepted token the profile query must not run anonymously.
    expect(currentUserSubscription()).toBeUndefined();
    await settle(10_000);

    expect(mutation.mock.calls).toHaveLength(0);

    // Recovery re-registered auth; Convex accepts the fresh token. A null
    // profile now really means the app user is missing, so repair runs once.
    const registration = client.requireLastAuthRegistration();
    await expect(
      registration.fetchToken({forceRefreshToken: false}),
    ).resolves.toBe('fresh-token');
    convexAccepted = true;
    registration.setAuthenticated(true);
    await settle();
    emitCurrentUser(null);
    await settle(2_000);

    expect(mutation.mock.calls).toHaveLength(1);
    expect(getFunctionName(mutation.mock.calls[0][0])).toBe(
      getFunctionName(api.auth.public.syncCurrentUser),
    );
  });

  it('keeps the profile query open across an account switch and closes it on sign-out', async () => {
    const service = TestBed.inject(AuthService);
    await settle();
    client.requireLastAuthRegistration().setAuthenticated(true);
    await settle();
    emitCurrentUser({_id: 'user-1'});
    await settle();
    expect(service.user()?._id).toBe('user-1');

    authClient.getSession.mockResolvedValue({
      data: {
        session: {id: 'session-2'},
        user: {id: 'user-2', email: 'b@example.com'},
      },
      error: null,
    });
    await service.refreshSessionFromServer({syncUser: false});
    await settle();
    authClient.convex.token.mockResolvedValue({data: null, error: null});
    await client
      .requireLastAuthRegistration()
      .fetchToken({forceRefreshToken: false});
    await settle();

    // Convex has no identity now, so it re-runs the open query and sends null.
    emitCurrentUser(null);
    await settle();
    expect(service.sessionUserId()).toBe('user-2');
    expect(service.user()).toBeNull();

    authClient.getSession.mockResolvedValue({data: null, error: null});
    await service.refreshSessionFromServer({syncUser: false});
    await settle();
    expect(currentUserSubscription()).toBeUndefined();

    // Signing back in waits for a newly accepted token.
    authClient.getSession.mockResolvedValue({data: session, error: null});
    await service.refreshSessionFromServer({syncUser: false});
    await settle();
    expect(currentUserSubscription()).toBeUndefined();
    client.requireLastAuthRegistration().setAuthenticated(true);
    await settle();
    expect(currentUserSubscription()).toBeDefined();
  });

  it('re-registers Convex auth after a failed token fetch while the session is valid', async () => {
    await startWithFailedTokenFetch();
    const auth = TestBed.runInInjectionContext(() => injectAuth());
    expect(auth.status()).toBe('unauthenticated');
    expect(client.authRegistrations).toHaveLength(1);

    await settle(2_000);

    expect(authClient.getSession).toHaveBeenCalledTimes(2);
    expect(client.authRegistrations).toHaveLength(2);
    const registration = client.requireLastAuthRegistration();
    await expect(
      registration.fetchToken({forceRefreshToken: false}),
    ).resolves.toBe('fresh-token');
    registration.setAuthenticated(true);
    await settle();
    expect(auth.status()).toBe('authenticated');
  });

  it.each(['/account', '/tickets', '/admin/edit'])(
    'unmounts %s when the session expires',
    async (url) => {
      const service = TestBed.inject(AuthService);
      await settle();
      const registration = client.requireLastAuthRegistration();
      registration.setAuthenticated(true);
      await settle();
      emitCurrentUser({_id: 'user-1'});
      await settle();
      const harness = await RouterTestingHarness.create();
      const navigation = harness.navigateByUrl(url, ProtectedPage);
      await settle(5);
      const page = await navigation;
      expect(page.destroyRef.destroyed).toBe(false);

      authClient.convex.token.mockResolvedValue({data: null, error: null});
      authClient.getSession.mockResolvedValue({data: null, error: null});
      await registration.fetchToken({forceRefreshToken: true});
      await settle(2_010);

      expect(service.isAuthenticated()).toBe(false);
      expect(toastSpy.error).toHaveBeenCalledWith(
        expect.stringMatching(/session expired/i),
      );
      expect(TestBed.inject(Router).url).toBe(
        `/login?returnUrl=${encodeURIComponent(url)}`,
      );
      expect(page.destroyRef.destroyed).toBe(true);
    },
  );

  it('clears an expired session without navigating away from a public invitation', async () => {
    const service = await startWithFailedTokenFetch();
    const harness = await RouterTestingHarness.create();
    const url = '/invite/demo-token?source=email#join';
    const page = await harness.navigateByUrl(url, InvitePage);
    authClient.getSession.mockResolvedValue({data: null, error: null});
    await settle(2_010);

    expect(service.isAuthenticated()).toBe(false);
    expect(TestBed.inject(Router).url).toBe(url);
    expect(page.destroyRef.destroyed).toBe(false);
    expect(toastSpy.error).not.toHaveBeenCalled();
  });

  it('checks the active route when an optimistic admission settles after navigation', async () => {
    const pending = createDeferred<{data: null; error: null}>();
    authClient.getSession.mockReturnValueOnce(pending.promise);
    const service = TestBed.inject(AuthService);
    vi.spyOn(service, 'peekCachedSession').mockReturnValue({
      known: true,
      hasCredential: true,
      session,
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/account', ProtectedPage);
    const page = await harness.navigateByUrl('/invite/demo-token', InvitePage);
    pending.resolve({data: null, error: null});
    await settle(10);

    expect(service.authSettled()).toBe(true);
    expect(TestBed.inject(Router).url).toBe('/invite/demo-token');
    expect(page.destroyRef.destroyed).toBe(false);
    expect(toastSpy.error).not.toHaveBeenCalled();
  });

  it('leaves a delayed protected page for signup completion with its return URL', async () => {
    const pending = createDeferred<{data: typeof session; error: null}>();
    authClient.getSession.mockReturnValueOnce(pending.promise);
    const service = TestBed.inject(AuthService);
    vi.spyOn(service, 'peekCachedSession').mockReturnValue({
      known: true,
      hasCredential: true,
      session,
    });
    await RouterTestingHarness.create('/invite/demo-token');
    const router = TestBed.inject(Router);
    const navigation = router.navigateByUrl('/protected-lazy');
    await settle();
    pending.resolve({data: session, error: null});
    await settle();
    client.requireLastAuthRegistration().setAuthenticated(true);
    await settle();
    emitCurrentUser({_id: 'user-1', socialSignupCompletionRequired: true});
    await settle();
    expect(service.authSettled()).toBe(true);
    expect(router.url).toBe('/invite/demo-token');
    lazyPage.resolve(ProtectedPage);
    await settle(10);
    await navigation;
    expect(router.url).toBe(
      '/confirm/social-signup-complete?returnUrl=%2Fprotected-lazy',
    );
  });

  it.each([
    ['/account', true],
    ['/account', false],
    ['/admin/edit', true],
  ] as const)(
    'preserves the editor at %s only for the same user, changed = %s',
    async (url, changed) => {
      const service = TestBed.inject(AuthService);
      await settle();
      const registration = client.requireLastAuthRegistration();
      registration.setAuthenticated(true);
      await settle();
      emitCurrentUser({_id: 'user-1'});
      await settle();
      const harness = await RouterTestingHarness.create();
      const navigation = harness.navigateByUrl(url, ProtectedPage);
      await settle(5);
      const page = await navigation;
      const id = changed ? 'user-2' : 'user-1';
      authClient.convex.token.mockResolvedValue({data: null, error: null});
      authClient.getSession.mockResolvedValue({
        data: {user: {...session.user, id}, session: {id: 'new'}},
        error: null,
      });
      await registration.fetchToken({forceRefreshToken: true});
      await settle(2010);
      expect(service.sessionUserId()).toBe(id);
      expect(page.destroyRef.destroyed).toBe(changed);
      client.requireLastAuthRegistration().setAuthenticated(true);
      await settle();
      emitCurrentUser({_id: id});
      await settle(10);
      expect(TestBed.inject(Router).url).toBe(url);
      expect(harness.routeDebugElement?.componentInstance).toBeInstanceOf(
        ProtectedPage,
      );
    },
  );

  it('recovers past a hung session check and ignores its late sign-out', async () => {
    const service = await startWithFailedTokenFetch();
    const pending = createDeferred<{data: null; error: null}>();
    authClient.getSession.mockReturnValueOnce(pending.promise);
    const original = client.requireLastAuthRegistration();
    await settle(30_000);
    const retry = client.requireLastAuthRegistration();
    expect(retry).not.toBe(original);
    expect(await retry.fetchToken({forceRefreshToken: false})).toBe(
      'fresh-token',
    );
    retry.setAuthenticated(true);
    pending.resolve({data: null, error: null});
    await settle();
    expect(service.sessionUserId()).toBe('user-1');
    expect(
      TestBed.runInInjectionContext(() => injectAuth()).isAuthenticated(),
    ).toBe(true);
  });

  it('redirects when the session expires during a protected page load', async () => {
    const pending = createDeferred<{data: null; error: null}>();
    authClient.getSession.mockReturnValueOnce(pending.promise);
    const service = TestBed.inject(AuthService);
    vi.spyOn(service, 'peekCachedSession').mockReturnValue({
      known: true,
      hasCredential: true,
      session,
    });
    await RouterTestingHarness.create('/invite/demo-token');
    const router = TestBed.inject(Router);
    const navigation = router.navigateByUrl('/protected-lazy');
    await settle();
    pending.resolve({data: null, error: null});
    await settle();
    expect(router.url).toBe('/invite/demo-token');
    lazyPage.resolve(ProtectedPage);
    await settle(10);
    await navigation;
    expect(router.url).toBe('/login?returnUrl=%2Fprotected-lazy');
  });

  it('unmounts an editor kept open after a cross-tab logout when another user logs in', async () => {
    let broadcast: ((event: MessageEvent) => void) | null = null;
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        set onmessage(handler: ((event: MessageEvent) => void) | null) {
          broadcast = handler;
        }
        postMessage = vi.fn();
        close = vi.fn();
      },
    );
    // "Keep Editing" on the unsaved-changes prompt.
    TestBed.overrideProvider(BraAlertDialogService, {
      useValue: {
        confirm: (options: {zOnCancel: () => void}) => options.zOnCancel(),
      },
    });
    const service = TestBed.inject(AuthService);
    await settle();
    client.requireLastAuthRegistration().setAuthenticated(true);
    await settle();
    emitCurrentUser({_id: 'user-1'});
    await settle();
    const router = TestBed.inject(Router);
    router.resetConfig([...router.config, {path: '', component: InvitePage}]);
    const harness = await RouterTestingHarness.create();
    const navigation = harness.navigateByUrl('/admin/edit', ProtectedPage);
    await settle(5);
    const page = await navigation;

    broadcast!(new MessageEvent('message', {data: {type: 'LOGOUT'}}));
    await settle();
    expect(service.sessionUserId()).toBeNull();
    expect(router.url).toBe('/admin/edit');
    expect(page.destroyRef.destroyed).toBe(false);

    authClient.getSession.mockResolvedValue({
      data: {
        session: {id: 'session-2'},
        user: {id: 'user-2', email: 'b@example.com'},
      },
      error: null,
    });
    broadcast!(new MessageEvent('message', {data: {type: 'LOGIN'}}));
    await settle(10);

    expect(page.destroyRef.destroyed).toBe(true);
    expect(router.url).toBe('/login?returnUrl=%2Fadmin%2Fedit');
    expect(service.sessionUserId()).toBe('user-2');
    vi.unstubAllGlobals();
  });

  it.each([
    ['user-2', 'session-2'],
    ['user-2', 'session-1'],
    ['user-1', 'session-2'],
  ])(
    'adopts %s and %s after a missed login broadcast',
    async (userId, sessionId) => {
      const service = await startWithFailedTokenFetch();
      const replacement = {
        user: {id: userId, email: 'updated@example.com'},
        session: {id: sessionId},
      };
      authClient.getSession.mockResolvedValue({data: replacement, error: null});
      await settle(2_000);

      expect(service.sessionUserId()).toBe(userId);
      expect(service.email()).toBe(replacement.user.email);
      expect(client.authRegistrations).toHaveLength(2);
    },
  );

  it.each([false, true])(
    'rechecks identity after a manual retry succeeds, account changed = %s',
    async (changed) => {
      const service = await startWithFailedTokenFetch();
      const pending = createDeferred<{data: typeof session; error: null}>();
      authClient.getSession.mockReturnValueOnce(pending.promise);
      await settle(2_000);
      expect(authClient.getSession).toHaveBeenCalledTimes(2);

      service.retryConvexAuth();
      await settle();
      const confirmed = client.requireLastAuthRegistration();
      await confirmed.fetchToken({forceRefreshToken: false});
      confirmed.setAuthenticated(true);
      await settle();
      const version = service.reauthVersion();
      const auth = TestBed.runInInjectionContext(() => injectAuth());
      expect(auth.isAuthenticated()).toBe(true);

      const replacement = {
        session: {id: 'session-2'},
        user: {id: 'user-2', email: 'new@example.com'},
      };
      pending.resolve({data: changed ? replacement : session, error: null});
      await settle();

      if (changed) {
        expect(service.sessionUserId()).toBe('user-2');
        expect(service.reauthVersion()).toBe(version + 1);
        expect(client.requireLastAuthRegistration()).not.toBe(confirmed);
      } else {
        expect(service.reauthVersion()).toBe(version);
        expect(client.requireLastAuthRegistration()).toBe(confirmed);
        expect(auth.isAuthenticated()).toBe(true);
      }
    },
  );

  it.each(['OAuth', 'verification'])(
    'resumes %s after a slow token retry and confirmation',
    async (flow) => {
      authClient.getSession.mockResolvedValueOnce({data: null, error: null});
      const service = TestBed.inject(AuthService);
      await settle();
      const callback =
        flow === 'OAuth'
          ? service.handleOAuthCallback('ott', {navigateOnSuccess: false})
          : service.confirmVerification('verification');
      const completion = expect(callback).resolves.toEqual(
        flow === 'OAuth' ? {requiresSocialSignupCompletion: false} : undefined,
      );
      await settle();
      authClient.convex.token.mockRejectedValue(
        new TypeError('Failed to fetch'),
      );
      const initial = client.requireLastAuthRegistration();
      const token = initial.fetchToken({forceRefreshToken: false});
      await settle(5_500);
      expect(await token).toBeNull();
      await settle(2_000);
      const recovered = client.requireLastAuthRegistration();
      expect(recovered).not.toBe(initial);
      authClient.convex.token.mockResolvedValue({
        data: {token: 'fresh-token'},
        error: null,
      });
      await recovered.fetchToken({forceRefreshToken: false});
      await settle(2_500);
      expect(mutation).not.toHaveBeenCalled();
      expect(service.authSyncFailed()).toBe(false);
      convexAccepted = true;
      recovered.setAuthenticated(true);
      await settle();
      await completion;
      expect(mutation).toHaveBeenCalledOnce();
      expect(service.authSyncFailed()).toBe(false);
    },
  );

  it('fails a callback after a bounded wait without sending an anonymous mutation', async () => {
    const service = TestBed.inject(AuthService);
    await settle();
    const callback = service.confirmVerification('verification');
    const failure = expect(callback).rejects.toThrow();
    await settle(AUTH_SETTLE_TIMEOUT_MS - 1);
    expect(service.authSyncFailed()).toBe(false);
    await settle(1);
    await failure;
    expect(service.authSyncFailed()).toBe(true);
    expect(mutation).not.toHaveBeenCalled();
  });

  it('lets a new session recover while the previous session check is still pending', async () => {
    const service = await startWithFailedTokenFetch();
    const earlier = createDeferred<{data: null; error: null}>();
    authClient.getSession.mockReturnValueOnce(earlier.promise);
    await settle(2_000);
    const nextSession = {
      session: {id: 'session-2'},
      user: {id: 'user-2', email: 'next@example.com'},
    };
    authClient.getSession.mockResolvedValue({data: nextSession, error: null});
    await service.refreshSessionFromServer({syncUser: false});
    await settle();
    const current = client.requireLastAuthRegistration();
    authClient.convex.token.mockResolvedValueOnce({data: null, error: null});
    await current.fetchToken({forceRefreshToken: false});
    const later = createDeferred<{data: typeof nextSession; error: null}>();
    authClient.getSession.mockReturnValueOnce(later.promise);
    await settle(2_000);
    expect(authClient.getSession).toHaveBeenCalledTimes(4);

    earlier.resolve({data: null, error: null});
    await settle();
    window.dispatchEvent(new Event('online'));
    await settle();
    expect(authClient.getSession).toHaveBeenCalledTimes(4);
    expect(service.sessionUserId()).toBe('user-2');
    later.resolve({data: nextSession, error: null});
    await settle();
    expect(client.requireLastAuthRegistration()).not.toBe(current);
    expect(client.authRegistrations).toHaveLength(3);
  });

  it('ignores a late token that would cancel the next session’s recovery timer', async () => {
    const service = TestBed.inject(AuthService);
    await settle();
    const stale = createDeferred<{data: {token: string}; error: null}>();
    authClient.convex.token.mockReturnValueOnce(stale.promise);
    const previousFetch = client
      .requireLastAuthRegistration()
      .fetchToken({forceRefreshToken: true});

    authClient.getSession.mockResolvedValue({
      data: {session: {id: 'session-2'}, user: {email: 'next@example.com'}},
      error: null,
    });
    await service.refreshSessionFromServer({syncUser: false});
    await settle();
    const current = client.requireLastAuthRegistration();
    authClient.convex.token.mockResolvedValueOnce({data: null, error: null});
    await current.fetchToken({forceRefreshToken: false});
    stale.resolve({data: {token: 'stale'}, error: null});
    expect(await previousFetch).toBeNull();
    await settle(2_000);
    expect(client.requireLastAuthRegistration()).not.toBe(current);
  });

  it('does not resume a stale verification callback under a new session', async () => {
    const service = TestBed.inject(AuthService);
    await settle();
    const stale = service.confirmVerification('verification');
    const failure = expect(stale).rejects.toThrow('Session changed');
    await settle();
    expect(service.isSyncingUser()).toBe(true);

    authClient.getSession.mockResolvedValue({
      data: {session: {id: 'session-2'}, user: {email: 'next@example.com'}},
      error: null,
    });
    await service.refreshSessionFromServer({syncUser: false});
    await settle();
    expect(service.isSyncingUser()).toBe(false);
    convexAccepted = true;
    client.requireLastAuthRegistration().setAuthenticated(true);
    await settle();
    await failure;
    expect(service.authSyncFailed()).toBe(false);
    expect(mutation).not.toHaveBeenCalled();
  });

  it('stops retrying after the bounded attempts while token fetches keep failing', async () => {
    authClient.convex.token.mockRejectedValue(new Error('token endpoint down'));
    TestBed.inject(AuthService);
    await settle();

    let handled = 0;
    for (let step = 0; step < 20; step += 1) {
      const registrations = client.authRegistrations;
      while (handled < registrations.length) {
        await registrations[handled].fetchToken({forceRefreshToken: false});
        handled += 1;
      }
      await settle(60_000);
    }

    // One registration from startup, then one per recovery attempt.
    expect(client.authRegistrations).toHaveLength(4);
    expect(authClient.getSession).toHaveBeenCalledTimes(4);
  });

  it('retries when the tab becomes visible or comes back online, at most once per 5 seconds', async () => {
    await startWithFailedTokenFetch();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');

    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(authClient.getSession).toHaveBeenCalledTimes(2);
    expect(client.authRegistrations).toHaveLength(2);

    // Convex accepts the fresh token, which also cancels the timed retry.
    const registration = client.requireLastAuthRegistration();
    await registration.fetchToken({forceRefreshToken: false});

    window.dispatchEvent(new Event('online'));
    await settle();
    expect(authClient.getSession).toHaveBeenCalledTimes(2);

    await settle(5_000);
    window.dispatchEvent(new Event('online'));
    await settle();
    expect(authClient.getSession).toHaveBeenCalledTimes(3);

    const latest = client.requireLastAuthRegistration();
    await latest.fetchToken({forceRefreshToken: false});
    latest.setAuthenticated(true);
    await settle(60_000);
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(authClient.getSession).toHaveBeenCalledTimes(3);
  });
});
