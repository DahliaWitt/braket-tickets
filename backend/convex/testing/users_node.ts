'use node';

import {v} from 'convex/values';
import {parseSetCookieHeader, type CookieAttributes} from 'better-auth/cookies';
import type {Id} from '../_generated/dataModel';
import {internal} from '../_generated/api';
import type {ActionCtx} from '../_generated/server';
import {adapterUpdateOne} from '../lib/better_auth_adapter';
import {logger} from '../lib/logger';
import {resolveSiteUrl} from '../lib/site_url';
import {seedUserAndGetTokensResultValidator, testingAction} from './wrappers';
import {
  findBetterAuthUserByEmailWithRetry,
  getBetterAuthRecordId,
  getBetterAuthUserIdFromResponseBody,
} from './users';

const BETTER_AUTH_RETRY_DELAYS_MS = [0, 250, 750, 1500, 3000, 5000] as const;

interface BetterAuthSignUpResult {
  ok: boolean;
  status: number;
  body: unknown;
  responseBody: string;
}

function parseResponseBody(responseBody: string): unknown {
  try {
    return JSON.parse(responseBody);
  } catch {
    return null;
  }
}

function shouldRetryBetterAuthSignUp(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

async function signUpBetterAuthUserWithRetry({
  convexSiteUrl,
  frontendUrl,
  email,
  password,
  displayName,
}: {
  convexSiteUrl: string;
  frontendUrl: string;
  email: string;
  password: string;
  displayName: string;
}): Promise<BetterAuthSignUpResult> {
  let lastResult: BetterAuthSignUpResult | null = null;

  for (
    let attemptIndex = 0;
    attemptIndex < BETTER_AUTH_RETRY_DELAYS_MS.length;
    attemptIndex += 1
  ) {
    const delayMs = BETTER_AUTH_RETRY_DELAYS_MS[attemptIndex];
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }

    const response = await fetch(`${convexSiteUrl}/api/auth/sign-up/email`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: frontendUrl,
      },
      body: JSON.stringify({email, password, name: displayName}),
    });
    const responseBody = await response.text();
    const result: BetterAuthSignUpResult = {
      ok: response.ok,
      status: response.status,
      body: parseResponseBody(responseBody),
      responseBody,
    };
    lastResult = result;

    const isFinalAttempt =
      attemptIndex === BETTER_AUTH_RETRY_DELAYS_MS.length - 1;
    if (
      result.ok ||
      isFinalAttempt ||
      !shouldRetryBetterAuthSignUp(result.status)
    ) {
      return result;
    }

    logger.warn(
      'testing_functions',
      '[seedUserAndGetTokens] Sign-up failed; retrying',
      {
        email,
        status: result.status,
        attempt: attemptIndex + 1,
        responseBody: result.responseBody,
      },
    );
  }

  if (!lastResult) {
    throw new Error('Better Auth sign-up did not run');
  }
  return lastResult;
}

export const seedUserAndGetTokensArgsValidator = {
  email: v.string(),
  password: v.string(),
  name: v.string(),
  verifyBetterAuth: v.optional(v.boolean()),
  includeAuthArtifacts: v.optional(v.boolean()),
};

interface SeedUserAndGetTokensArgs {
  email: string;
  password: string;
  name: string;
  verifyBetterAuth?: boolean;
  includeAuthArtifacts?: boolean;
}

