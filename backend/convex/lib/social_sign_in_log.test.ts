import betterAuthTest from '@convex-dev/better-auth/test';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {convexTest} from '../setup.testing';
import {createAuth} from './better_auth';

// The shared test setup replaces createAuth with a throwing stub.
vi.unmock('./better_auth');

const AUTH_ORIGIN = 'https://auth.example.com';
const SITE_ORIGIN = 'https://app.example.com';
const PERSON = 'Person browser';
const LINK_SCANNER = 'Link scanner';

function setup() {
  const t = convexTest();
  betterAuthTest.register(t);

  const from = (userAgent: string) => t.withRequestMetadata({userAgent});

  const post = (path: string, body: object) =>
    from(PERSON).action(async (ctx) => {
      const response = await createAuth(ctx).handler(
        new Request(`${AUTH_ORIGIN}/api/auth${path}`, {
          method: 'POST',
          headers: {'Content-Type': 'application/json', Origin: SITE_ORIGIN},
          body: JSON.stringify(body),
        }),
      );
      return {
        body: await response.json(),
        cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '',
      };
    });

  return {
    startSignIn: async () => {
      const {body} = await post('/sign-in/social', {
        provider: 'discord',
        callbackURL: '/confirm/social-signin',
      });
      return stateFrom(body.url);
    },
    startLink: async (cookie: string) =>
      stateFrom(
        await from(PERSON).mutation(async (ctx) => {
          const {url} = await createAuth(ctx).api.linkSocialAccount({
            body: {
              provider: 'discord',
              callbackURL: `${SITE_ORIGIN}/confirm/social-link`,
            },
            headers: new Headers({cookie}),
          });
          return url;
        }),
      ),
    /** Returns the query parameters the browser is redirected with. */
    openCallback: async (params: Record<string, string>, browser = PERSON) => {
      const query = new URLSearchParams(params);
      const location = await from(browser).action(async (ctx) => {
        const response = await createAuth(ctx).handler(
          new Request(`${AUTH_ORIGIN}/api/auth/callback/discord?${query}`),
        );
        return response.headers.get('location');
      });
      return new URL(location ?? SITE_ORIGIN).searchParams;
    },
    redeem: (token: string | null) =>
      post('/cross-domain/one-time-token/verify', {token}),
  };
}

const stateFrom = (providerUrl: string) =>
  new URL(providerUrl).searchParams.get('state')!;

describe('social sign-in logs', () => {
  let lines: string[];
  /** Emitted lines, with each distinct ID replaced by a readable name. */
  const logged = () => {
    const names = new Map<string, string>();
    return lines.map((line) =>
      line
        .replace('[INFO][social-sign-in] ', '')
        .replace(/(attempt|browser)=([a-f0-9]{8})(?= |$)/g, (_, kind, id) => {
          const sameKind = [...names.keys()].filter((k) => k.startsWith(kind));
          const key = `${kind}${id}`;
          if (!names.has(key)) names.set(key, `${kind}${sameKind.length + 1}`);
          return names.get(key)!;
        }),
    );
  };

  beforeEach(() => {
    vi.stubEnv('IS_TEST', 'false');
    vi.stubEnv('CONVEX_SITE_URL', AUTH_ORIGIN);
    vi.stubEnv('SITE_URL', SITE_ORIGIN);
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret-at-least-32-characters-long');
    vi.stubEnv('DISCORD_CLIENT_ID', 'client');
    vi.stubEnv('DISCORD_CLIENT_SECRET', 'secret');
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://discord.com/api/oauth2/token') {
        const code = new URLSearchParams(String(init?.body)).get('code');
        return Response.json({access_token: code, token_type: 'Bearer'});
      }
      const authorization = new Headers(init?.headers).get('authorization');
      if (
        url === 'https://discord.com/api/users/%40me' &&
        authorization === 'Bearer code'
      ) {
        return Response.json({
          id: '123',
          username: 'person',
          discriminator: '0',
          global_name: 'Person',
          avatar: null,
          email: 'person@example.com',
          verified: true,
        });
      }
      throw new Error(`Unexpected request to ${url}`);
    });
    lines = [];
    for (const level of ['log', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, level).mockImplementation((message) => {
        if (String(message).includes('social-sign-in')) lines.push(message);
      });
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('completes a sign-in only once its browser redeems the token', async () => {
    const {startSignIn, openCallback, redeem} = setup();
    const state = await startSignIn();

    const first = await openCallback({state, code: 'code'});
    const reloaded = await openCallback({state, code: 'code'});
    expect(reloaded.get('error')).toBe('state_mismatch');
    expect(logged()).toEqual([
      'started attempt1 browser1',
      'failed attempt1 browser1 reason=state_mismatch',
    ]);

    await redeem(first.get('ott'));
    await openCallback({state, code: 'code'}, LINK_SCANNER);
    expect(logged().slice(2)).toEqual([
      'completed attempt1 browser1',
      'failed attempt1 browser2 reason=state_mismatch',
    ]);
  });

  it('completes an account link at the callback, but not a failed one', async () => {
    const {startSignIn, startLink, openCallback, redeem} = setup();
    const signedIn = await openCallback({
      state: await startSignIn(),
      code: 'code',
    });
    const {cookie} = await redeem(signedIn.get('ott'));
    lines = [];

    await openCallback({state: await startLink(cookie), code: 'code'});
    await openCallback({
      state: await startLink(cookie),
      error: 'access_denied',
    });
    expect(logged()).toEqual([
      'started attempt1 browser1',
      'completed attempt1 browser1',
      'started attempt2 browser1',
      'failed attempt2 browser1 reason=access_denied',
    ]);
  });

  it.each<{name: string; params: Record<string, string>; logs: string}>([
    {
      name: 'a cancel',
      params: {error: 'access_denied'},
      logs: 'failed attempt1 browser1 reason=access_denied',
    },
    {
      name: 'a provider error that imitates a log line',
      params: {error: 'x\n[social-sign-in] completed'},
      logs: 'failed attempt1 browser1 reason=unrecognized_error',
    },
    {
      name: 'a crash, which skips Better Auth hooks',
      params: {code: 'provider-unreachable'},
      logs: 'failed attempt1 browser1 reason=http_500',
    },
    {
      name: 'a callback without its state',
      params: {code: 'code', state: ''},
      logs: 'failed browser1 reason=state_not_found',
    },
  ])('logs one failure for $name', async ({params, logs}) => {
    const {startSignIn, openCallback} = setup();
    await openCallback({state: await startSignIn(), ...params});
    expect(logged()).toEqual(['started attempt1 browser1', logs]);
  });
});
