import type {GenericCtx} from '@convex-dev/better-auth';
import type {BetterAuthPlugin} from 'better-auth';
import {createAuthMiddleware, getOAuthState} from 'better-auth/api';

import type {DataModel} from '../_generated/dataModel';
import {logger} from './logger';
import {getRequestMetadataSafe} from './request_metadata';

const REDEEMABLE_MS = 3 * 60 * 1000;

const attemptIdentifier = (oneTimeToken: string) =>
  `social-sign-in-attempt:${oneTimeToken}`;

/**
 * Eight hex characters, no longer: the log sanitizer redacts any run of ten
 * digits as a phone number, which would corrupt some longer IDs.
 */
async function shortHash(
  value: string | null | undefined,
): Promise<string | undefined> {
  if (!value) return undefined;
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest, 0, 4), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

/** The provider controls `error`, so only log values shaped like a code. */
function failureReason(response: Response, redirect: URL | null): string {
  // Better Auth appends its error after any the callback URL already had.
  const error = redirect?.searchParams.getAll('error').at(-1);
  if (error !== undefined) {
    return /^[A-Za-z0-9_-]{1,64}$/.test(error) ? error : 'unrecognized_error';
  }
  return redirect ? 'missing_one_time_token' : `http_${response.status}`;
}

/**
 * Logs the start and outcome of every social sign-in and account link. An
 * Axiom monitor parses these lines (docs/runbooks/observability.md), and
 * ignores a failed callback once the same browser has a `completed` line for
 * the same attempt. A wrong `completed` therefore hides a real failure.
 *
 * A sign-in counts as completed when the browser redeems its one-time token,
 * not when the callback succeeds. A browser can load the callback twice, use
 * up the state on the first load, and show the user only the second, failed
 * one. The attempt ID is stored beside the token to reach that later request.
 *
 * A link has no token and is finished once the callback saves the account.
 *
 * Create one instance per request: it carries the callback from `onRequest`
 * to `onResponse`, which also sees the errors that skip `hooks.after`.
 */
export const socialSignInLogPlugin = (
  convexCtx: GenericCtx<DataModel>,
): BetterAuthPlugin => {
  let callback: {state: string | null; linkCallbackURL?: string} | undefined;

  async function log(
    outcome: 'started' | 'completed' | 'failed',
    attempt: string | undefined,
    reason?: string,
  ): Promise<void> {
    // Links start in a mutation, which has no request headers to read.
    const {userAgent} =
      'runMutation' in convexCtx
        ? await getRequestMetadataSafe(convexCtx)
        : {userAgent: null};
    const browser = await shortHash(userAgent);
    logger.info(
      'social-sign-in',
      [
        outcome,
        ...(attempt ? [`attempt=${attempt}`] : []),
        ...(browser ? [`browser=${browser}`] : []),
        ...(reason ? [`reason=${reason}`] : []),
      ].join(' '),
    );
  }

  /** Logging must never break a sign-in. The error may quote a token. */
  async function neverThrow(run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch {
      logger.warn('social-sign-in', 'could not record an outcome');
    }
  }

  return {
    id: 'social-sign-in-log',
    onRequest: (request) =>
      neverThrow(async () => {
        const url = new URL(request.url);
        // Better Auth turns a POST callback into a redirect to the GET one.
        if (request.method === 'GET' && url.pathname.includes('/callback/')) {
          callback = {state: url.searchParams.get('state')};
        }
      }),
    onResponse: (response, ctx) =>
      neverThrow(async () => {
        if (!callback) return;
        const attempt = await shortHash(callback.state);
        const location = response.headers.get('location');
        if (location && location === callback.linkCallbackURL) {
          await log('completed', attempt);
          return;
        }

        const redirect = location ? new URL(location, ctx.baseURL) : null;
        const oneTimeToken = redirect?.searchParams.get('ott');
        if (oneTimeToken && attempt && !redirect?.searchParams.has('error')) {
          await ctx.internalAdapter.createVerificationValue({
            identifier: attemptIdentifier(oneTimeToken),
            value: attempt,
            expiresAt: new Date(Date.now() + REDEEMABLE_MS),
          });
          return;
        }
        await log('failed', attempt, failureReason(response, redirect));
      }),
    hooks: {
      after: [
        {
          matcher: (ctx) =>
            ctx.path === '/sign-in/social' || ctx.path === '/link-social',
          handler: createAuthMiddleware((ctx) =>
            neverThrow(async () => {
              const returned: unknown = ctx.context.returned;
              if (
                typeof returned !== 'object' ||
                returned === null ||
                !('url' in returned) ||
                typeof returned.url !== 'string' ||
                !returned.url
              ) {
                return;
              }
              const state = new URL(returned.url).searchParams.get('state');
              await log('started', await shortHash(state));
            }),
          ),
        },
        {
          matcher: (ctx) => ctx.path?.startsWith('/callback/') ?? false,
          handler: createAuthMiddleware(() =>
            neverThrow(async () => {
              const oauthState = await getOAuthState();
              if (callback && oauthState?.link) {
                callback.linkCallbackURL = oauthState.callbackURL;
              }
            }),
          ),
        },
        {
          matcher: (ctx) => ctx.path === '/cross-domain/one-time-token/verify',
          handler: createAuthMiddleware((ctx) =>
            neverThrow(async () => {
              if (!ctx.context.newSession) return;
              // Email verification redeems here too, without an attempt.
              const attempt =
                await ctx.context.internalAdapter.consumeVerificationValue(
                  attemptIdentifier(ctx.body.token),
                );
              if (attempt) await log('completed', attempt.value);
            }),
          ),
        },
      ],
    },
  };
};
