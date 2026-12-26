'use node';

import {v} from 'convex/values';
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
};

interface SeedUserAndGetTokensArgs {
  email: string;
  password: string;
  name: string;
  verifyBetterAuth?: boolean;
}

export async function seedUserAndGetTokensImpl(
  ctx: ActionCtx,
  {
    email,
    password,
    name: displayName,
    verifyBetterAuth,
  }: SeedUserAndGetTokensArgs,
): Promise<{userId: Id<'users'>; email: string}> {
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

  return {userId, email};
}

/**
 * Creates a user via Better Auth sign-up, verifies them by default, and returns
 * the linked app user's id and email. It does not sign the user in.
 *
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const seedUserAndGetTokens = testingAction({
  args: seedUserAndGetTokensArgsValidator,
  returns: seedUserAndGetTokensResultValidator,
  handler: seedUserAndGetTokensImpl,
});
