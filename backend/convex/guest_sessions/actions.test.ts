import {describe, expect, it, vi} from 'vitest';
import {getFunctionName, type FunctionReference} from 'convex/server';
import {convexTest} from '../setup.testing';
import {api, internal} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import type {ActionCtx} from '../_generated/server';
import {initiateGuestSessionHandler} from './_impl/actions';

describe('guest_sessions_actions.initiateGuestSession', () => {
  it('reuses an active session when the caller presents the existing session token', async () => {
    const t = convexTest();
    const email = 'reuse-guest@example.com';
    const existingSessionToken = 'existing-reuse-session-token';
    const adminId = (await t.mutation(api.testing.users.createUserDirectly, {
      email: 'reuse-admin@test.com',
      name: 'Reuse Admin',
    })) as Id<'users'>;
    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Reuse Guest Org',
      },
    )) as Id<'organizers'>;

    const {linkId} = await t.mutation(api.testing.magic_links.seedMagicLink, {
      createdBy: adminId,
      organizerId,
      token: 'reuse-guest-magic-link',
      status: 'active',
    });

    const sessionId = await t.mutation(
      api.testing.guest_sessions.seedGuestSession,
      {
        email,
        sessionToken: existingSessionToken,
      },
    );

    const result = await t.action(
      api.guest_sessions.actions.initiateGuestSession,
      {
        email,
        existingSessionToken,
        magicLinkToken: 'reuse-guest-magic-link',
      },
    );

    expect(result.sessionToken).toBe(existingSessionToken);

    const session = await t.run(async (ctx) => ctx.db.get(sessionId));
    expect(session?.magicLinkId).toBe(linkId);

    const redemptions = await t.run(async (ctx) =>
      ctx.db
        .query('magic_link_redemption_log')
        .withIndex('by_guestSession', (q) => q.eq('guestSessionId', sessionId))
        .collect(),
    );
    expect(redemptions).toHaveLength(1);
    expect(redemptions[0].magicLinkId).toBe(linkId);
    expect(redemptions[0].guestSessionId).toBe(sessionId);
    expect(redemptions[0].userId).toBeUndefined();
  });

  it('mints a fresh session for a tokenless re-entry and attaches the magic link to it', async () => {
    const t = convexTest();
    const email = 'reuse-guest@example.com';
    const existingSessionToken = 'existing-reuse-session-token';
    const adminId = (await t.mutation(api.testing.users.createUserDirectly, {
      email: 'reuse-admin@test.com',
      name: 'Reuse Admin',
    })) as Id<'users'>;
    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Reuse Guest Org',
      },
    )) as Id<'organizers'>;

    const {linkId} = await t.mutation(api.testing.magic_links.seedMagicLink, {
      createdBy: adminId,
      organizerId,
      token: 'reuse-guest-magic-link',
      status: 'active',
    });

    const sessionId = await t.mutation(
      api.testing.guest_sessions.seedGuestSession,
      {
        email,
        sessionToken: existingSessionToken,
      },
    );

    // No eventId and no open order, so no courtesy email is attempted here
    // (failed sends are covered in orders/core.test.ts). The broken site URL
    // only guards against an email path sneaking back into plain re-entry.
    const originalSiteUrl = process.env['SITE_URL'];
    process.env['SITE_URL'] = 'not-a-url';
    let freshSessionToken: string;
    try {
      const result = await t.action(
        api.guest_sessions.actions.initiateGuestSession,
        {
          email,
          magicLinkToken: 'reuse-guest-magic-link',
        },
      );
      freshSessionToken = result.sessionToken;
    } finally {
      if (originalSiteUrl === undefined) {
        delete process.env['SITE_URL'];
      } else {
        process.env['SITE_URL'] = originalSiteUrl;
      }
    }

    expect(freshSessionToken).toBeTruthy();
    expect(freshSessionToken).not.toBe(existingSessionToken);

    // Old session is untouched: primary token still valid, no leftover
    // pending resume token after the failed send, no magic link attached.
    const session = await t.run(async (ctx) => ctx.db.get(sessionId));
    expect(session?.sessionToken).toBeUndefined();
    expect(session?.sessionTokenDigest).toBeTruthy();
    expect(session?.pendingSessionTokenDigest).toBeUndefined();
    expect(session?.pendingSessionTokenPrefix).toBeUndefined();
    expect(session?.magicLinkId).toBeUndefined();

    const resumed = await t.action(
      api.guest_sessions.actions.initiateGuestSession,
      {
        email,
        existingSessionToken,
      },
    );
    expect(resumed.sessionToken).toBe(existingSessionToken);

    const sessions = await t.run(async (ctx) =>
      ctx.db
        .query('guest_sessions')
        .withIndex('by_email', (q) => q.eq('email', email))
        .collect(),
    );
    expect(sessions).toHaveLength(2);

    // The fresh session carries the magic link and its single redemption; the
    // old session gains neither.
    const oldSessionRedemptions = await t.run(async (ctx) =>
      ctx.db
        .query('magic_link_redemption_log')
        .withIndex('by_guestSession', (q) => q.eq('guestSessionId', sessionId))
        .collect(),
    );
    expect(oldSessionRedemptions).toHaveLength(0);

    const linkRedemptions = await t.run(async (ctx) =>
      ctx.db
        .query('magic_link_redemption_log')
        .withIndex('by_magicLink', (q) => q.eq('magicLinkId', linkId))
        .collect(),
    );
    expect(linkRedemptions).toHaveLength(1);
    const freshSession = sessions.find((s) => s._id !== sessionId);
    expect(linkRedemptions[0].guestSessionId).toBe(freshSession?._id);
    expect(freshSession?.magicLinkId).toBe(linkId);
  });

  it('burns at most one magic-link redemption per email across re-entries', async () => {
    const t = convexTest();
    const email = 'dedup-guest@example.com';
    const adminId = (await t.mutation(api.testing.users.createUserDirectly, {
      email: 'dedup-admin@test.com',
      name: 'Dedup Admin',
    })) as Id<'users'>;
    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Dedup Guest Org',
      },
    )) as Id<'organizers'>;

    const {linkId} = await t.mutation(api.testing.magic_links.seedMagicLink, {
      createdBy: adminId,
      organizerId,
      token: 'dedup-guest-magic-link',
      status: 'active',
      maxRedemptions: 2,
    });

    // Same buyer redeems the link, then re-enters their email from another
    // browser context. The second session must not burn a second redemption.
    await t.action(api.guest_sessions.actions.initiateGuestSession, {
      email,
      magicLinkToken: 'dedup-guest-magic-link',
    });
    await t.action(api.guest_sessions.actions.initiateGuestSession, {
      email,
      magicLinkToken: 'dedup-guest-magic-link',
    });

    const linkRedemptions = await t.run(async (ctx) =>
      ctx.db
        .query('magic_link_redemption_log')
        .withIndex('by_magicLink', (q) => q.eq('magicLinkId', linkId))
        .collect(),
    );
    expect(linkRedemptions).toHaveLength(1);

    const sessions = await t.run(async (ctx) =>
      ctx.db
        .query('guest_sessions')
        .withIndex('by_email', (q) => q.eq('email', email))
        .collect(),
    );
    expect(sessions).toHaveLength(2);
    // Both sessions still carry the magic link trust reference.
    for (const session of sessions) {
      expect(session.magicLinkId).toBe(linkId);
    }

    // A different email consumes the second (and final) redemption normally.
    await t.action(api.guest_sessions.actions.initiateGuestSession, {
      email: 'other-guest@example.com',
      magicLinkToken: 'dedup-guest-magic-link',
    });
    const allRedemptions = await t.run(async (ctx) =>
      ctx.db
        .query('magic_link_redemption_log')
        .withIndex('by_magicLink', (q) => q.eq('magicLinkId', linkId))
        .collect(),
    );
    expect(allRedemptions).toHaveLength(2);
  });

  it('does not reuse a session that is past the inactivity window', async () => {
    const t = convexTest();
    const email = 'guest@example.com';
    const staleToken = 'stale-session-token';
    const now = Date.now();

    await t.mutation(api.testing.guest_sessions.seedGuestSession, {
      email,
      sessionToken: staleToken,
      expiresAt: now + 24 * 60 * 60 * 1000,
      lastActiveAt: now - 3 * 60 * 60 * 1000,
    });

    const result = await t.action(
      api.guest_sessions.actions.initiateGuestSession,
      {
        email,
      },
    );

    expect(result.sessionToken).not.toBe(staleToken);

    const sessions = await t.run(async (ctx) =>
      ctx.db
        .query('guest_sessions')
        .withIndex('by_email', (q) => q.eq('email', email))
        .collect(),
    );
    expect(sessions).toHaveLength(1);
    expect(sessions[0].sessionToken).not.toBe(staleToken);
  });

  it('retires an inactive referenced session in place on replacement and allows checkout with the new session', async () => {
    const t = convexTest();
    vi.useFakeTimers();

    try {
      const email = 'replace-referenced@example.com';
      const staleToken = 'stale-referenced-token';
      const now = Date.now();

      const organizerId = await t.mutation(
        api.testing.communities.seedOrganizer,
        {
          name: 'Replace Referenced Org',
        },
      );
      const eventId = await t.mutation(api.testing.events.seedEvent, {
        title: 'Replace Referenced Event',
        date: '2099-01-01T00:00:00.000Z',
        price: 0,
        organizerId,
        totalTickets: 10,
        status: 'published',
        visibility: 'public',
      });

      const oldSessionId = await t.mutation(
        api.testing.guest_sessions.seedGuestSession,
        {
          email,
          sessionToken: staleToken,
          expiresAt: now + 24 * 60 * 60 * 1000,
        },
      );

      // Claim a ticket under the first session so it owns a ticket and order.
      const firstOrder = await t.mutation(
        api.orders.core.claimFreeTicketAsGuest,
        {
          sessionToken: staleToken,
          eventId,
          quantity: 1,
          tier: 'regular',
          termsAccepted: true,
          idempotencyKey: 'idem-replace-first-claim',
        },
      );
      expect(firstOrder.orderId).toBeDefined();

      // Advance past the 2h sliding inactivity window.
      vi.advanceTimersByTime(3 * 60 * 60 * 1000);

      // Replace the inactive session.
      const replaced = await t.action(
        api.guest_sessions.actions.initiateGuestSession,
        {email},
      );
      expect(replaced.sessionToken).not.toBe(staleToken);

      // Old session is preserved with retiredAt set and credentials wiped.
      const oldSession = await t.run(async (ctx) =>
        ctx.db.get('guest_sessions', oldSessionId),
      );
      expect(oldSession).not.toBeNull();
      expect(oldSession!.email).toBe(email);
      expect(oldSession!.retiredAt).toBeTypeOf('number');
      expect(oldSession!.sessionToken).toBeUndefined();
      expect(oldSession!.sessionTokenDigest).toBeUndefined();
      expect(oldSession!.sessionTokenPrefix).toBeUndefined();
      expect(oldSession!.pendingSessionTokenDigest).toBeUndefined();
      expect(oldSession!.pendingSessionTokenPrefix).toBeUndefined();

      // Old token can no longer authenticate checkout or order reads.
      await expect(
        t.mutation(api.orders.core.claimFreeTicketAsGuest, {
          sessionToken: staleToken,
          eventId,
          quantity: 1,
          tier: 'regular',
          termsAccepted: true,
          idempotencyKey: 'idem-replace-old-token-blocked',
        }),
      ).rejects.toThrow('Unauthenticated');

      await expect(
        t.query(api.orders.core.getCheckoutStatus, {
          orderId: firstOrder.orderId,
          sessionToken: staleToken,
        }),
      ).rejects.toThrow('Guest session is invalid or expired');

      // New replacement session can complete checkout cleanly.
      const secondOrder = await t.mutation(
        api.orders.core.claimFreeTicketAsGuest,
        {
          sessionToken: replaced.sessionToken,
          eventId,
          quantity: 1,
          tier: 'regular',
          termsAccepted: true,
          idempotencyKey: 'idem-replace-new-token-works',
        },
      );
      expect(secondOrder.orderId).toBeDefined();
      expect(secondOrder.orderId).not.toBe(firstOrder.orderId);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects binding a Stripe Checkout Session when the guest session was retired mid-checkout', async () => {
    const t = convexTest();
    vi.useFakeTimers();

    try {
      const now = Date.now();
      const organizerId = await t.mutation(
        api.testing.communities.seedOrganizer,
        {
          name: 'Paid Race Org',
          isPlatformOrganizer: true,
        },
      );
      const eventId = await t.mutation(api.testing.events.seedEvent, {
        title: 'Paid Race Event',
        date: '2099-01-01T00:00:00.000Z',
        price: 2500,
        organizerId,
        totalTickets: 10,
        status: 'published',
        visibility: 'public',
      });

      const sessionToken = 'paid-race-guest-token';
      const sessionId = await t.mutation(
        api.testing.guest_sessions.seedGuestSession,
        {
          email: 'paid-race@example.com',
          sessionToken,
          expiresAt: now + 60_000,
        },
      );

      const opened = await t.mutation(api.orders.core.openForGuest, {
        sessionToken,
        eventId,
        quantity: 1,
        tier: 'regular',
        totalAmount: 2500,
        termsAccepted: true,
      });

      // Expire and retire the guest session while checkout creation is in flight.
      vi.advanceTimersByTime(120_000);
      const cleaned = await t.mutation(
        internal.guest_sessions.core.cleanupExpiredSessions,
        {},
      );
      expect(cleaned).toBe(1);

      await expect(
        t.mutation(internal.orders.core.bindCheckoutSession, {
          orderId: opened.orderId,
          stripeCheckoutSessionId: 'cs_test_revoked_guest',
          callerGuestSessionId: sessionId,
          callerGuestSessionToken: sessionToken,
        }),
      ).rejects.toThrow('Guest session is invalid or expired');

      await expect(
        t.query(internal.orders.core.assertGuestCheckoutAccess, {
          orderId: opened.orderId,
          callerGuestSessionId: sessionId,
          callerGuestSessionToken: sessionToken,
          now: Date.now(),
        }),
      ).rejects.toThrow('Guest session is invalid or expired');

      const order = await t.run(async (ctx) =>
        ctx.db.get('ticket_orders', opened.orderId),
      );
      expect(order?.stripeCheckoutSessionId).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects updateLastActive when the presented token was rotated', async () => {
    const t = convexTest();
    const sessionId = await t.mutation(
      api.testing.guest_sessions.seedGuestSession,
      {
        email: 'rotated-last-active@example.com',
        sessionToken: 'original-last-active-token',
      },
    );

    await t.mutation(internal.guest_sessions.core.rotateSessionToken, {
      sessionId,
      sessionToken: 'rotated-last-active-token',
    });

    const staleAccepted = await t.mutation(
      internal.guest_sessions.core.updateLastActive,
      {
        sessionId,
        sessionToken: 'original-last-active-token',
      },
    );
    const currentAccepted = await t.mutation(
      internal.guest_sessions.core.updateLastActive,
      {
        sessionId,
        sessionToken: 'rotated-last-active-token',
      },
    );

    expect(staleAccepted).toBe(false);
    expect(currentAccepted).toBe(true);
  });

  it('mints a new session beside an older active one and a newer converted one', async () => {
    const t = convexTest();
    const email = 'reordered-email@example.com';
    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      email: 'prior-owner@example.com',
      name: 'Prior Owner',
    })) as Id<'users'>;

    // Older session is still active.
    const activeSessionId = await t.mutation(
      api.testing.guest_sessions.seedGuestSession,
      {
        email,
        sessionToken: 'older-active-token',
      },
    );
    // Newer session for the same email is already converted.
    await t.mutation(api.testing.guest_sessions.seedGuestSession, {
      email,
      sessionToken: 'newer-converted-token',
      convertedToUserId: userId,
    });

    // Re-entry on another device mints a concurrent session and leaves the
    // older active one (and its credential) alone.
    await expect(
      t.mutation(internal.guest_sessions.core.initiate, {
        email,
        sessionToken: 'second-device-token',
      }),
    ).resolves.toEqual({sessionToken: 'second-device-token'});
    const older = await t.query(
      internal.guest_sessions.core.getBySessionToken,
      {
        sessionToken: 'older-active-token',
        now: Date.now(),
      },
    );
    expect(older?._id).toBe(activeSessionId);
  });

  it('charges the mint rate limit in initiate unless the action already did', async () => {
    const t = convexTest();
    const email = 'mint-limit@example.com';
    // A token-holding entry skips the action's limit. If the token stops being
    // reusable before initiate runs, initiate mints a session and must charge
    // the limit itself (5 per email per hour).
    for (let i = 0; i < 5; i++) {
      await t.mutation(internal.guest_sessions.core.initiate, {
        email,
        existingSessionToken: `stale-token-${i}`,
        sessionToken: `minted-${i}`,
      });
    }
    await expect(
      t.mutation(internal.guest_sessions.core.initiate, {
        email,
        existingSessionToken: 'stale-token-5',
        sessionToken: 'minted-5',
      }),
    ).rejects.toThrow('RateLimited');

    // When the action already charged the limit, initiate does not charge it
    // a second time.
    await expect(
      t.mutation(internal.guest_sessions.core.initiate, {
        email,
        sessionToken: 'minted-after-action-limit',
        mintRateLimitApplied: true,
      }),
    ).resolves.toEqual({sessionToken: 'minted-after-action-limit'});
  });

  it('returns the minted session when the target retires mid-send or the resume email fails', async () => {
    const email = 'race-fallthrough@example.com';
    const existingSession = {
      _id: 'guest_session_1' as Id<'guest_sessions'>,
      _creationTime: Date.now(),
      email,
      expiresAt: Date.now() + 60_000,
    };

    const runCase = async (mode: 'missing_on_prepare' | 'send_fails') => {
      const prepare = getFunctionName(
        internal.guest_sessions.core.prepareResumeSessionToken,
      );
      const clear = getFunctionName(
        internal.guest_sessions.core.clearResumeSessionToken,
      );
      const initiate = getFunctionName(internal.guest_sessions.core.initiate);
      const guestSessionCalls: string[] = [];
      const mockCtx = {
        runQuery: vi.fn(async (ref: FunctionReference<'query', 'internal'>) => {
          let name: string;
          try {
            name = getFunctionName(ref);
          } catch {
            // Child component call (rateLimiter.check)
            return {ok: true, retryAfter: undefined};
          }
          if (
            name ===
            getFunctionName(internal.guest_sessions.core.getResumeTargetByEmail)
          ) {
            return existingSession;
          }
          if (name.includes('rateLimit') || name.includes('lib:')) {
            return {ok: true, retryAfter: undefined};
          }
          return null;
        }),
        runMutation: vi.fn(
          async (
            ref: FunctionReference<'mutation', 'internal'>,
            args: Record<string, unknown>,
          ) => {
            if (typeof ref === 'string') {
              // Child component call (e.g. rateLimiter)
              return {ok: true};
            }
            let name: string;
            try {
              name = getFunctionName(ref);
            } catch {
              return {ok: true};
            }
            if (name === prepare) {
              guestSessionCalls.push(name);
              return mode === 'missing_on_prepare'
                ? {status: 'missing'}
                : {status: 'prepared'};
            }
            if (name === clear) {
              guestSessionCalls.push(name);
              return {status: 'inactive'};
            }
            if (name === initiate) {
              guestSessionCalls.push(name);
              return {sessionToken: String(args['sessionToken'])};
            }
            // Rate limiter component call
            return {ok: true};
          },
        ),
      } as unknown as ActionCtx;

      const originalSiteUrl = process.env['SITE_URL'];
      if (mode === 'send_fails') {
        process.env['SITE_URL'] = 'not-a-url';
      }
      try {
        const result = await initiateGuestSessionHandler(mockCtx, {
          email,
          eventId: 'event_1' as Id<'events'>,
        });
        expect(result.sessionToken).toBeTruthy();
        // initiate mints first; the courtesy email step runs after it and its
        // failures never surface to the caller. A failed send records no
        // resume token at all (nothing to clear); a sent email records it, and
        // 'missing' (target retired mid-send) is tolerated.
        expect(guestSessionCalls).toEqual(
          mode === 'send_fails' ? [initiate] : [initiate, prepare],
        );
        expect(guestSessionCalls).not.toContain(clear);
      } finally {
        if (originalSiteUrl === undefined) {
          delete process.env['SITE_URL'];
        } else {
          process.env['SITE_URL'] = originalSiteUrl;
        }
      }
    };

    await runCase('missing_on_prepare');
    await runCase('send_fails');
  });

  it('returns the minted session when the courtesy lookup throws', async () => {
    const initiate = getFunctionName(internal.guest_sessions.core.initiate);
    const mockCtx = {
      runQuery: vi.fn(async (ref: FunctionReference<'query', 'internal'>) => {
        let name: string;
        try {
          name = getFunctionName(ref);
        } catch {
          return {ok: true, retryAfter: undefined};
        }
        if (
          name ===
          getFunctionName(internal.guest_sessions.core.getResumeTargetByEmail)
        ) {
          throw new Error('lookup exploded');
        }
        return null;
      }),
      runMutation: vi.fn(
        async (
          ref: FunctionReference<'mutation', 'internal'>,
          args: Record<string, unknown>,
        ) => {
          let name: string;
          try {
            name = getFunctionName(ref);
          } catch {
            return {ok: true};
          }
          if (name === initiate) {
            return {sessionToken: String(args['sessionToken'])};
          }
          return {ok: true};
        },
      ),
    } as unknown as ActionCtx;

    const result = await initiateGuestSessionHandler(mockCtx, {
      email: 'courtesy-throws@example.com',
      eventId: 'event_1' as Id<'events'>,
    });
    expect(result.sessionToken).toBeTruthy();
  });
});
