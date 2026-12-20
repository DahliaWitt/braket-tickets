import {afterEach, describe, expect, it, vi} from 'vitest';

import {pairedIssuerProviders} from './auth_issuers';

function issuers(siteUrl: string | undefined): string[] {
  return pairedIssuerProviders(siteUrl).map((provider) =>
    'issuer' in provider ? provider.issuer : provider.domain,
  );
}

describe('pairedIssuerProviders', () => {
  it.each([
    [
      'https://modest-impala-722.convex.site',
      'https://api.community.braket.gay',
    ],
    [
      'https://api.community.braket.gay',
      'https://modest-impala-722.convex.site',
    ],
    [
      'https://bright-swordfish-194.convex.site',
      'https://api.dev.community.braket.gay',
    ],
    [
      'https://api.dev.community.braket.gay',
      'https://bright-swordfish-194.convex.site',
    ],
  ])('pairs %s with %s', (siteUrl, otherIssuer) => {
    expect(issuers(siteUrl)).toEqual([otherIssuer]);
  });

  it('ignores a trailing DNS dot', () => {
    expect(issuers('https://api.community.braket.gay.')).toEqual([
      'https://modest-impala-722.convex.site',
    ]);
  });

  it('points the paired provider at the JWKS on its own host', () => {
    expect(pairedIssuerProviders('https://api.community.braket.gay')).toEqual([
      {
        type: 'customJwt',
        applicationID: 'convex',
        algorithm: 'RS256',
        issuer: 'https://modest-impala-722.convex.site',
        jwks: 'https://modest-impala-722.convex.site/api/auth/convex/jwks',
      },
    ]);
  });

  it.each([
    'http://127.0.0.1:3211',
    'https://other-deployment-1.convex.site',
    'https://api.example.com',
    '',
    undefined,
    'not a url',
  ])('adds no provider for %s', (siteUrl) => {
    expect(pairedIssuerProviders(siteUrl)).toEqual([]);
  });
});

describe('auth.config.ts', () => {
  const originalSiteUrl = process.env['CONVEX_SITE_URL'];

  afterEach(() => {
    process.env['CONVEX_SITE_URL'] = originalSiteUrl;
    vi.resetModules();
  });

  async function loadIssuers(siteUrl: string): Promise<string[]> {
    process.env['CONVEX_SITE_URL'] = siteUrl;
    vi.resetModules();
    const {default: config} = await import('../auth.config');
    return config.providers.map((provider) =>
      'issuer' in provider ? provider.issuer : provider.domain,
    );
  }

  it('accepts both issuers of a deployment before the override', async () => {
    expect(
      await loadIssuers('https://bright-swordfish-194.convex.site'),
    ).toEqual([
      'https://bright-swordfish-194.convex.site',
      'https://api.dev.community.braket.gay',
    ]);
  });

  it('accepts both issuers of a deployment after the override', async () => {
    expect(await loadIssuers('https://api.community.braket.gay')).toEqual([
      'https://api.community.braket.gay',
      'https://modest-impala-722.convex.site',
    ]);
  });

  it('accepts only the local issuer on a local backend', async () => {
    expect(await loadIssuers('http://127.0.0.1:3211')).toEqual([
      'http://127.0.0.1:3211',
    ]);
  });
});
