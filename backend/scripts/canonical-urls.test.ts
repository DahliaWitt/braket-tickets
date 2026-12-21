// @vitest-environment node

import {describe, expect, it, vi} from 'vitest';

import {
  assertDeployKeyTargets,
  describeCanonicalUrlPlan,
  planCanonicalUrls,
  PRODUCTION_DEPLOYMENT,
  syncCanonicalUrls,
} from './canonical-urls';

const STAGING_DEFAULTS = {
  convexCloudUrl: 'https://bright-swordfish-194.convex.cloud',
  convexSiteUrl: 'https://bright-swordfish-194.convex.site',
};
const STAGING_CUSTOM = {
  convexCloudUrl: 'https://data.dev.community.braket.gay',
  convexSiteUrl: 'https://api.dev.community.braket.gay',
};

describe('planCanonicalUrls', () => {
  it.each([
    [
      'https://data.dev.community.braket.gay',
      'bright-swordfish-194',
      STAGING_CUSTOM,
    ],
    [
      'https://bright-swordfish-194.convex.cloud',
      'bright-swordfish-194',
      STAGING_DEFAULTS,
    ],
    [
      'https://data.community.braket.gay',
      'modest-impala-722',
      {
        convexCloudUrl: 'https://data.community.braket.gay',
        convexSiteUrl: 'https://api.community.braket.gay',
      },
    ],
    [
      'https://modest-impala-722.convex.cloud/',
      'modest-impala-722',
      {
        convexCloudUrl: 'https://modest-impala-722.convex.cloud',
        convexSiteUrl: 'https://modest-impala-722.convex.site',
      },
    ],
    [
      'https://DATA.dev.community.braket.gay.',
      'bright-swordfish-194',
      STAGING_CUSTOM,
    ],
  ])('maps %s to %s', (convexUrl, deployment, target) => {
    expect(planCanonicalUrls(convexUrl)).toMatchObject({deployment, target});
  });

  it('names the production deployment', () => {
    expect(PRODUCTION_DEPLOYMENT).toBe('modest-impala-722');
  });

  it.each([
    'https://api.dev.community.braket.gay',
    'https://data.example.com',
    'https://bright-swordfish-194.convex.site',
  ])('refuses a host it cannot pair: %s', (convexUrl) => {
    expect(() => planCanonicalUrls(convexUrl)).toThrow(/neither/);
  });

  it.each([
    'http://data.dev.community.braket.gay',
    'https://data.dev.community.braket.gay:8443',
    'https://data.dev.community.braket.gay/api',
    'http://127.0.0.1:3210',
  ])('refuses a URL that is not a bare https origin: %s', (convexUrl) => {
    expect(() => planCanonicalUrls(convexUrl)).toThrow(/bare https/);
  });

  it.each([
    'https://user:secret@data.dev.community.braket.gay',
    'https://:secret@bright-swordfish-194.convex.cloud',
  ])('refuses a URL with credentials without echoing it: %s', (convexUrl) => {
    expect(() => planCanonicalUrls(convexUrl)).toThrow(
      'CONVEX_URL must not contain credentials.',
    );
  });

  it('does not echo the URL when it is not a bare origin', () => {
    expect(() =>
      planCanonicalUrls('https://data.dev.community.braket.gay/?token=secret'),
    ).toThrow(/^(?!.*secret).*host data\.dev\.community\.braket\.gay/u);
  });

  it('refuses a value that is not a URL', () => {
    expect(() => planCanonicalUrls('data.dev.community.braket.gay')).toThrow(
      /not a valid URL/,
    );
  });

  it('labels default URLs in the preview', () => {
    expect(
      describeCanonicalUrlPlan(
        planCanonicalUrls('https://bright-swordfish-194.convex.cloud'),
      ),
    ).toEqual([
      'CONVEX_CLOUD_URL = https://bright-swordfish-194.convex.cloud (default)',
      'CONVEX_SITE_URL = https://bright-swordfish-194.convex.site (default)',
    ]);
  });
});

