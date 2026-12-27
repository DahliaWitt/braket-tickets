import {afterEach, describe, expect, it, vi} from 'vitest';
import {convexTest} from '../setup.testing';

describe('http.ts lazy Better Auth route registration', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('handles non-auth routes and /api/auth CORS preflight via trustedOrigins without calling createAuth', async () => {
    // Local CONVEX_SITE_URL causes resolveAuthTrustedOrigins() to include
    // http://localhost:4202, which is NOT in httpConfig.allowedOrigins
    // (only 4200 and 4201). This proves CORS preflight reads trustedOrigins
    // lazily without instantiating createAuth({}).
    vi.stubEnv('SITE_URL', 'https://app.example.com');
    vi.stubEnv('CONVEX_SITE_URL', 'http://127.0.0.1:3210');
    vi.stubEnv('ALLOW_LOCALHOST_CORS', 'false');

    // vitest.setup.ts mocks createAuth to throw unconditionally; both requests
    // below would throw if registerRoutesLazy instantiated createAuth({}).
    const t = convexTest();

    const health = await t.fetch('/api/health', {method: 'GET'});
    expect(health.status).toBe(200);

    const trustedOnlyOrigin = 'http://localhost:4202';
    const preflight = await t.fetch('/api/auth/get-session', {
      method: 'OPTIONS',
      headers: {
        Origin: trustedOnlyOrigin,
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'Content-Type, Authorization',
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe(
      trustedOnlyOrigin,
    );
    expect(preflight.headers.get('Access-Control-Allow-Credentials')).toBe(
      'true',
    );

    const untrustedPreflight = await t.fetch('/api/auth/get-session', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://evil.example.com',
        'Access-Control-Request-Method': 'GET',
      },
    });
    expect(
      untrustedPreflight.headers.get('Access-Control-Allow-Origin'),
    ).toBeNull();
  });
});
