/**
 * Guest session internal queries and mutations for checkout without an account.
 *
 * Guest sessions are created via initiateGuestSession (action) and have
 * a 24h hard expiry + 2h sliding inactivity window. No email verification
 * required — the session token is the credential.
 *
 * One email may hold multiple concurrent sessions: each tokenless re-entry
 * (new device/browser) mints a fresh session rather than gating on the old
 * one. Cross-session invariants are enforced per email where they matter:
 * ticket limits (lib/orders/open.ts) and magic-link redemption dedup
 * (lib/guest_sessions/lifecycle.ts).
 *
 * Architecture:
 * - This file: internal queries/mutations for DB operations (V8 runtime).
 * - guest_sessions_actions.ts: public actions (Node.js runtime).
 * - Rate limiting prevents abuse of session initiation.
 */

import {v} from 'convex/values';
import type {Doc, Id} from '../_generated/dataModel';
import {
  internalAction,
  internalMutation,
  internalQuery,
} from '../_generated/server';
import {loadFirstMagicLinkByToken} from '../lib/indexed_loaders';
import {
  attachMagicLinkTrustToGuestSession,
  cleanupExpiredGuestSessions,
  createGuestSession,
  getActiveGuestSession,
  hasEmailRedeemedMagicLink,
  isGuestSessionActive,
  loadUnretiredGuestSessionsByEmail,
  retireGuestSessionDoc,
  updateGuestSessionLastActive,
} from '../lib/guest_sessions/lifecycle';
import {
  evaluateMagicLinkState,
  validateMagicLinkToken,
} from '../lib/magic_links/validation';
import {
  getUnmigratedGuestSessionsByEmail,
  migrateGuestSessionsForUser,
  migrateOneGuestSessionToUser,
} from '../lib/guest_sessions/migration';
import {guestSessionDocValidator} from '../lib/guest_sessions/validators';
import {rateLimiter} from '../lib/rate_limits';
import {throwAppError} from '../lib/errors';
import {digestBearerToken, tokenPrefix} from '../lib/token_digests';

function getMagicLinkErrorMessage(error: string | undefined): string {
  switch (error) {
    case 'paused':
      return 'This magic link is paused';
    case 'disabled':
      return 'This magic link is disabled';
    case 'expired':
      return 'This magic link has expired';
    case 'maxed':
      return 'This magic link has reached its redemption limit';
    default:
      return 'This magic link is invalid';
  }
}

/**
 * Best courtesy-resume target among an email's active sessions.
 *
 * With multiple concurrent sessions per email, the newest one may be an empty
 * just-minted session while an older one holds the buyer's in-flight
 * checkout. Only a session holding a live (unexpired) open order is a target;
 * among several, the most recently active wins. Returns null when no session
 * has anything to resume.
 *
 * Only open orders for `eventId` qualify — the
 * resume link points at that event, so a session whose open cart belongs to a
 * different event is not a meaningful target and would send the buyer to a
 * page with nothing to resume.
 */
export const getResumeTargetByEmail = internalQuery({
  args: {
    email: v.string(),
    now: v.number(),
    eventId: v.id('events'),
  },
  returns: v.union(guestSessionDocValidator, v.null()),
  handler: async (ctx, args) => {
    const sessions = await loadUnretiredGuestSessionsByEmail(ctx, args.email);
    const activeSessions = sessions.filter((session) =>
      isGuestSessionActive(session, args.now),
    );
    if (activeSessions.length === 0) return null;

    const lastTouched = (session: (typeof activeSessions)[number]): number =>
      session.lastActiveAt ?? session._creationTime;
    const isLiveOpenOrder = (order: Doc<'ticket_orders'>): boolean =>
      order.state === 'open' && order.expiresAt > args.now;

    // Only a session holding a live (unexpired) open order has anything to
    // resume. An empty session is not a target: the fresh session minted for
    // this device serves the buyer equally well, and mailing a resume link for
    // an empty session would let anyone trigger mail to any address that has
    // an active guest session.
    let target: (typeof activeSessions)[number] | null = null;
    for (const session of activeSessions) {
      // Fully indexed on [guestSessionId, eventId, state].
      const orders = await ctx.db
        .query('ticket_orders')
        .withIndex('by_owner_guest_event_state', (q) =>
          q
            .eq('guestSessionId', session._id)
            .eq('eventId', args.eventId)
            .eq('state', 'open'),
        )
        .take(20);
      if (!orders.some(isLiveOpenOrder)) continue;
      if (target === null || lastTouched(session) > lastTouched(target)) {
        target = session;
      }
    }

    return target;
  },
});

export const getBySessionToken = internalQuery({
  args: {sessionToken: v.string(), now: v.number()},
  returns: v.union(guestSessionDocValidator, v.null()),
  handler: async (ctx, args) => {
    return await getActiveGuestSession(ctx, args.sessionToken, args.now);
  },
});

