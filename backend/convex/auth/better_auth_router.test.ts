import {afterEach, describe, expect, it, vi} from 'vitest';
import {createAuth} from '../lib/better_auth';
import {convexTest} from '../setup.testing';

// The shared test setup replaces createAuth with a throwing stub.
vi.unmock('../lib/better_auth');

describe('Better Auth HTTP error logging', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it.each([
    {
      status: 415,
      contentType: 'text/plain; contact=user@example.com',
      body: 'test',
    },
    {status: 400, contentType: 'application/json', body: '{'},
  ])(
    'returns $status without logging a server error',
    async ({status, contentType, body}) => {
      const origin = 'http://127.0.0.1:3210';
      vi.stubEnv('CONVEX_SITE_URL', origin);
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const request = new Request(`${origin}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: {'Content-Type': contentType, Origin: origin},
        body,
      });

      const responseStatus = await convexTest().run(async (ctx) => {
        const response = await createAuth(ctx).handler(request);
        return response.status;
      });

      expect(responseStatus).toBe(status);
      expect(error).not.toHaveBeenCalled();
    },
  );
});
