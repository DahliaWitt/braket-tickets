import {TestBed} from '@angular/core/testing';
import {Router} from '@angular/router';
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
import {CONVEX_AUTH_READY} from '@/core/utils/convex-auth-ready';
import {logger} from '@/utils/logger';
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
    user: {email: 'member@example.com'},
  };
  const currentUserQueryName = getFunctionName(api.users.profile['current']);

  let client: MockConvexClient;
  let authClient: {
    getSession: ReturnType<typeof vi.fn>;
    convex: {token: ReturnType<typeof vi.fn>};
  };
  let routerSpy: {navigateByUrl: ReturnType<typeof vi.fn>; url: string};
  let toastSpy: {error: ReturnType<typeof vi.fn>};
  let mutation: Mock<
    (fn: FunctionReference<'mutation'>, args: unknown) => Promise<unknown>
  >;
  let convexAccepted: boolean;

  beforeEach(() => {
    vi.useFakeTimers();
    for (const level of ['info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(logger, level).mockImplementation(() => undefined);
    }

    authClient = {
      getSession: vi.fn().mockResolvedValue({data: session, error: null}),
      convex: {token: vi.fn()},
    };
    routerSpy = {
      navigateByUrl: vi.fn().mockResolvedValue(true),
      url: '/account',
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
        // test-setup.ts defaults this token to `true`; use the real source.
        {
          provide: CONVEX_AUTH_READY,
          useFactory: () => injectAuth().isAuthenticated,
        },
        {provide: Router, useValue: routerSpy},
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

  function emitCurrentUser(value: unknown): void {
    const subscription = client.querySubscriptions.findLast(
      (s) =>
        // MockConvexClient types `query` as unknown; it is the reference
        // AuthService passed to `onUpdate`.
        getFunctionName(s.query as FunctionReference<'query'>) ===
          currentUserQueryName && !s.unsubscribed,
    );
    if (!subscription) {
      throw new Error('users.profile.current is not subscribed');
    }
    subscription.emit(value);
  }

  it('does not call syncCurrentUser while Convex has no accepted token', async () => {
    const service = await startWithFailedTokenFetch();
    expect(service.isAuthenticated()).toBe(true);

    // With no identity, users.profile.current returns null.
    emitCurrentUser(null);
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

  it('signs out and re-runs the route guards when the session is gone', async () => {
    const service = await startWithFailedTokenFetch();
    authClient.getSession.mockResolvedValue({data: null, error: null});

    await settle(2_000);

    expect(service.isAuthenticated()).toBe(false);
    expect(toastSpy.error).toHaveBeenCalledWith(
      'session expired. please log in again.',
    );
    expect(routerSpy.navigateByUrl).toHaveBeenCalledWith('/account', {
      replaceUrl: true,
    });
    expect(client.authRegistrations).toHaveLength(1);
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