export const initiate = internalMutation({
  args: {
    email: v.string(),
    existingSessionToken: v.optional(v.string()),
    magicLinkToken: v.optional(v.string()),
    sessionToken: v.string(),
    /**
     * True when the calling action already charged the `initiateGuestSession`
     * limit for this entry. The action skips the limit for callers holding a
     * valid session token; if that token stops being reusable before this
     * mutation runs, minting must still be limited, so the limit is charged
     * here unless the action says it already was.
     */
    mintRateLimitApplied: v.optional(v.boolean()),
  },
  returns: v.object({
    sessionToken: v.string(),
  }),
  handler: async (ctx, args) => {
    const now = Date.now();
    const email = args.email.toLowerCase();

    let magicLinkId: Id<'magic_links'> | undefined;

    if (args.magicLinkToken) {
      const link = await loadFirstMagicLinkByToken(ctx.db, args.magicLinkToken);
      const evaluation = await evaluateMagicLinkState(ctx.db, link, now);
      if (evaluation.valid) {
        magicLinkId = evaluation.link._id;
      } else if (
        evaluation.error === 'maxed' &&
        link &&
        (await hasEmailRedeemedMagicLink(ctx.db, link._id, email))
      ) {
        // The redemption cap is already accounted for by this email's earlier
        // redemption, and createGuestSession will not burn another. A buyer's
        // own redemption must never lock them out of re-entering their email
        // on a new device via the same link. Guest emails are unverified, so
        // anyone holding this link's token and a redeemer's email can enter
        // too; the link token stays the access secret (docs/cujs.md).
        magicLinkId = link._id;
      } else {
        const validation = await validateMagicLinkToken(ctx.db, {
          token: args.magicLinkToken,
          now,
        });
        throwAppError(
          'INVALID_MAGIC_LINK',
          getMagicLinkErrorMessage(validation.error),
        );
      }
    }

    if (args.existingSessionToken) {
      const existingByToken = await getActiveGuestSession(
        ctx,
        args.existingSessionToken,
        now,
      );

      if (
        existingByToken &&
        existingByToken.email === email &&
        !existingByToken.convertedToUserId
      ) {
        const existingSessionTokenDigest = await digestBearerToken(
          'guest_session',
          args.existingSessionToken,
        );
        if (!existingByToken.sessionTokenDigest) {
          await ctx.db.patch('guest_sessions', existingByToken._id, {
            sessionTokenDigest: existingSessionTokenDigest,
            sessionTokenPrefix: tokenPrefix(args.existingSessionToken),
            sessionToken: undefined,
          });
        } else if (
          existingByToken.pendingSessionTokenDigest ===
          existingSessionTokenDigest
        ) {
          await ctx.db.patch('guest_sessions', existingByToken._id, {
            sessionTokenDigest: existingSessionTokenDigest,
            sessionTokenPrefix: tokenPrefix(args.existingSessionToken),
            pendingSessionTokenDigest: undefined,
            pendingSessionTokenPrefix: undefined,
            sessionToken: undefined,
          });
        }
        await updateGuestSessionLastActive(ctx, existingByToken._id);
        if (magicLinkId) {
          await attachMagicLinkTrustToGuestSession(
            ctx,
            existingByToken._id,
            magicLinkId,
          );
        }
        return {sessionToken: args.existingSessionToken};
      }
    }

    // A concurrent active session for this email is allowed: re-entering an
    // email from a new device or browser mints a fresh session instead of
    // hard-stopping checkout. Cross-session invariants are enforced where they
    // matter: per-email ticket limits (lib/orders/open.ts) and magic-link
    // redemption dedup (lib/guest_sessions/lifecycle.ts). Active sessions stay
    // untouched (another device may be mid-checkout); only inactive unretired
    // rows are retired here as hygiene, and the cleanup cron handles the rest.
    if (args.mintRateLimitApplied !== true) {
      await rateLimiter.limit(ctx, 'initiateGuestSession', {
        key: email,
        throws: true,
      });
    }

    const unretiredSessions = await loadUnretiredGuestSessionsByEmail(
      ctx,
      email,
    );
    await Promise.all(
      unretiredSessions
        .filter((session) => !isGuestSessionActive(session, now))
        .map((session) => retireGuestSessionDoc(ctx, session, now)),
    );

    await createGuestSession(ctx, {
      email,
      ...(magicLinkId ? {magicLinkId} : {}),
      sessionToken: args.sessionToken,
    });

    return {sessionToken: args.sessionToken};
  },
});

export const rotateSessionToken = internalMutation({
  args: {sessionId: v.id('guest_sessions'), sessionToken: v.string()},
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const session = await ctx.db.get('guest_sessions', args.sessionId);
    if (!session || !isGuestSessionActive(session, now)) {
      return null;
    }

    await ctx.db.patch('guest_sessions', args.sessionId, {
      sessionTokenDigest: await digestBearerToken(
        'guest_session',
        args.sessionToken,
      ),
      sessionTokenPrefix: tokenPrefix(args.sessionToken),
      sessionToken: undefined,
      lastActiveAt: now,
    });
    return null;
  },
});