export async function seedUserAndGetTokensImpl(
  ctx: ActionCtx,
  {
    email,
    password,
    name: displayName,
    verifyBetterAuth,
    includeAuthArtifacts,
  }: SeedUserAndGetTokensArgs,
): Promise<{
  token: string;
  refreshToken: string;
  userId: Id<'users'>;
  email: string;
  cookies: {
    name: string;
    value: string;
    domain: string;
    path: string;
    expires: number;
    sameSite?: 'Strict' | 'Lax' | 'None';
    httpOnly: boolean;
    secure: boolean;
  }[];
}> {
  // Get the Convex site URL for Better Auth HTTP endpoints (port 3211)
  const convexSiteUrl =
    process.env.E2E_CONVEX_SITE_URL ||
    process.env.CONVEX_SITE_URL ||
    'http://127.0.0.1:3211';

  // Frontend URL for CORS Origin header. In E2E/dev runs SITE_URL is
  // always set by scripts/lib/shared.ts to the harness's frontend port
  // (4201). In the rare case SITE_URL is unset, resolveSiteUrl() falls
  // back to the localhost:4200 default — that path should not fire in CI.
  const frontendUrl = resolveSiteUrl();
  let betterAuthUserId: string | undefined;
  let authEmailVerified = false;

  // 1. Try to sign up first (creates user in Better Auth)
  // With email verification enabled, sign-up doesn't return tokens
  const signUpResult = await signUpBetterAuthUserWithRetry({
    convexSiteUrl,
    frontendUrl,
    email,
    password,
    displayName,
  });

  const signUpResponseUserId = getBetterAuthUserIdFromResponseBody(
    signUpResult.body,
  );
  if (signUpResponseUserId !== undefined) {
    const rawUser =
      typeof signUpResult.body === 'object' && signUpResult.body !== null
        ? (signUpResult.body as Record<string, unknown>)['user']
        : null;
    if (typeof rawUser === 'object' && rawUser !== null) {
      authEmailVerified =
        (rawUser as Record<string, unknown>)['emailVerified'] === true;
    }
  }

  if (!signUpResult.ok) {
    logger.warn('testing_functions', '[seedUserAndGetTokens] Sign-up failed', {
      email,
      status: signUpResult.status,
      responseBody: signUpResult.responseBody,
    });
  }

  // 2. Verify Better Auth account by default (required since requireEmailVerification: true).
  // Pass verifyBetterAuth: false to skip (e.g. for testing the verification gate).
  //
  // Inline the BA verification instead of delegating to verifyAccountAndUser mutation.
  // When a mutation calls ctx.runQuery(component), both share a 1s execution budget.
  // Under shard load (3+ parallel Playwright processes), the component query alone
  // exceeds 1s. By calling the component query/mutation directly from this action,
  // each gets its own execution budget.
  if (verifyBetterAuth !== false) {
    // Verify app user table
    await ctx.runMutation(
      internal.testing.users._verifyAccountAndUserInternal,
      {
        email,
      },
    );
  }

  // Better Auth 1.7 returns HTTP 200 with a synthetic random user.id when
  // /sign-up/email hits an existing account, so always prefer the real
  // Better Auth adapter record over the signup response body.
  const authUser = await findBetterAuthUserByEmailWithRetry(ctx, email);
  const resolvedAuthUserId = getBetterAuthRecordId(authUser);

  if (typeof resolvedAuthUserId === 'string') {
    betterAuthUserId = resolvedAuthUserId;
    if (verifyBetterAuth !== false) {
      await adapterUpdateOne(ctx, {
        model: 'user',
        where: [{field: '_id', operator: 'eq', value: resolvedAuthUserId}],
        update: {
          emailVerified: true,
          updatedAt: Date.now(),
        },
      });
      authEmailVerified = true;
    } else {
      authEmailVerified = authUser?.['emailVerified'] === true;
    }
  } else {
    betterAuthUserId = signUpResponseUserId;
  }

  if (
    betterAuthUserId === undefined &&
    !signUpResult.ok &&
    shouldRetryBetterAuthSignUp(signUpResult.status)
  ) {
    throw new Error(
      `Better Auth sign-up failed after retry: ${signUpResult.status} ${signUpResult.responseBody}`,
    );
  }

  // Return the canonical app user linked to the Better Auth identity so
  // test fixtures attach tickets and roles to the same user the browser
  // will resolve after login.
  let userId: Id<'users'>;
  if (betterAuthUserId !== undefined && authEmailVerified) {
    const syncResult: {userId: Id<'users'>} = await ctx.runMutation(
      internal.auth.sync.syncUser,
      {
        betterAuthUserId,
        email: email.trim().toLowerCase(),
        name: displayName,
        authEmailVerified,
      },
    );
    userId = syncResult.userId;
  } else {
    // Fallback for unverified test users (syncUser intentionally rejects
    // unverified identities) and unexpected Better Auth adapter failures.
    const existingUser = await ctx.runQuery(
      internal.testing.users._getByEmailInternal,
      {email},
    );

    if (!existingUser) {
      userId = (await ctx.runMutation(
        internal.testing.users._createUserDirectlyInternal,
        {
          email,
          name: displayName,
          ...(betterAuthUserId !== undefined
            ? {betterAuthUserId, authEmailVerified}
            : {}),
        },
      )) as Id<'users'>;
    } else {
      userId = existingUser._id;
    }
  }

  // Most E2E tests only need a seeded identity, not auth tokens/cookies.
  // Avoiding the extra sign-in request significantly reduces Better Auth adapter load.
  if (!includeAuthArtifacts) {
    logger.warn(
      'testing_functions',
      '[seedUserAndGetTokens] Returning empty auth artifacts. Pass includeAuthArtifacts=true if tokens/cookies are needed',
      {email},
    );
    return {
      token: '',
      refreshToken: '',
      userId,
      email,
      cookies: [],
    };
  }

  // 4. Optional legacy path: sign in and exchange the session for a Convex JWT.
  // Since @convex-dev/better-auth 0.13, /sign-in/email expires any previous
  // convex_jwt cookie instead of minting a new one; /convex/token issues it.
  const signInResponse = await fetch(
    `${convexSiteUrl}/api/auth/sign-in/email`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: frontendUrl,
      },
      body: JSON.stringify({email, password}),
    },
  );

  if (!signInResponse.ok) {
    const errorText = await signInResponse.text();
    throw new Error(`Sign-in failed: ${signInResponse.status} ${errorText}`);
  }

  const parsedCookies = new Map<string, CookieAttributes>();
  const collectSetCookies = (response: Response) => {
    const headers =
      typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : [];
    const fallback =
      headers.length === 0 ? response.headers.get('set-cookie') : null;
    const rawHeaders = fallback ? [fallback] : headers;
    for (const header of rawHeaders) {
      for (const [name, attrs] of parseSetCookieHeader(header)) {
        const isExpired =
          (typeof attrs['max-age'] === 'number' && attrs['max-age'] <= 0) ||
          attrs.value === '' ||
          (attrs.expires instanceof Date &&
            attrs.expires.getTime() <= Date.now());
        if (isExpired) {
          parsedCookies.delete(name);
        } else {
          parsedCookies.set(name, attrs);
        }
      }
    }
  };

  collectSetCookies(signInResponse);

  const sessionCookieHeader = [...parsedCookies.entries()]
    .map(([name, attrs]) => `${name}=${attrs.value}`)
    .join('; ');
  if (!sessionCookieHeader) {
    throw new Error('No session cookies returned from sign-in');
  }

  const tokenResponse = await fetch(`${convexSiteUrl}/api/auth/convex/token`, {
    method: 'GET',
    headers: {
      Origin: frontendUrl,
      Cookie: sessionCookieHeader,
    },
  });

  if (!tokenResponse.ok) {
    const errorText = await tokenResponse.text();
    throw new Error(
      `Convex token fetch failed: ${tokenResponse.status} ${errorText}`,
    );
  }

  collectSetCookies(tokenResponse);

  const tokenBody = (await tokenResponse.json().catch(() => null)) as {
    token?: unknown;
  } | null;
  const jwtCookieEntry = [...parsedCookies.entries()].find(([name]) =>
    /^(?:__Secure-)?better-auth\.convex_jwt$/.test(name),
  );
  const token =
    typeof tokenBody?.token === 'string' && tokenBody.token.length > 0
      ? tokenBody.token
      : jwtCookieEntry?.[1].value;
  if (!token) {
    throw new Error('No convex_jwt token returned from /api/auth/convex/token');
  }

  const normalizeSameSite = (
    value: CookieAttributes['samesite'],
  ): 'Strict' | 'Lax' | 'None' | undefined => {
    if (!value) return undefined;
    switch (value.toLowerCase()) {
      case 'strict':
        return 'Strict';
      case 'lax':
        return 'Lax';
      case 'none':
        return 'None';
      default:
        return undefined;
    }
  };

  const cookies: {
    name: string;
    value: string;
    domain: string;
    path: string;
    expires: number;
    sameSite?: 'Strict' | 'Lax' | 'None';
    httpOnly: boolean;
    secure: boolean;
  }[] = [...parsedCookies.entries()].map(([name, attrs]) => {
    const sameSite = normalizeSameSite(attrs.samesite);
    return {
      name,
      value: attrs.value,
      domain: '127.0.0.1',
      path: attrs.path ?? '/',
      expires: -1,
      ...(sameSite && {sameSite}),
      httpOnly: attrs.httponly === true,
      secure: attrs.secure === true,
    };
  });

  return {
    token,
    refreshToken: token,
    userId,
    email,
    cookies,
  };
}

/**
 * Seeds a user via Better Auth and returns JWT tokens for test authentication.
 * This function creates a user in Better Auth, signs them in, and returns
 * tokens that can be injected into localStorage for E2E tests.
 *
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const seedUserAndGetTokens = testingAction({
  args: seedUserAndGetTokensArgsValidator,
  returns: seedUserAndGetTokensResultValidator,
  handler: seedUserAndGetTokensImpl,
});
