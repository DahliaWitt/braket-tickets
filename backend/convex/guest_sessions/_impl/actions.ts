'use node';

import type {ActionCtx} from '../../_generated/server';
import type {Id} from '../../_generated/dataModel';
import {internal} from '../../_generated/api';
import {logger} from '../../lib/logger';
import {rateLimiter} from '../../lib/rate_limits';
import {
  MAX_EMAIL_LENGTH,
  normalizeEmail,
  validateEmail,
  validateStringLength,
} from '../../lib/validation';
import {guestCheckoutResumeTemplate} from '../../email/templates';
import {sendEmailDeliveryNow} from '../../lib/email_delivery_wrapper';
import {resolveSiteUrl} from '../../lib/site_url';
import {generateBearerToken} from '../../lib/token_digests';

type InitiateGuestSessionArgs = {
  email: string;
  eventId?: Id<'events'>;
  existingSessionToken?: string;
  magicLinkToken?: string;
};

type InitiateGuestSessionResult = {
  sessionToken: string;
};

async function sendSessionResumeEmail(
  ctx: ActionCtx,
  args: {
    email: string;
    eventId?: Id<'events'>;
    magicLinkToken?: string;
  },
  existingSessionToken: string,
): Promise<boolean> {
  let resumeEmailSent = false;

  try {
    const siteUrl = resolveSiteUrl();
    const resumeUrl = new URL(
      args.eventId ? `/events/${args.eventId}` : '/',
      siteUrl,
    );
    resumeUrl.searchParams.set('buy', 'true');
    resumeUrl.searchParams.set('resumeGuestEmail', args.email);
    resumeUrl.searchParams.set('resumeGuestSessionToken', existingSessionToken);
    if (args.magicLinkToken) {
      resumeUrl.searchParams.set('token', args.magicLinkToken);
    }

    const event = args.eventId
      ? await ctx.runQuery(internal.events.management.getInternal, {
          id: args.eventId,
        })
      : null;
    const {subject, html} = guestCheckoutResumeTemplate({
      email: args.email,
      resumeUrl: resumeUrl.toString(),
      eventTitle: event?.title,
    });

    await sendEmailDeliveryNow(
      ctx,
      {
        to: args.email,
        subject,
        html,
      },
      {
        source: 'auth',
        sourceId: 'guest-session-resume',
        recipient: args.email,
        critical: true,
      },
    );
    resumeEmailSent = true;
  } catch (error) {
    logger.error(
      'guest_sessions_actions',
      '[INITIATE] Failed to send guest checkout resume email',
      error,
    );
  }

  return resumeEmailSent;
}

/**
 * Best-effort courtesy email: if another of this email's active sessions holds
 * a live open order for the event, email a link that resumes that session.
 * Never throws; checkout continues on the freshly minted session either way.
 */
async function sendCourtesyResumeEmail(
  ctx: ActionCtx,
  args: {
    email: string;
    eventId: Id<'events'>;
    magicLinkToken?: string;
  },
): Promise<void> {
  try {
    const target = await ctx.runQuery(
      internal.guest_sessions.core.getResumeTargetByEmail,
      {email: args.email, now: Date.now(), eventId: args.eventId},
    );
    if (!target || target.convertedToUserId) return;

    // Check both per-address limits without consuming them; they are charged
    // only after an email actually goes out.
    const [shortWindow, daily] = await Promise.all([
      rateLimiter.check(ctx, 'guestSessionResumeEmail', {key: args.email}),
      rateLimiter.check(ctx, 'guestSessionResumeEmailDaily', {
        key: args.email,
      }),
    ]);
    if (!shortWindow.ok || !daily.ok) return;

    const resumeSessionToken = generateBearerToken();
    const preparation = await ctx.runMutation(
      internal.guest_sessions.core.prepareResumeSessionToken,
      {sessionId: target._id, sessionToken: resumeSessionToken},
    );
    if (preparation.status !== 'prepared') return;

    const sent = await sendSessionResumeEmail(ctx, args, resumeSessionToken);
    if (sent) {
      await Promise.all([
        rateLimiter.limit(ctx, 'guestSessionResumeEmail', {
          key: args.email,
          throws: false,
        }),
        rateLimiter.limit(ctx, 'guestSessionResumeEmailDaily', {
          key: args.email,
          throws: false,
        }),
      ]);
      return;
    }

    // The new link never reached the buyer: put back the link from any
    // earlier resume email instead of leaving the session with none.
    await ctx.runMutation(
      internal.guest_sessions.core.clearResumeSessionToken,
      {
        sessionId: target._id,
        sessionToken: resumeSessionToken,
        ...(preparation.previousPendingDigest !== undefined
          ? {restorePendingDigest: preparation.previousPendingDigest}
          : {}),
        ...(preparation.previousPendingPrefix !== undefined
          ? {restorePendingPrefix: preparation.previousPendingPrefix}
          : {}),
      },
    );
  } catch (error) {
    logger.error(
      'guest_sessions_actions',
      '[INITIATE] Courtesy resume email step failed',
      error,
    );
  }
}

export async function initiateGuestSessionHandler(
  ctx: ActionCtx,
  args: InitiateGuestSessionArgs,
): Promise<InitiateGuestSessionResult> {
  const email = normalizeEmail(args.email);

  validateStringLength(email, 'Email', MAX_EMAIL_LENGTH);
  validateEmail(email, 'Email');

  const resumableSessionFromToken = args.existingSessionToken
    ? await ctx.runQuery(internal.guest_sessions.core.getBySessionToken, {
        sessionToken: args.existingSessionToken,
        now: Date.now(),
      })
    : null;
  const hasValidExistingSessionToken =
    !!resumableSessionFromToken &&
    resumableSessionFromToken.email === email &&
    !resumableSessionFromToken.convertedToUserId;

  if (!hasValidExistingSessionToken) {
    // Rate-limit only tokenless entries: a caller presenting a valid session
    // token already holds the session credential, and re-entry with it is a
    // cheap reuse (no new session, no email). Tokenless entries mint sessions
    // and can trigger a courtesy email to the address, so they stay limited.
    await rateLimiter.limit(ctx, 'initiateGuestSession', {
      key: email,
      throws: true,
    });
  }

  // Mint (or reuse) first: initiate validates the magic link, so a rejected
  // entry never sends mail or touches another session's resume link.
  const sessionToken = generateBearerToken();
  const result = await ctx.runMutation(internal.guest_sessions.core.initiate, {
    email,
    existingSessionToken: args.existingSessionToken,
    magicLinkToken: args.magicLinkToken,
    sessionToken,
    // Tokenless entries were charged above; token-holding entries were not,
    // so initiate charges the limit itself if it ends up minting.
    mintRateLimitApplied: !hasValidExistingSessionToken,
  });

  // A tokenless entry likely means the buyer has an in-flight checkout in
  // another browser context (e.g. Instagram's in-app browser vs Safari). The
  // resume link points at the event, so it is only offered with one. On
  // success the resume token stays PENDING: session lookup accepts it and
  // core.initiate promotes it on first use. Promoting here would rotate the
  // other session's live credential, and this path needs no proof of
  // possession.
  if (!hasValidExistingSessionToken && args.eventId) {
    await sendCourtesyResumeEmail(ctx, {
      email,
      eventId: args.eventId,
      ...(args.magicLinkToken !== undefined
        ? {magicLinkToken: args.magicLinkToken}
        : {}),
    });
  }

  return result;
}