export const prepareResumeSessionToken = internalMutation({
  args: {sessionId: v.id('guest_sessions'), sessionToken: v.string()},
  returns: v.union(
    v.object({
      status: v.literal('prepared'),
      previousPendingDigest: v.optional(v.string()),
      previousPendingPrefix: v.optional(v.string()),
    }),
    v.object({status: v.literal('missing')}),
  ),
  handler: async (ctx, args) => {
    const now = Date.now();
    const session = await ctx.db.get('guest_sessions', args.sessionId);
    if (!session || !isGuestSessionActive(session, now)) {
      return {status: 'missing' as const};
    }
    // Replace any earlier pending token: a buyer who lost or ignored the first
    // resume email gets a working link in the next one. The previous digest is
    // returned so the caller can restore that link if the new email fails.
    await ctx.db.patch('guest_sessions', args.sessionId, {
      pendingSessionTokenDigest: await digestBearerToken(
        'guest_session',
        args.sessionToken,
      ),
      pendingSessionTokenPrefix: tokenPrefix(args.sessionToken),
    });
    return {
      status: 'prepared' as const,
      ...(session.pendingSessionTokenDigest !== undefined
        ? {previousPendingDigest: session.pendingSessionTokenDigest}
        : {}),
      ...(session.pendingSessionTokenPrefix !== undefined
        ? {previousPendingPrefix: session.pendingSessionTokenPrefix}
        : {}),
    };
  },
});

export const clearResumeSessionToken = internalMutation({
  args: {
    sessionId: v.id('guest_sessions'),
    sessionToken: v.string(),
    /**
     * The pending token this one replaced (from prepareResumeSessionToken).
     * Restored instead of clearing, so a failed send does not kill the link
     * from an earlier, successfully delivered resume email.
     */
    restorePendingDigest: v.optional(v.string()),
    restorePendingPrefix: v.optional(v.string()),
  },
  returns: v.object({
    status: v.union(
      v.literal('cleared'),
      v.literal('inactive'),
      v.literal('skipped'),
    ),
  }),
  handler: async (ctx, args) => {
    const now = Date.now();
    const session = await ctx.db.get('guest_sessions', args.sessionId);
    if (!session) return {status: 'inactive' as const};

    const tokenDigest = await digestBearerToken(
      'guest_session',
      args.sessionToken,
    );
    const matchesPending = session.pendingSessionTokenDigest === tokenDigest;
    if (matchesPending) {
      await ctx.db.patch('guest_sessions', args.sessionId, {
        pendingSessionTokenDigest: args.restorePendingDigest,
        pendingSessionTokenPrefix: args.restorePendingPrefix,
      });
    }

    if (!isGuestSessionActive(session, now)) {
      return {status: 'inactive' as const};
    }

    return {
      status: matchesPending ? ('cleared' as const) : ('skipped' as const),
    };
  },
});

export const getById = internalQuery({
  args: {sessionId: v.id('guest_sessions')},
  returns: v.union(guestSessionDocValidator, v.null()),
  handler: async (ctx, args) => {
    return await ctx.db.get('guest_sessions', args.sessionId);
  },
});

export const updateLastActive = internalMutation({
  args: {
    sessionId: v.id('guest_sessions'),
    sessionToken: v.optional(v.string()),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    return await updateGuestSessionLastActive(
      ctx,
      args.sessionId,
      args.sessionToken,
    );
  },
});

/**
 * Retire expired guest sessions.
 * Runs as a cron job. Unreferenced sessions past their 24h expiresAt are
 * deleted; sessions referenced by tickets, orders, or magic-link redemptions
 * are retired in place (retiredAt set, credentials cleared) so ownership and
 * contact records remain intact. Converted sessions are preserved as-is.
 */
export const cleanupExpiredSessions = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    return await cleanupExpiredGuestSessions(ctx);
  },
});

export const getUnmigratedByEmail = internalQuery({
  args: {email: v.string()},
  returns: v.array(guestSessionDocValidator),
  handler: async (ctx, args) => {
    return await getUnmigratedGuestSessionsByEmail(ctx, args.email);
  },
});

/**
 * Migrate a single guest session's data to a real user account.
 *
 * Transfers tickets, payments, and magic_link_redemption_log rows from the guest
 * session to the user. Community access continues to come from the migrated
 * redemption/application records rather than a user-level trust flag.
 *
 * Idempotent: skips silently if the session is already converted.
 */
export const migrateOneSession = internalMutation({
  args: {
    sessionId: v.id('guest_sessions'),
    userId: v.id('users'),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await migrateOneGuestSessionToUser(ctx, args);
    return null;
  },
});

/**
 * Background action to migrate all unmigrated guest sessions for an email
 * to a real user account. Processes sessions one at a time to avoid OCC
 * contention when multiple sessions exist.
 *
 * Triggered by syncUser via ctx.scheduler.runAfter(0, ...).
 */
export const migrateGuestToUser = internalAction({
  args: {
    email: v.string(),
    userId: v.id('users'),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await migrateGuestSessionsForUser(ctx, args);
    return null;
  },
});