describe('assertDeployKeyTargets', () => {
  it('accepts a dev key for the staging deployment', () => {
    expect(() =>
      assertDeployKeyTargets(
        'dev:bright-swordfish-194|token',
        'bright-swordfish-194',
        'dev',
      ),
    ).not.toThrow();
  });

  it('accepts a prod key for the production deployment', () => {
    expect(() =>
      assertDeployKeyTargets(
        'prod:modest-impala-722|token',
        'modest-impala-722',
        'prod',
      ),
    ).not.toThrow();
  });

  it('refuses a key for another deployment', () => {
    expect(() =>
      assertDeployKeyTargets(
        'prod:modest-impala-722|token',
        'bright-swordfish-194',
        'dev',
      ),
    ).toThrow(/is for modest-impala-722/);
  });

  it('refuses a key whose type does not match the sync mode', () => {
    expect(() =>
      assertDeployKeyTargets(
        'prod:modest-impala-722|token',
        'modest-impala-722',
        'dev',
      ),
    ).toThrow(/prod key, but this is a dev sync/);
  });

  it.each(['project-key', 'modest-impala-722|token', '', undefined])(
    'refuses a key that does not name its deployment: %s',
    (deployKey) => {
      expect(() =>
        assertDeployKeyTargets(deployKey, 'bright-swordfish-194', 'dev'),
      ).toThrow(/must be a deployment key/);
    },
  );
});

function fakeDeploymentApi(current: {
  convexCloudUrl: string;
  convexSiteUrl: string;
}) {
  const posts: unknown[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    expect(init?.headers).toMatchObject({Authorization: 'Convex dev-key'});
    if (url.endsWith('/get_canonical_urls')) {
      return new Response(JSON.stringify(current));
    }
    posts.push(JSON.parse(String(init?.body)));
    return new Response('');
  });
  return {fetchImpl, posts};
}

describe('syncCanonicalUrls', () => {
  it('moves both URLs onto the custom domains', async () => {
    const {fetchImpl, posts} = fakeDeploymentApi(STAGING_DEFAULTS);

    const changes = await syncCanonicalUrls(
      planCanonicalUrls('https://data.dev.community.braket.gay'),
      'dev-key',
      fetchImpl,
    );

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://bright-swordfish-194.convex.cloud/api/v1/get_canonical_urls',
      expect.anything(),
    );
    expect(posts).toEqual([
      {requestDestination: 'convexCloud', url: STAGING_CUSTOM.convexCloudUrl},
      {requestDestination: 'convexSite', url: STAGING_CUSTOM.convexSiteUrl},
    ]);
    expect(changes).toHaveLength(2);
  });

  it('resets both URLs by omitting url when CONVEX_URL is the default host', async () => {
    const {fetchImpl, posts} = fakeDeploymentApi(STAGING_CUSTOM);

    await syncCanonicalUrls(
      planCanonicalUrls('https://bright-swordfish-194.convex.cloud'),
      'dev-key',
      fetchImpl,
    );

    expect(posts).toEqual([
      {requestDestination: 'convexCloud'},
      {requestDestination: 'convexSite'},
    ]);
  });

  it('changes nothing when the deployment already matches', async () => {
    const {fetchImpl, posts} = fakeDeploymentApi({
      convexCloudUrl: `${STAGING_CUSTOM.convexCloudUrl}/`,
      convexSiteUrl: STAGING_CUSTOM.convexSiteUrl,
    });

    const changes = await syncCanonicalUrls(
      planCanonicalUrls('https://data.dev.community.braket.gay'),
      'dev-key',
      fetchImpl,
    );

    expect(posts).toEqual([]);
    expect(changes).toEqual([]);
  });

  it('fails when the deployment API rejects the request', async () => {
    const fetchImpl = vi.fn(async () => new Response('bad key', {status: 401}));

    await expect(
      syncCanonicalUrls(
        planCanonicalUrls('https://data.dev.community.braket.gay'),
        'dev-key',
        fetchImpl,
      ),
    ).rejects.toThrow(/HTTP 401: bad key/);
  });
});
