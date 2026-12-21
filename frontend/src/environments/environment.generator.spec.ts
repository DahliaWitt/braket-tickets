import {describe, expect, it} from 'vitest';

import {
  createAngularDefineArgs,
  createFrontendRuntimeConfig,
} from '../../scripts/runtime-config';

const GIT_ENV = {
  GITHUB_SHA: '1234567890abcdef',
  GITHUB_REF_NAME: 'test-branch',
};

describe('runtime-config', () => {
  it('does not embed unrelated secrets into the public runtime config', () => {
    const environment = createFrontendRuntimeConfig('development', {
      CONVEX_URL: 'http://127.0.0.1:3210',
      CONVEX_SITE_URL: 'http://127.0.0.1:3211',
      PROD_CONVEX_URL: 'https://prod.convex.example',
      DEV_PASSWORD: 'super-secret-password',
      GITHUB_SHA: '1234567890abcdef',
      GITHUB_REF_NAME: 'test-branch',
    });

    const serializedEnvironment = JSON.stringify(environment);

    expect(serializedEnvironment).not.toContain('super-secret-password');
    expect(serializedEnvironment).not.toContain('DEV_PASSWORD');
  });

  it('creates an e2e config from the harness-provided Convex URLs', () => {
    const environment = createFrontendRuntimeConfig('e2e', {
      CONVEX_URL: 'http://127.0.0.1:4310',
      CONVEX_SITE_URL: 'http://127.0.0.1:4311',
      GITHUB_SHA: '1234567890abcdef',
      GITHUB_REF_NAME: 'test-branch',
    });

    expect(environment.production).toBe(false);
    expect(environment.isE2E).toBe(true);
    expect(environment.convexUrl).toBe('http://127.0.0.1:4310');
    expect(environment.convexSiteUrl).toBe('http://127.0.0.1:4311');
    expect(environment.stripe.mockPayments).toBe(true);
  });

  it('derives the HTTP-actions URL from a default Convex URL', () => {
    const environment = createFrontendRuntimeConfig('production', {
      CONVEX_URL: 'https://happy-animal-123.convex.cloud',
      ...GIT_ENV,
    });

    expect(environment.convexSiteUrl).toBe(
      'https://happy-animal-123.convex.site',
    );
  });

  it('derives the HTTP-actions URL from the production custom domain', () => {
    const environment = createFrontendRuntimeConfig('production', {
      CONVEX_URL: 'https://data.community.braket.gay',
      ...GIT_ENV,
    });

    expect(environment.convexUrl).toBe('https://data.community.braket.gay');
    expect(environment.convexSiteUrl).toBe('https://api.community.braket.gay');
  });

  it('derives the HTTP-actions URL from the staging custom domain', () => {
    const environment = createFrontendRuntimeConfig('preview', {
      CONVEX_URL: 'https://data.dev.community.braket.gay',
      ...GIT_ENV,
    });

    expect(environment.convexSiteUrl).toBe(
      'https://api.dev.community.braket.gay',
    );
  });

  it('prefers an explicit CONVEX_SITE_URL over derivation', () => {
    const environment = createFrontendRuntimeConfig('production', {
      CONVEX_URL: 'https://backend.example.com',
      CONVEX_SITE_URL: 'https://actions.example.com',
      ...GIT_ENV,
    });

    expect(environment.convexSiteUrl).toBe('https://actions.example.com');
  });

  it('fails the build when CONVEX_URL carries credentials', () => {
    expect(() =>
      createFrontendRuntimeConfig('production', {
        CONVEX_URL: 'https://user:secret@data.community.braket.gay',
        ...GIT_ENV,
      }),
    ).toThrow(/^\[runtime-config\] CONVEX_URL must not contain credentials\.$/);
  });

  it('fails the build for an unknown custom domain without CONVEX_SITE_URL', () => {
    expect(() =>
      createFrontendRuntimeConfig('production', {
        CONVEX_URL: 'https://backend.example.com',
        ...GIT_ENV,
      }),
    ).toThrow(/Set CONVEX_SITE_URL/);
  });

  it.each(['development', 'preview', 'test', 'e2e'] as const)(
    'refuses to point a %s build at the production custom domain',
    (mode) => {
      expect(() =>
        createFrontendRuntimeConfig(mode, {
          CONVEX_URL: 'https://data.community.braket.gay',
          ...GIT_ENV,
        }),
      ).toThrow(/SAFETY ABORT/);
    },
  );

  it.each(['development', 'preview', 'test', 'e2e'] as const)(
    'refuses a %s build whose explicit CONVEX_SITE_URL is production',
    (mode) => {
      expect(() =>
        createFrontendRuntimeConfig(mode, {
          CONVEX_URL: 'https://data.dev.community.braket.gay',
          CONVEX_SITE_URL: 'https://api.community.braket.gay',
          ...GIT_ENV,
        }),
      ).toThrow(/production Convex HTTP-actions URL/);
    },
  );

  it.each([
    {CONVEX_URL: 'https://data.community.braket.gay.'},
    {
      CONVEX_URL: 'https://data.dev.community.braket.gay',
      CONVEX_SITE_URL: 'https://api.community.braket.gay.',
    },
  ])('refuses a production host written with a trailing dot: %o', (urls) => {
    expect(() =>
      createFrontendRuntimeConfig('development', {...urls, ...GIT_ENV}),
    ).toThrow(/SAFETY ABORT/);
  });

  it('refuses a non-production build against the default production host', () => {
    expect(() =>
      createFrontendRuntimeConfig('preview', {
        CONVEX_URL: 'https://modest-impala-722.convex.cloud',
        ...GIT_ENV,
      }),
    ).toThrow(/SAFETY ABORT/);
  });

  it('serializes the runtime config into Angular define arguments', () => {
    const defineArgs = createAngularDefineArgs('preview', {
      CONVEX_URL: 'http://127.0.0.1:3210',
      GITHUB_SHA: '1234567890abcdef',
      GITHUB_REF_NAME: 'preview-branch',
    });

    expect(defineArgs[0]).toBe('--define');
    expect(defineArgs[1]).toContain('__BRAKET_RUNTIME__=');
    expect(defineArgs[1]).toContain('"sentryEnvironment":"preview"');
  });

  it.each(['preview', 'production'] as const)(
    'tags %s builds with the SENTRY_RELEASE commit SHA',
    (mode) => {
      const environment = createFrontendRuntimeConfig(mode, {
        CONVEX_URL: 'https://example.convex.cloud',
        SENTRY_DSN: 'https://public@o0.ingest.sentry.io/1',
        SENTRY_RELEASE: '0123456789abcdef0123456789abcdef01234567',
      });

      expect(environment.sentryRelease).toBe(
        '0123456789abcdef0123456789abcdef01234567',
      );
    },
  );

  it('leaves the release out of a production build without SENTRY_RELEASE', () => {
    const environment = createFrontendRuntimeConfig('production', {
      CONVEX_URL: 'https://example.convex.cloud',
      SENTRY_DSN: 'https://public@o0.ingest.sentry.io/1',
      GITHUB_SHA: '1234567890abcdef',
    });

    expect(environment).not.toHaveProperty('sentryRelease');
  });

  it.each(['development', 'test', 'e2e'] as const)(
    'never tags %s builds with a release',
    (mode) => {
      const environment = createFrontendRuntimeConfig(mode, {
        SENTRY_RELEASE: '0123456789abcdef0123456789abcdef01234567',
      });

      expect(environment).not.toHaveProperty('sentryRelease');
    },
  );
});
