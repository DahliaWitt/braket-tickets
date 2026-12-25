import {describe, expect, it, vi} from 'vitest';
import {ConvexError} from 'convex/values';
import {api, internal} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import type {EventVisibility} from '@shared/domain/event-visibility';
import {convexTest, finishAllScheduledFunctions} from '../setup.testing';
import {ORDER_RELEASE_GRACE_MS} from '../lib/constants';
import {LEGACY_SESSION_RECONCILE_WINDOW_MS} from '../lib/validators/ticketing';
import {logger} from '../lib/logger';
import {
  completePrimaryOrderState,
  completeResaleOrderState,
} from '../lib/orders/complete';
import {stripePool} from '../lib/resilience';
import {rateLimiter} from '../lib/rate_limits';
import {LEGAL_TERMS_VERSION} from '@shared/constants';

// Lets one test fail the broadcast catch-up step, which runs after primary
// completion has written inventory, order state and tickets.
const broadcastCatchupFailure = vi.hoisted(() => ({
  error: null as Error | null,
}));
vi.mock('../lib/broadcast_catchup', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../lib/broadcast_catchup')>();
  return {
    ...actual,
    scheduleBroadcastCatchup: async (
      ...args: Parameters<typeof actual.scheduleBroadcastCatchup>
    ) => {
      if (broadcastCatchupFailure.error) {
        throw broadcastCatchupFailure.error;
      }
      return actual.scheduleBroadcastCatchup(...args);
    },
  };
});

async function createUser(
  t: ReturnType<typeof convexTest>,
  name: string,
  email: string,
): Promise<Id<'users'>> {
  return await t.mutation(api.testing.users.createUserDirectly, {
    name,
    email,
  });
}

async function createRootAdmin(
  t: ReturnType<typeof convexTest>,
  name: string,
  email: string,
): Promise<Id<'users'>> {
  return await t.mutation(api.testing.users.createUserDirectly, {
    name,
    email,
    isRootAdmin: true,
  });
}

async function createGuestSession(
  t: ReturnType<typeof convexTest>,
  email = 'guest@example.com',
  clientKey = `client-${Math.random()}`,
): Promise<{sessionId: Id<'guest_sessions'>; sessionToken: string}> {
  const now = Date.now();
  const sessionToken = `guest-${Date.now()}-${Math.random()}`;
  const sessionId = await t.mutation(
    api.testing.guest_sessions.seedGuestSession,
    {
      email,
      clientKey,
      sessionToken,
      expiresAt: now + 24 * 60 * 60 * 1000,
      lastActiveAt: now,
    },
  );
  return {sessionId, sessionToken};
}

// Opens a regular-tier hold at the default $25 price.
async function openGuestHold(
  t: ReturnType<typeof convexTest>,
  sessionToken: string,
  eventId: Id<'events'>,
  quantity = 1,
) {
  return await t.mutation(api.orders.core.openForGuest, {
    sessionToken,
    eventId,
    quantity,
    tier: 'regular',
    totalAmount: 2500 * quantity,
    termsAccepted: true,
  });
}

// A tokenless email entry at checkout, as from a browser that lost its token.
async function enterEmail(
  t: ReturnType<typeof convexTest>,
  email: string,
  eventId: Id<'events'>,
) {
  return await t.action(api.guest_sessions.actions.initiateGuestSession, {
    email,
    eventId,
  });
}

async function pendingResumeDigest(
  t: ReturnType<typeof convexTest>,
  sessionId: Id<'guest_sessions'>,
): Promise<string | undefined> {
  const session = await t.run(async (ctx) =>
    ctx.db.get('guest_sessions', sessionId),
  );
  return session?.pendingSessionTokenDigest;
}

async function createEventWithInventory(
  t: ReturnType<typeof convexTest>,
  overrides: Partial<{
    title: string;
    price: number;
    supporterDefaultPrice: number;
    totalTickets: number;
    maxTicketsPerUser: number;
    visibility: EventVisibility;
    resaleEnabled: boolean;
    ticketSalesStatus: 'active' | 'paused' | 'ended';
    soldCount: number;
    organizerVettingQuestions: Array<{
      id: string;
      question: string;
      type: 'text' | 'long_text' | 'boolean' | 'select' | 'checkbox';
      required: boolean;
      options?: string[];
    }>;
  }> = {},
): Promise<{
  eventId: Id<'events'>;
  organizerId: Id<'organizers'>;
  inventoryId: Id<'event_inventory'>;
}> {
  const organizerId = await t.mutation(api.testing.communities.seedOrganizer, {
    name: 'Test Organizer',
    isPlatformOrganizer: true,
    vettingQuestions: overrides.organizerVettingQuestions,
  });

  const eventId = await t.mutation(api.testing.events.seedEvent, {
    title: overrides.title ?? 'Test Event',
    price: overrides.price ?? 2500,
    totalTickets: overrides.totalTickets ?? 10,
    maxTicketsPerUser: overrides.maxTicketsPerUser ?? 4,
    date: '2030-12-15',
    visibility: overrides.visibility ?? 'public',
    supporterDefaultPrice: overrides.supporterDefaultPrice,
    resaleEnabled: overrides.resaleEnabled,
    ticketSalesStatus: overrides.ticketSalesStatus ?? 'active',
    soldCount: overrides.soldCount,
    organizerId,
  });

  const inventoryId = await t.run(async (ctx) => {
    const event = await ctx.db.get('events', eventId);
    return event!.inventoryId!;
  });

  return {eventId, organizerId, inventoryId};
}

async function createMixedTierEvent(
  t: ReturnType<typeof convexTest>,
  maxTicketsPerUser: number,
) {
  const organizerId = await t.mutation(api.testing.communities.seedOrganizer, {
    name: 'Mixed Tier Org',
    isPlatformOrganizer: true,
  });
  return t.mutation(api.testing.events.seedEvent, {
    title: 'Mixed Tier Event',
    date: '2030-12-15',
    totalTickets: 10,
    maxTicketsPerUser,
    visibility: 'public',
    ticketSalesStatus: 'active',
    organizerId,
    ticketTiers: [
      {id: 'free', name: 'Free', pricing: {kind: 'fixed', priceCents: 0}},
      {
        id: 'regular',
        name: 'Regular',
        pricing: {kind: 'fixed', priceCents: 2500},
      },
    ],
  });
}

async function createResaleListing(
  t: ReturnType<typeof convexTest>,
  args: {
    sellerId: Id<'users'>;
    eventId: Id<'events'>;
    tier?: 'regular' | 'notaflof' | 'supporter';
    orderId?: Id<'ticket_orders'>;
  },
): Promise<Id<'resale_listings'>> {
  const ticketId = await t.mutation(api.testing.tickets.seedTicket, {
    userId: args.sellerId,
    eventId: args.eventId,
    orderId: args.orderId,
    status: 'valid',
    tier: args.tier ?? 'regular',
    ...(args.orderId ? {} : {trustSource: 'open_access' as const}),
  });

  return await t.mutation(api.testing.resale.seedResaleListing, {
    ticketId,
    eventId: args.eventId,
    sellerId: args.sellerId,
    status: 'listed',
  });
}

describe('orders', () => {
  it('rejects paid orders when organizer payment setup is incomplete', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Payment Setup Buyer',
      'payment-setup-buyer@example.com',
    );
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Incomplete Payment Organizer',
        isPlatformOrganizer: false,
      },
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Payment Setup Event',
      price: 2500,
      totalTickets: 10,
      date: '2030-12-15',
      visibility: 'public',
      organizerId,
    });
    const asUser = t.withIdentity({subject: userId});

    await expect(
      asUser.mutation(api.orders.core.open, {
        eventId,
        quantity: 1,
        tier: 'regular',
        totalAmount: 2500,
      }),
    ).rejects.toThrow('has not connected a Stripe account');

    const inventory = await t.run(async (ctx) => {
      const event = await ctx.db.get(eventId);
      return event?.inventoryId ? ctx.db.get(event.inventoryId) : null;
    });
    expect(inventory?.heldCount).toBe(0);
  });

  it('open returns the same equivalent order and does not double-hold inventory', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Buyer', 'buyer@example.com');
    const {eventId, inventoryId} = await createEventWithInventory(t);

    const asUser = t.withIdentity({subject: userId});
    const first = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 2,
      tier: 'regular',
      totalAmount: 5000,
    });
    const second = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 2,
      tier: 'regular',
      totalAmount: 5000,
    });

    expect(second.orderId).toBe(first.orderId);

    const inventory = await t.run(async (ctx) =>
      ctx.db.get('event_inventory', inventoryId),
    );
    expect(inventory?.heldCount).toBe(2);
  });

  it('same-owner retry after expiry releases the stale order inline and creates a fresh one', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Buyer', 'buyer2@example.com');
    const {eventId, inventoryId} = await createEventWithInventory(t);

    const asUser = t.withIdentity({subject: userId});
    const first = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    });

    await t.run(async (ctx) => {
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- forces order expiry to test the stale-order inline-release path; no production mutation or seed helper accepts a past expiresAt
      await ctx.db.patch('ticket_orders', first.orderId, {
        expiresAt: Date.now() - 1,
      });
    });

    const second = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    });

    expect(second.orderId).not.toBe(first.orderId);

    const staleOrder = await t.run(async (ctx) =>
      ctx.db.get('ticket_orders', first.orderId),
    );
    const currentOrder = await t.run(async (ctx) =>
      ctx.db.get('ticket_orders', second.orderId),
    );
    const inventory = await t.run(async (ctx) =>
      ctx.db.get('event_inventory', inventoryId),
    );

    expect(staleOrder?.state).toBe('released');
    expect(staleOrder?.releaseReason).toBe('expired');
    expect(currentOrder?.state).toBe('open');
    expect(inventory?.heldCount).toBe(1);
  });

  it('same-owner replacement with a different amount supersedes without leaking held inventory', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Supporter Buyer',
      'supporter-replace@example.com',
    );
    const {eventId, inventoryId} = await createEventWithInventory(t, {
      supporterDefaultPrice: 3000,
    });

    const asUser = t.withIdentity({subject: userId});
    const first = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'supporter',
      totalAmount: 4000,
    });
    const second = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'supporter',
      totalAmount: 3000,
    });

    expect(second.orderId).not.toBe(first.orderId);

    const firstOrder = await t.run(async (ctx) =>
      ctx.db.get('ticket_orders', first.orderId),
    );
    const secondOrder = await t.run(async (ctx) =>
      ctx.db.get('ticket_orders', second.orderId),
    );
    let inventory = await t.run(async (ctx) =>
      ctx.db.get('event_inventory', inventoryId),
    );

    expect(firstOrder?.state).toBe('released');
    expect(firstOrder?.releaseReason).toBe('superseded');
    expect(secondOrder?.state).toBe('open');
    expect(inventory?.heldCount).toBe(1);

    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: second.orderId,
      stripePaymentIntentId: 'pi_superseded_replacement',
      stripeChargeId: 'ch_superseded_replacement',
      note: 'superseded_replacement',
    });

    inventory = await t.run(async (ctx) =>
      ctx.db.get('event_inventory', inventoryId),
    );
    expect(inventory?.heldCount).toBe(0);
    expect(inventory?.soldCount).toBe(1);
  });

  it('same-owner replacement can reuse held capacity at the sold-out boundary', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Boundary Buyer',
      'boundary-replace@example.com',
    );
    const {eventId, inventoryId} = await createEventWithInventory(t, {
      totalTickets: 2,
      soldCount: 1,
      supporterDefaultPrice: 3000,
    });

    const asUser = t.withIdentity({subject: userId});
    const first = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'supporter',
      totalAmount: 4000,
    });
    const second = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'supporter',
      totalAmount: 3000,
    });

    expect(second.orderId).not.toBe(first.orderId);

    const firstOrder = await t.run(async (ctx) =>
      ctx.db.get('ticket_orders', first.orderId),
    );
    const inventory = await t.run(async (ctx) =>
      ctx.db.get('event_inventory', inventoryId),
    );

    expect(firstOrder?.state).toBe('released');
    expect(firstOrder?.releaseReason).toBe('superseded');
    expect(inventory?.soldCount).toBe(1);
    expect(inventory?.heldCount).toBe(1);
  });

  it('invalid same-owner replacement leaves the existing hold open', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Invalid Replacement Buyer',
      'invalid-replacement@example.com',
    );
    const {eventId, inventoryId} = await createEventWithInventory(t, {
      supporterDefaultPrice: 3000,
    });

    const asUser = t.withIdentity({subject: userId});
    const first = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'supporter',
      totalAmount: 4000,
    });

    await expect(
      asUser.mutation(api.orders.core.open, {
        eventId,
        quantity: 1,
        tier: 'supporter',
        totalAmount: 2600,
      }),
    ).rejects.toThrow('Amount below the Supporter tier minimum');

    const firstOrder = await t.run(async (ctx) =>
      ctx.db.get('ticket_orders', first.orderId),
    );
    const inventory = await t.run(async (ctx) =>
      ctx.db.get('event_inventory', inventoryId),
    );

    expect(firstOrder?.state).toBe('open');
    expect(inventory?.heldCount).toBe(1);
  });

  it('internal held inventory reconciliation reports primary hold drift', async () => {
    const t = convexTest();
    const {eventId, inventoryId} = await createEventWithInventory(t);

    await t.run(async (ctx) => {
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- simulates counter drift for the read-only reconciliation check.
      await ctx.db.patch('event_inventory', inventoryId, {heldCount: 5});
    });

    const before = await t.query(
      internal.orders.core.getHeldInventoryReconciliation,
      {eventId},
    );

    expect(before.storedHeldCount).toBe(5);
    expect(before.openPrimaryHeldCount).toBe(0);
    expect(before.drift).toBe(5);
  });

  it('courtesy resume email targets the session with an in-flight order, not the newest', async () => {
    const t = convexTest();
    const {eventId} = await createEventWithInventory(t);
    const email = 'resume-target-guest@example.com';

    const withCart = await createGuestSession(t, email);
    await openGuestHold(t, withCart.sessionToken, eventId);

    // A newer, empty session for the same email (e.g. minted by an earlier
    // re-entry on another device).
    const emptyNewer = await createGuestSession(t, email);

    // Tokenless re-entry: the courtesy resume token must be prepared on the
    // session holding the open order, not on the newest empty session.
    await enterEmail(t, email, eventId);

    const [cartSession, newerSession] = await t.run(async (ctx) =>
      Promise.all([
        ctx.db.get('guest_sessions', withCart.sessionId),
        ctx.db.get('guest_sessions', emptyNewer.sessionId),
      ]),
    );
    expect(cartSession?.pendingSessionTokenDigest).toBeTruthy();
    expect(newerSession?.pendingSessionTokenDigest).toBeUndefined();
  });

  it('sends at most one courtesy resume email per email per 15 minutes', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
      const t = convexTest();
      const {eventId} = await createEventWithInventory(t);
      const email = 'resume-throttle-guest@example.com';
      const withCart = await createGuestSession(t, email);
      await openGuestHold(t, withCart.sessionToken, eventId);

      await enterEmail(t, email, eventId);
      const firstDigest = await pendingResumeDigest(t, withCart.sessionId);
      expect(firstDigest).toBeTruthy();

      // A second tokenless entry 5 minutes later is over the courtesy-email
      // limit: the first link is left alone and no new email goes out.
      vi.setSystemTime(new Date('2030-01-01T00:05:00.000Z'));
      await enterEmail(t, email, eventId);
      expect(await pendingResumeDigest(t, withCart.sessionId)).toBe(
        firstDigest,
      );

      // After the window a fresh email goes out with a new link that replaces
      // the first one (a buyer who lost the first email still gets a link).
      vi.setSystemTime(new Date('2030-01-01T00:16:00.000Z'));
      await enterEmail(t, email, eventId);
      const replacedDigest = await pendingResumeDigest(t, withCart.sessionId);
      expect(replacedDigest).toBeTruthy();
      expect(replacedDigest).not.toBe(firstDigest);

      // Daily ceiling: once the address's 24h budget is spent, no new link
      // replaces the current one even after the 15-minute window.
      await t.run(async (ctx) => {
        await rateLimiter.limit(ctx, 'guestSessionResumeEmailDaily', {
          key: email,
          count: 4,
          throws: true,
        });
      });
      vi.setSystemTime(new Date('2030-01-01T00:32:00.000Z'));
      await enterEmail(t, email, eventId);
      expect(await pendingResumeDigest(t, withCart.sessionId)).toBe(
        replacedDigest,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends no courtesy resume email without an event or on a token-holding entry', async () => {
    const t = convexTest();
    const {eventId} = await createEventWithInventory(t);
    const email = 'no-courtesy-guest@example.com';
    const withCart = await createGuestSession(t, email);
    await openGuestHold(t, withCart.sessionToken, eventId);
    const otherDevice = await createGuestSession(t, email);

    // Tokenless but no event in context: the link would have nowhere to go.
    await t.action(api.guest_sessions.actions.initiateGuestSession, {email});
    expect(await pendingResumeDigest(t, withCart.sessionId)).toBeUndefined();

    // Event in context, but the caller holds a valid token for another
    // session: a cheap reuse that never mails.
    const reused = await t.action(
      api.guest_sessions.actions.initiateGuestSession,
      {email, eventId, existingSessionToken: otherDevice.sessionToken},
    );
    expect(reused.sessionToken).toBe(otherDevice.sessionToken);
    expect(await pendingResumeDigest(t, withCart.sessionId)).toBeUndefined();
  });

  it('mails an address once when tokenless entries arrive in parallel', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
      const t = convexTest();
      const {eventId} = await createEventWithInventory(t);
      const email = 'resume-parallel-guest@example.com';
      const withCart = await createGuestSession(t, email);
      await openGuestHold(t, withCart.sessionToken, eventId);

      await Promise.all(
        Array.from({length: 4}, () => enterEmail(t, email, eventId)),
      );

      const sent = await t.query(api.testing.email.getSentEmails, {to: email});
      expect(sent).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the earlier resume link when a resend fails, and spends the slot', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
      const t = convexTest();
      const {eventId} = await createEventWithInventory(t);
      const email = 'resume-resend-fail@example.com';
      const withCart = await createGuestSession(t, email);
      await openGuestHold(t, withCart.sessionToken, eventId);

      await enterEmail(t, email, eventId);
      const deliveredDigest = await pendingResumeDigest(t, withCart.sessionId);
      expect(deliveredDigest).toBeTruthy();

      // 16 minutes later a resend fails (bad site URL makes the send throw).
      vi.setSystemTime(new Date('2030-01-01T00:16:00.000Z'));
      const originalSiteUrl = process.env['SITE_URL'];
      process.env['SITE_URL'] = 'not-a-url';
      try {
        await enterEmail(t, email, eventId);
      } finally {
        if (originalSiteUrl === undefined) {
          delete process.env['SITE_URL'];
        } else {
          process.env['SITE_URL'] = originalSiteUrl;
        }
      }
      // The link from the delivered email still works.
      expect(await pendingResumeDigest(t, withCart.sessionId)).toBe(
        deliveredDigest,
      );

      // The failed send spent the 15-minute slot: a working retry right away
      // sends nothing, and the delivered link stays.
      await enterEmail(t, email, eventId);
      expect(await pendingResumeDigest(t, withCart.sessionId)).toBe(
        deliveredDigest,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('resume targeting ignores an open order belonging to a different event', async () => {
    const t = convexTest();
    const {eventId: targetEventId} = await createEventWithInventory(t, {
      title: 'Resume Target Event',
    });
    const {eventId: otherEventId} = await createEventWithInventory(t, {
      title: 'Other Event',
    });
    const email = 'cross-event-guest@example.com';

    // Older session holds an open cart, but for a DIFFERENT event than the one
    // the resume link will point at.
    const otherEventCart = await createGuestSession(t, email);
    await openGuestHold(t, otherEventCart.sessionToken, otherEventId);

    const newerEmpty = await createGuestSession(t, email);
    // Both sessions can share one millisecond; make the empty one strictly
    // more recent so the fallback target does not depend on scan order.
    await t.run(async (ctx) => {
      const cart = await ctx.db.get('guest_sessions', otherEventCart.sessionId);
      /* eslint-disable no-raw-db-mutations/no-raw-db-mutation -- pinning lastActiveAt ordering; no public mutation sets an exact recency */
      await ctx.db.patch('guest_sessions', newerEmpty.sessionId, {
        lastActiveAt: (cart?.lastActiveAt ?? Date.now()) + 1_000,
      });
      /* eslint-enable no-raw-db-mutations/no-raw-db-mutation */
    });

    await enterEmail(t, email, targetEventId);

    // No session holds an open order for the target event, so there is
    // nothing to resume: neither the unrelated cart nor the newer empty
    // session gets a resume token (and no courtesy email is sent).
    const [cartSession, newerSession] = await t.run(async (ctx) =>
      Promise.all([
        ctx.db.get('guest_sessions', otherEventCart.sessionId),
        ctx.db.get('guest_sessions', newerEmpty.sessionId),
      ]),
    );
    expect(cartSession?.pendingSessionTokenDigest).toBeUndefined();
    expect(newerSession?.pendingSessionTokenDigest).toBeUndefined();
  });

  it('late settlement after guest-session cleanup still anchors the ticket to the buyer email', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
      const t = convexTest();
      const {eventId} = await createEventWithInventory(t, {
        maxTicketsPerUser: 1,
      });
      const email = 'late-settle-guest@example.com';
      const guest = await createGuestSession(t, email);

      const opened = await openGuestHold(t, guest.sessionToken, eventId);

      // 25h later the cleanup cron retires the guest session (past its 24h
      // hard expiry; it is kept because the open order references it, with
      // every credential revoked), and only then does the Stripe settlement
      // land. The ticket must still carry its email anchor.
      vi.setSystemTime(new Date('2030-01-02T01:00:00.000Z'));
      await t.mutation(internal.guest_sessions.core.cleanupExpiredSessions, {});
      const retiredSession = await t.run(async (ctx) =>
        ctx.db.get('guest_sessions', guest.sessionId),
      );
      expect(retiredSession?.retiredAt).toBeTypeOf('number');
      expect(retiredSession?.sessionTokenDigest).toBeUndefined();

      await t.mutation(internal.orders.core.prepareStripeOrderSettlement, {
        orderId: opened.orderId,
        stripePaymentIntentId: 'pi_late_settle_guest',
      });

      const anchoredTickets = await t.run(async (ctx) =>
        ctx.db
          .query('tickets')
          .withIndex('by_guestEmail_event', (q) =>
            q.eq('guestEmailLower', email).eq('eventId', eventId),
          )
          .collect(),
      );
      expect(anchoredTickets).toHaveLength(1);
      expect(anchoredTickets[0].rosterEmail).toBe(email);

      // The cap still counts that ticket for a brand-new session on the email.
      const fresh = await createGuestSession(t, email);
      await expect(
        openGuestHold(t, fresh.sessionToken, eventId),
      ).rejects.toMatchObject({
        data: expect.objectContaining({code: 'TICKET_LIMIT_EXCEEDED'}),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('schedules broadcast catch-up from the order email snapshot when the session row is gone', async () => {
    vi.useFakeTimers();
    try {
      const t = convexTest();
      const {eventId} = await createEventWithInventory(t);
      const email = 'catchup-snapshot@example.com';
      const guest = await createGuestSession(t, email);
      const opened = await openGuestHold(t, guest.sessionToken, eventId);
      // Legacy rows could be deleted outright; completion must not depend on
      // the session row for the buyer's email.
      await t.run(async (ctx) => {
        /* eslint-disable no-raw-db-mutations/no-raw-db-mutation -- simulating a legacy hard-deleted session row */
        await ctx.db.delete('guest_sessions', guest.sessionId);
        /* eslint-enable no-raw-db-mutations/no-raw-db-mutation */
      });

      await t.mutation(internal.orders.core.prepareStripeOrderSettlement, {
        orderId: opened.orderId,
        stripePaymentIntentId: 'pi_catchup_snapshot',
      });

      const scheduled = await t.run((ctx) =>
        ctx.db.system.query('_scheduled_functions').collect(),
      );
      const catchup = scheduled.find((job) =>
        job.name.includes('deliverMissed'),
      );
      expect(catchup?.args[0]).toMatchObject({eventId, email});
    } finally {
      vi.useRealTimers();
    }
  });

  it('a guest order round-trips through the full-document return validator', async () => {
    // Guest orders carry fields user orders do not (guestEmailLower). Convex
    // return validators reject *extra* fields, so a hand-maintained doc
    // validator that lags the schema breaks the guest checkout path only —
    // which is how a missing field reached E2E instead of failing here.
    const t = convexTest();
    const {eventId} = await createEventWithInventory(t);
    const {sessionToken} = await createGuestSession(
      t,
      'doc-validator-guest@example.com',
    );

    const opened = await openGuestHold(t, sessionToken, eventId);

    const order = await t.query(internal.orders.core.getInternal, {
      orderId: opened.orderId,
    });
    expect(order?.guestEmailLower).toBe('doc-validator-guest@example.com');
  });

  it('openForGuest creates an open order owned by the guest session', async () => {
    const t = convexTest();
    const {eventId, inventoryId} = await createEventWithInventory(t);
    const {sessionId, sessionToken} = await createGuestSession(t);

    const result = await t.mutation(api.orders.core.openForGuest, {
      sessionToken,
      eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
      termsAccepted: true,
    });

    const order = await t.run(async (ctx) =>
      ctx.db.get('ticket_orders', result.orderId),
    );
    const inventory = await t.run(async (ctx) =>
      ctx.db.get('event_inventory', inventoryId),
    );

    expect(order?.guestSessionId).toBe(sessionId);
    expect(order?.userId).toBeUndefined();
    expect(order?.state).toBe('open');
    expect(inventory?.heldCount).toBe(1);
  });

  it('completes a normal authenticated free claim', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Free Buyer', 'free-buyer@example.com');
    const {eventId, inventoryId} = await createEventWithInventory(t, {
      price: 0,
    });
    const asUser = t.withIdentity({subject: userId});

    const result = await asUser.mutation(api.orders.core.claimFreeTicket, {
      eventId,
      quantity: 1,
      tier: 'regular',
      idempotencyKey: 'idem-normal-free-claim',
    });

    const [order, inventory] = await t.run(async (ctx) =>
      Promise.all([
        ctx.db.get('ticket_orders', result.orderId),
        ctx.db.get('event_inventory', inventoryId),
      ]),
    );
    expect(result.success).toBe(true);
    expect(order?.state).toBe('completed');
    expect(order?.amountCents).toBe(0);
    expect(inventory?.soldCount).toBe(1);
    expect(inventory?.heldCount).toBe(0);
  });

  it('replays the completed authenticated free order when the same idempotency key retries, without spending rate limit', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Free Retry Buyer',
      'free-retry-buyer@example.com',
    );
    const {eventId, inventoryId} = await createEventWithInventory(t, {
      price: 0,
      maxTicketsPerUser: 4,
    });
    const asUser = t.withIdentity({subject: userId});

    // Same key models the Convex client re-sending an identical mutation after
    // a transient network failure: replays must return the first order without
    // consuming orderClaimFreeTicket rate-limit capacity (capacity = 2), leaving
    // room for a distinct second claim.
    const retryKey = 'idem-network-retry';
    const first = await asUser.mutation(api.orders.core.claimFreeTicket, {
      eventId,
      quantity: 1,
      tier: 'regular',
      idempotencyKey: retryKey,
    });
    const second = await asUser.mutation(api.orders.core.claimFreeTicket, {
      eventId,
      quantity: 1,
      tier: 'regular',
      idempotencyKey: retryKey,
    });
    const third = await asUser.mutation(api.orders.core.claimFreeTicket, {
      eventId,
      quantity: 1,
      tier: 'regular',
      idempotencyKey: retryKey,
    });
    const distinct = await asUser.mutation(api.orders.core.claimFreeTicket, {
      eventId,
      quantity: 1,
      tier: 'regular',
      idempotencyKey: 'idem-distinct-after-retry',
    });

    const inventory = await t.run(async (ctx) =>
      ctx.db.get('event_inventory', inventoryId),
    );
    expect(second.orderId).toBe(first.orderId);
    expect(third.orderId).toBe(first.orderId);
    expect(distinct.orderId).not.toBe(first.orderId);
    expect(inventory?.soldCount).toBe(2);
  });

  it('issues a fresh ticket for a legitimate second free claim (new key) under maxTicketsPerUser > 1', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Free Cumulative Buyer',
      'free-cumulative-buyer@example.com',
    );
    const {eventId, inventoryId} = await createEventWithInventory(t, {
      price: 0,
      maxTicketsPerUser: 4,
    });
    const asUser = t.withIdentity({subject: userId});

    // First claim.
    const first = await asUser.mutation(api.orders.core.claimFreeTicket, {
      eventId,
      quantity: 1,
      tier: 'regular',
      idempotencyKey: 'idem-first-claim',
    });
    // A deliberate new claim (e.g. one more for a friend) with an identical
    // (event, tier, quantity) shape but a fresh key must create a new order
    // and issue a real ticket — not silently replay the first.
    const second = await asUser.mutation(api.orders.core.claimFreeTicket, {
      eventId,
      quantity: 1,
      tier: 'regular',
      idempotencyKey: 'idem-second-claim',
    });

    const [inventory, tickets] = await t.run(async (ctx) =>
      Promise.all([
        ctx.db.get('event_inventory', inventoryId),
        ctx.db
          .query('tickets')
          .withIndex('by_user_event', (q) =>
            q.eq('userId', userId).eq('eventId', eventId),
          )
          .collect(),
      ]),
    );
    expect(second.orderId).not.toBe(first.orderId);
    expect(inventory?.soldCount).toBe(2);
    expect(tickets).toHaveLength(2);
  });

  it('issues a fresh ticket for a legitimate second guest free claim (new key) under maxTicketsPerUser > 1', async () => {
    const t = convexTest();
    const {eventId, inventoryId} = await createEventWithInventory(t, {
      price: 0,
      maxTicketsPerUser: 4,
    });
    const {sessionId, sessionToken} = await createGuestSession(t);

    const first = await t.mutation(api.orders.core.claimFreeTicketAsGuest, {
      sessionToken,
      eventId,
      quantity: 1,
      tier: 'regular',
      termsAccepted: true,
      idempotencyKey: 'idem-guest-first-claim',
    });
    const second = await t.mutation(api.orders.core.claimFreeTicketAsGuest, {
      sessionToken,
      eventId,
      quantity: 1,
      tier: 'regular',
      termsAccepted: true,
      idempotencyKey: 'idem-guest-second-claim',
    });

    const [inventory, tickets] = await t.run(async (ctx) =>
      Promise.all([
        ctx.db.get('event_inventory', inventoryId),
        ctx.db
          .query('tickets')
          .withIndex('by_guestSession_event', (q) =>
            q.eq('guestSessionId', sessionId).eq('eventId', eventId),
          )
          .collect(),
      ]),
    );
    expect(second.orderId).not.toBe(first.orderId);
    expect(inventory?.soldCount).toBe(2);
    expect(tickets).toHaveLength(2);
  });

  it('enforces maxTicketsPerUser per email across multiple guest sessions', async () => {
    const t = convexTest();
    const {eventId, inventoryId} = await createEventWithInventory(t, {
      price: 0,
      maxTicketsPerUser: 2,
    });
    const email = 'multi-session-guest@example.com';
    // Re-entering an email mints a fresh session, so the cap must aggregate
    // over all of the email's sessions — a per-session count would reset the
    // limit on every device switch.
    const first = await createGuestSession(t, email);
    const second = await createGuestSession(t, email);

    await t.mutation(api.orders.core.claimFreeTicketAsGuest, {
      sessionToken: first.sessionToken,
      eventId,
      quantity: 1,
      tier: 'regular',
      termsAccepted: true,
      idempotencyKey: 'idem-multi-session-first',
    });
    await t.mutation(api.orders.core.claimFreeTicketAsGuest, {
      sessionToken: second.sessionToken,
      eventId,
      quantity: 1,
      tier: 'regular',
      termsAccepted: true,
      idempotencyKey: 'idem-multi-session-second',
    });

    // Third claim from the second session: 2 tickets already exist across the
    // email's sessions, so the cap of 2 must reject it.
    await expect(
      t.mutation(api.orders.core.claimFreeTicketAsGuest, {
        sessionToken: second.sessionToken,
        eventId,
        quantity: 1,
        tier: 'regular',
        termsAccepted: true,
        idempotencyKey: 'idem-multi-session-third',
      }),
    ).rejects.toMatchObject({
      data: expect.objectContaining({code: 'TICKET_LIMIT_EXCEEDED'}),
    });

    // A different email is unaffected by the first email's cap.
    const other = await createGuestSession(t, 'other-guest@example.com');
    await t.mutation(api.orders.core.claimFreeTicketAsGuest, {
      sessionToken: other.sessionToken,
      eventId,
      quantity: 1,
      tier: 'regular',
      termsAccepted: true,
      idempotencyKey: 'idem-multi-session-other',
    });

    const inventory = await t.run(async (ctx) =>
      ctx.db.get('event_inventory', inventoryId),
    );
    expect(inventory?.soldCount).toBe(3);
  });

  it("counts open holds from the same email's other guest sessions against the cap", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
      const t = convexTest();
      const {eventId} = await createEventWithInventory(t, {
        maxTicketsPerUser: 2,
      });
      const email = 'concurrent-holds-guest@example.com';
      // Two concurrent sessions for one email (re-entry on a second device).
      const first = await createGuestSession(t, email);
      const second = await createGuestSession(t, email);

      await openGuestHold(t, first.sessionToken, eventId, 2);

      // Neither order has completed, but the first session already holds the
      // whole cap: the second session must not open another hold.
      await expect(
        openGuestHold(t, second.sessionToken, eventId),
      ).rejects.toMatchObject({
        data: expect.objectContaining({code: 'HELD_IN_OTHER_CHECKOUT'}),
      });

      // The same session can still replace its own hold (superseded, not
      // double-counted).
      await openGuestHold(t, first.sessionToken, eventId);
      await openGuestHold(t, second.sessionToken, eventId);

      // Once the first session's hold expires it stops counting.
      vi.setSystemTime(new Date('2030-01-01T02:00:00.000Z'));
      await openGuestHold(t, second.sessionToken, eventId, 2);

      const openOrders = await t.run(async (ctx) =>
        ctx.db
          .query('ticket_orders')
          .withIndex('by_guestEmail_event_state', (q) =>
            q
              .eq('guestEmailLower', email)
              .eq('eventId', eventId)
              .eq('state', 'open'),
          )
          .collect(),
      );
      const unexpired = openOrders.filter(
        (order) => order.expiresAt > Date.now(),
      );
      expect(unexpired).toHaveLength(1);
      expect(unexpired[0].guestSessionId).toBe(second.sessionId);
      expect(unexpired[0].quantity).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('per-email cap survives retirement of the ticketed session that bought the tickets', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
      const t = convexTest();
      const {eventId} = await createEventWithInventory(t, {
        price: 0,
        maxTicketsPerUser: 1,
      });
      const email = 'stale-ticketed-guest@example.com';
      const stale = await createGuestSession(t, email);

      await t.mutation(api.orders.core.claimFreeTicketAsGuest, {
        sessionToken: stale.sessionToken,
        eventId,
        quantity: 1,
        tier: 'regular',
        termsAccepted: true,
        idempotencyKey: 'idem-stale-ticketed-claim',
      });

      // Age the session past the 2h inactivity window, then re-enter the
      // email. The hygiene branch in core.initiate retires the stale session
      // (kept for its ticket, credentials revoked) — the ticket must stay
      // counted via its guestEmailLower anchor.
      vi.setSystemTime(new Date('2030-01-01T03:00:00.000Z'));
      await t.mutation(internal.guest_sessions.core.initiate, {
        email,
        sessionToken: 'fresh-after-expiry-token',
      });

      const sessions = await t.run(async (ctx) =>
        ctx.db
          .query('guest_sessions')
          .withIndex('by_email', (q) => q.eq('email', email))
          .collect(),
      );
      expect(sessions).toHaveLength(2);
      const retired = sessions.find((row) => row._id === stale.sessionId);
      expect(retired?.retiredAt).toBeTypeOf('number');
      expect(retired?.sessionTokenDigest).toBeUndefined();

      // The cap of 1 still counts the retired session's ticket by email.
      await expect(
        t.mutation(api.orders.core.claimFreeTicketAsGuest, {
          sessionToken: 'fresh-after-expiry-token',
          eventId,
          quantity: 1,
          tier: 'regular',
          termsAccepted: true,
          idempotencyKey: 'idem-stale-ticketed-second',
        }),
      ).rejects.toMatchObject({
        data: expect.objectContaining({code: 'TICKET_LIMIT_EXCEEDED'}),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects an idempotency key reused for a different claim instead of silently replaying', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Free Key Reuse Buyer',
      'free-key-reuse-buyer@example.com',
    );
    const firstEvent = await createEventWithInventory(t, {
      title: 'Key Reuse Event 1',
      price: 0,
    });
    const secondEvent = await createEventWithInventory(t, {
      title: 'Key Reuse Event 2',
      price: 0,
    });
    const asUser = t.withIdentity({subject: userId});

    const sharedKey = 'idem-shared-across-claims';
    await asUser.mutation(api.orders.core.claimFreeTicket, {
      eventId: firstEvent.eventId,
      quantity: 1,
      tier: 'regular',
      idempotencyKey: sharedKey,
    });

    // Same key, different event: this is a client contract violation and must
    // be rejected loudly, not silently replay the first event's order (which
    // would return success while issuing no ticket for the second event).
    await expect(
      asUser.mutation(api.orders.core.claimFreeTicket, {
        eventId: secondEvent.eventId,
        quantity: 1,
        tier: 'regular',
        idempotencyKey: sharedKey,
      }),
    ).rejects.toThrow();

    const secondInventory = await t.run(async (ctx) =>
      ctx.db.get('event_inventory', secondEvent.inventoryId),
    );
    expect(secondInventory?.soldCount).toBe(0);
  });

  it('issues a ticket for an old client that omits the idempotency key, still bounded by maxTicketsPerUser', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Legacy Client Buyer',
      'legacy-client-buyer@example.com',
    );
    const {eventId, inventoryId} = await createEventWithInventory(t, {
      price: 0,
      // Only one ticket allowed per user: the old-client fresh-claim path must
      // still enforce the per-user limit on a second attempt.
      maxTicketsPerUser: 1,
    });
    const asUser = t.withIdentity({subject: userId});

    // Old website tab loaded before this deploy: no idempotencyKey in args.
    // Convex still runs the call exactly once, so it is a fresh claim.
    const first = await asUser.mutation(api.orders.core.claimFreeTicket, {
      eventId,
      quantity: 1,
      tier: 'regular',
    });

    const [order, inventoryAfterFirst] = await t.run(async (ctx) =>
      Promise.all([
        ctx.db.get('ticket_orders', first.orderId),
        ctx.db.get('event_inventory', inventoryId),
      ]),
    );
    expect(first.success).toBe(true);
    expect(order?.state).toBe('completed');
    expect(order?.idempotencyKey).toBeUndefined();
    expect(inventoryAfterFirst?.soldCount).toBe(1);

    // A second keyless claim is a fresh claim too, so it must be bounded by the
    // per-user limit rather than silently replaying — the ticket limit rejects.
    await expect(
      asUser.mutation(api.orders.core.claimFreeTicket, {
        eventId,
        quantity: 1,
        tier: 'regular',
      }),
    ).rejects.toMatchObject({
      data: expect.objectContaining({code: 'TICKET_LIMIT_EXCEEDED'}),
    });

    const inventoryAfterSecond = await t.run(async (ctx) =>
      ctx.db.get('event_inventory', inventoryId),
    );
    expect(inventoryAfterSecond?.soldCount).toBe(1);
  });

  it('issues a ticket for an old guest client that omits the idempotency key', async () => {
    const t = convexTest();
    const {eventId, inventoryId} = await createEventWithInventory(t, {
      price: 0,
      maxTicketsPerUser: 1,
    });
    const {sessionToken} = await createGuestSession(t);

    const result = await t.mutation(api.orders.core.claimFreeTicketAsGuest, {
      sessionToken,
      eventId,
      quantity: 1,
      tier: 'regular',
      termsAccepted: true,
    });

    const [order, inventory] = await t.run(async (ctx) =>
      Promise.all([
        ctx.db.get('ticket_orders', result.orderId),
        ctx.db.get('event_inventory', inventoryId),
      ]),
    );
    expect(result.success).toBe(true);
    expect(order?.state).toBe('completed');
    expect(order?.idempotencyKey).toBeUndefined();
    expect(inventory?.soldCount).toBe(1);
  });

  it('rejects a blank, over-long, or malformed idempotency key before any persistence', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Bad Key Buyer',
      'bad-key-buyer@example.com',
    );
    const {eventId, inventoryId} = await createEventWithInventory(t, {
      price: 0,
      maxTicketsPerUser: 4,
    });
    const asUser = t.withIdentity({subject: userId});

    // 65 chars: one over the 64-char cap. A direct (non-browser) caller could
    // otherwise write an arbitrarily large value onto every order and index it.
    const overLongKey = 'a'.repeat(65);
    const malformedKey = 'has spaces and *!# punctuation';

    for (const badKey of ['', '   ', overLongKey, malformedKey]) {
      await expect(
        asUser.mutation(api.orders.core.claimFreeTicket, {
          eventId,
          quantity: 1,
          tier: 'regular',
          idempotencyKey: badKey,
        }),
      ).rejects.toThrow();
    }

    const [inventory, orders] = await t.run(async (ctx) =>
      Promise.all([
        ctx.db.get('event_inventory', inventoryId),
        ctx.db
          .query('ticket_orders')
          .withIndex('by_owner_user_event_state', (q) => q.eq('userId', userId))
          .collect(),
      ]),
    );
    // Nothing persisted: no hold, no order, no inventory movement.
    expect(inventory?.soldCount).toBe(0);
    expect(inventory?.heldCount).toBe(0);
    expect(orders).toHaveLength(0);
  });

  it('rate limits authenticated free claims before inventory side effects', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Free Rate Limited Buyer',
      'free-rate-limited-buyer@example.com',
    );
    const firstEvent = await createEventWithInventory(t, {
      title: 'Free Rate Event 1',
      price: 0,
    });
    const secondEvent = await createEventWithInventory(t, {
      title: 'Free Rate Event 2',
      price: 0,
    });
    const blockedEvent = await createEventWithInventory(t, {
      title: 'Free Rate Event 3',
      price: 0,
    });
    const asUser = t.withIdentity({subject: userId});

    await asUser.mutation(api.orders.core.claimFreeTicket, {
      eventId: firstEvent.eventId,
      quantity: 1,
      tier: 'regular',
      idempotencyKey: 'idem-rate-auth-1',
    });
    await asUser.mutation(api.orders.core.claimFreeTicket, {
      eventId: secondEvent.eventId,
      quantity: 1,
      tier: 'regular',
      idempotencyKey: 'idem-rate-auth-2',
    });

    await expect(
      asUser.mutation(api.orders.core.claimFreeTicket, {
        eventId: blockedEvent.eventId,
        quantity: 1,
        tier: 'regular',
        idempotencyKey: 'idem-rate-auth-3',
      }),
    ).rejects.toThrow();

    const blockedInventory = await t.run(async (ctx) =>
      ctx.db.get('event_inventory', blockedEvent.inventoryId),
    );
    expect(blockedInventory?.soldCount).toBe(0);
    expect(blockedInventory?.heldCount).toBe(0);
  });

  it('rate limits guest free claims before inventory side effects', async () => {
    const t = convexTest();
    const firstEvent = await createEventWithInventory(t, {
      title: 'Guest Free Rate Event 1',
      price: 0,
    });
    const secondEvent = await createEventWithInventory(t, {
      title: 'Guest Free Rate Event 2',
      price: 0,
    });
    const blockedEvent = await createEventWithInventory(t, {
      title: 'Guest Free Rate Event 3',
      price: 0,
    });
    const {sessionToken} = await createGuestSession(t);

    await t.mutation(api.orders.core.claimFreeTicketAsGuest, {
      sessionToken,
      eventId: firstEvent.eventId,
      quantity: 1,
      tier: 'regular',
      termsAccepted: true,
      idempotencyKey: 'idem-rate-guest-1',
    });
    await t.mutation(api.orders.core.claimFreeTicketAsGuest, {
      sessionToken,
      eventId: secondEvent.eventId,
      quantity: 1,
      tier: 'regular',
      termsAccepted: true,
      idempotencyKey: 'idem-rate-guest-2',
    });

    await expect(
      t.mutation(api.orders.core.claimFreeTicketAsGuest, {
        sessionToken,
        eventId: blockedEvent.eventId,
        quantity: 1,
        tier: 'regular',
        termsAccepted: true,
        idempotencyKey: 'idem-rate-guest-3',
      }),
    ).rejects.toThrow('RateLimited');

    const blockedInventory = await t.run(async (ctx) =>
      ctx.db.get('event_inventory', blockedEvent.inventoryId),
    );
    expect(blockedInventory?.soldCount).toBe(0);
    expect(blockedInventory?.heldCount).toBe(0);
  });

  describe('ToS assent evidence (BRA-455)', () => {
    it('openForGuest rejects the order when terms are not accepted', async () => {
      const t = convexTest();
      const {eventId} = await createEventWithInventory(t);
      const {sessionId, sessionToken} = await createGuestSession(t);

      await expect(
        t.mutation(api.orders.core.openForGuest, {
          sessionToken,
          eventId,
          quantity: 1,
          tier: 'regular',
          totalAmount: 2500,
          termsAccepted: false,
        }),
      ).rejects.toThrow('accept the terms of service');

      const orders = await t.run(async (ctx) =>
        ctx.db
          .query('ticket_orders')
          .withIndex('by_owner_guest_event_state', (q) =>
            q.eq('guestSessionId', sessionId).eq('eventId', eventId),
          )
          .collect(),
      );
      expect(orders).toHaveLength(0);
    });

    it('openForGuest stamps ToS assent evidence when terms are accepted', async () => {
      const t = convexTest();
      const {eventId} = await createEventWithInventory(t);
      const {sessionToken} = await createGuestSession(t);
      const before = Date.now();

      const result = await t.mutation(api.orders.core.openForGuest, {
        sessionToken,
        eventId,
        quantity: 1,
        tier: 'regular',
        totalAmount: 2500,
        termsAccepted: true,
      });

      const order = await t.run(async (ctx) =>
        ctx.db.get('ticket_orders', result.orderId),
      );

      expect(typeof order?.tosAcceptedAt).toBe('number');
      expect(order!.tosAcceptedAt!).toBeGreaterThanOrEqual(before);
      expect(order!.tosAcceptedAt!).toBeLessThanOrEqual(Date.now());
      expect(order?.tosVersion).toBe(LEGAL_TERMS_VERSION);
    });

    it('claimFreeTicketAsGuest rejects the claim when terms are not accepted', async () => {
      const t = convexTest();
      const {eventId} = await createEventWithInventory(t, {price: 0});
      const {sessionId, sessionToken} = await createGuestSession(t);

      await expect(
        t.mutation(api.orders.core.claimFreeTicketAsGuest, {
          sessionToken,
          eventId,
          quantity: 1,
          tier: 'regular',
          termsAccepted: false,
          idempotencyKey: 'idem-guest-terms-rejected',
        }),
      ).rejects.toThrow('accept the terms of service');

      const orders = await t.run(async (ctx) =>
        ctx.db
          .query('ticket_orders')
          .withIndex('by_owner_guest_event_state', (q) =>
            q.eq('guestSessionId', sessionId).eq('eventId', eventId),
          )
          .collect(),
      );
      expect(orders).toHaveLength(0);
    });

    it('claimFreeTicketAsGuest stamps ToS assent evidence when terms are accepted', async () => {
      const t = convexTest();
      const {eventId} = await createEventWithInventory(t, {price: 0});
      const {sessionToken} = await createGuestSession(t);
      const before = Date.now();

      const result = await t.mutation(api.orders.core.claimFreeTicketAsGuest, {
        sessionToken,
        eventId,
        quantity: 1,
        tier: 'regular',
        termsAccepted: true,
        idempotencyKey: 'idem-guest-tos-stamp',
      });

      const order = await t.run(async (ctx) =>
        ctx.db.get('ticket_orders', result.orderId),
      );

      expect(order?.state).toBe('completed');
      expect(typeof order?.tosAcceptedAt).toBe('number');
      expect(order!.tosAcceptedAt!).toBeGreaterThanOrEqual(before);
      expect(order!.tosAcceptedAt!).toBeLessThanOrEqual(Date.now());
      expect(order?.tosVersion).toBe(LEGAL_TERMS_VERSION);
    });

    it('claimFreeTicketAsGuest replays an accepted existing completed order', async () => {
      const t = convexTest();
      const {eventId} = await createEventWithInventory(t, {price: 0});
      const {sessionToken} = await createGuestSession(t);

      const replayKey = 'idem-guest-replay';
      const first = await t.mutation(api.orders.core.claimFreeTicketAsGuest, {
        sessionToken,
        eventId,
        quantity: 1,
        tier: 'regular',
        termsAccepted: true,
        idempotencyKey: replayKey,
      });

      // An accepted retry must replay the existing completed order without
      // spending rate limit or issuing another ticket.
      const second = await t.mutation(api.orders.core.claimFreeTicketAsGuest, {
        sessionToken,
        eventId,
        quantity: 1,
        tier: 'regular',
        termsAccepted: true,
        idempotencyKey: replayKey,
      });

      expect(second.success).toBe(true);
      expect(second.orderId).toBe(first.orderId);

      await expect(
        t.mutation(api.orders.core.claimFreeTicketAsGuest, {
          sessionToken,
          eventId,
          quantity: 1,
          tier: 'regular',
          termsAccepted: false,
          idempotencyKey: replayKey,
        }),
      ).rejects.toThrow('accept the terms of service');
    });

    it('open (signed-in) creates an order without ToS assent fields', async () => {
      const t = convexTest();
      const userId = await createUser(
        t,
        'Signed In Buyer',
        'signed-in-buyer@example.com',
      );
      const {eventId} = await createEventWithInventory(t);
      const asUser = t.withIdentity({subject: userId});

      const result = await asUser.mutation(api.orders.core.open, {
        eventId,
        quantity: 1,
        tier: 'regular',
        totalAmount: 2500,
      });

      const order = await t.run(async (ctx) =>
        ctx.db.get('ticket_orders', result.orderId),
      );

      expect(order?.tosAcceptedAt).toBeUndefined();
      expect(order?.tosVersion).toBeUndefined();
    });

    it('claimFreeTicket (signed-in) creates an order without ToS assent fields', async () => {
      const t = convexTest();
      const userId = await createUser(
        t,
        'Signed In Free Buyer',
        'signed-in-free-buyer@example.com',
      );
      const {eventId} = await createEventWithInventory(t, {price: 0});
      const asUser = t.withIdentity({subject: userId});

      const result = await asUser.mutation(api.orders.core.claimFreeTicket, {
        eventId,
        quantity: 1,
        tier: 'regular',
        idempotencyKey: 'idem-signed-in-no-tos',
      });

      const order = await t.run(async (ctx) =>
        ctx.db.get('ticket_orders', result.orderId),
      );

      expect(order?.tosAcceptedAt).toBeUndefined();
      expect(order?.tosVersion).toBeUndefined();
    });
  });

  it('does not apply the free-claim rate limit to paid checkout opens', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Paid Buyer', 'paid-buyer@example.com');
    const firstEvent = await createEventWithInventory(t, {
      title: 'Paid Rate Event 1',
    });
    const secondEvent = await createEventWithInventory(t, {
      title: 'Paid Rate Event 2',
    });
    const thirdEvent = await createEventWithInventory(t, {
      title: 'Paid Rate Event 3',
    });
    const asUser = t.withIdentity({subject: userId});

    await asUser.mutation(api.orders.core.open, {
      eventId: firstEvent.eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    });
    await asUser.mutation(api.orders.core.open, {
      eventId: secondEvent.eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    });

    const third = await asUser.mutation(api.orders.core.open, {
      eventId: thirdEvent.eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    });

    expect(third.state).toBe('open');
  });

  it('releases an order for caller-reported payment failures', async () => {
    const t = convexTest();
    const buyerId = await createUser(
      t,
      'Failure Buyer',
      'failure-buyer@example.com',
    );
    const {eventId} = await createEventWithInventory(t);
    const asBuyer = t.withIdentity({subject: buyerId});
    const result = await asBuyer.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    });

    await t.mutation(internal.orders.core.releaseForPaymentFailure, {
      orderId: result.orderId,
      errorCode: 'connected_account_mismatch',
      failureStage: 'checkout_session',
    });

    const releasedOrder = await t.run(async (ctx) =>
      ctx.db.get('ticket_orders', result.orderId),
    );
    expect(releasedOrder?.state).toBe('released');
    expect(releasedOrder?.releaseReason).toBe('payment_failed');
  });

  it('rejects a checkout session that arrives after the hold was released', async () => {
    const t = convexTest();
    const {eventId} = await createEventWithInventory(t);
    const {sessionToken} = await createGuestSession(t);
    const {orderId} = await openGuestHold(t, sessionToken, eventId);
    await t.mutation(internal.orders.core.beginCheckoutSessionCreation, {
      orderId,
      checkoutTheme: 'light',
      eventName: 'Test Event',
      ticketDescription: 'Regular ticket',
      minExpiresAtMs: Date.now() + 3_600_000,
    });
    await t.mutation(internal.orders.core.expire, {orderId, force: true});

    await expect(
      t.mutation(internal.orders.core.bindCheckoutSession, {
        orderId,
        stripeCheckoutSessionId: 'cs_late',
      }),
    ).rejects.toThrow();
    const order = await t.run((ctx) => ctx.db.get('ticket_orders', orderId));
    expect(order?.state).toBe('released');
    expect(order?.stripeCheckoutSessionId).toBeUndefined();
  });

  it('preserves the 72h legacy session cutoff when releasing an old bound order during event removal', async () => {
    const t = convexTest();
    const {eventId} = await createEventWithInventory(t);
    const {sessionToken} = await createGuestSession(t);
    const {orderId} = await openGuestHold(t, sessionToken, eventId);
    const adminId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Event Admin',
      email: 'legacy-delete-admin@example.com',
      isRootAdmin: true,
    });
    await t.run(async (ctx) => {
      await ctx.db.patch('ticket_orders', orderId, {
        stripeCheckoutSessionId: 'cs_legacy_old',
        expiresAt: Date.now() - LEGACY_SESSION_RECONCILE_WINDOW_MS - 60_000,
      });
    });

    await t
      .withIdentity({subject: adminId})
      .mutation(api.events.management.remove, {id: eventId});

    const deletedEvent = await t.run((ctx) => ctx.db.get('events', eventId));
    expect(deletedEvent).toBeNull();
  });

  it('allows different guest emails to open independent holds', async () => {
    const t = convexTest();
    const sharedClientKey = 'shared-browser-client';
    const {eventId, inventoryId} = await createEventWithInventory(t, {
      totalTickets: 5,
    });
    const firstSession = await createGuestSession(
      t,
      'alpha@example.com',
      sharedClientKey,
    );
    const secondSession = await createGuestSession(
      t,
      'beta@example.com',
      sharedClientKey,
    );

    const firstOrder = await t.mutation(api.orders.core.openForGuest, {
      sessionToken: firstSession.sessionToken,
      eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
      termsAccepted: true,
    });
    const secondOrder = await t.mutation(api.orders.core.openForGuest, {
      sessionToken: secondSession.sessionToken,
      eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
      termsAccepted: true,
    });

    const inventory = await t.run(async (ctx) =>
      ctx.db.get('event_inventory', inventoryId),
    );

    expect(secondOrder.orderId).not.toBe(firstOrder.orderId);
    expect(inventory?.heldCount).toBe(2);
  });

  it('blocks unvetted authenticated users from opening private-event orders', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Untrusted', 'untrusted@example.com');
    const {eventId} = await createEventWithInventory(t, {
      visibility: 'private',
      organizerVettingQuestions: [
        {
          id: 'why',
          question: 'Why do you want to attend?',
          type: 'text',
          required: true,
        },
      ],
    });

    const asUser = t.withIdentity({subject: userId});
    await expect(
      asUser.mutation(api.orders.core.open, {
        eventId,
        quantity: 1,
        tier: 'regular',
        totalAmount: 2500,
      }),
    ).rejects.toThrow('community vetting process');
  });

  it('prevents other users from reading an order they do not own', async () => {
    const t = convexTest();
    const ownerId = await createUser(t, 'Owner', 'owner@example.com');
    const otherUserId = await createUser(t, 'Other', 'other@example.com');
    const {eventId} = await createEventWithInventory(t);

    const owner = t.withIdentity({subject: ownerId});
    const other = t.withIdentity({subject: otherUserId});

    const order = await owner.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    });

    await expect(
      other.query(api.orders.core.getCheckoutStatus, {orderId: order.orderId}),
    ).rejects.toThrow();
  });

  it('resale checkout reserves the oldest listed resale listing without touching primary holds', async () => {
    const t = convexTest();
    const sellerId = await createUser(t, 'Seller', 'seller@example.com');
    const buyerId = await createUser(t, 'Buyer', 'buyer3@example.com');
    const {eventId, inventoryId} = await createEventWithInventory(t, {
      totalTickets: 1,
      resaleEnabled: true,
    });

    const listingId = await createResaleListing(t, {sellerId, eventId});
    const asBuyer = t.withIdentity({subject: buyerId});
    const result = await asBuyer.mutation(api.orders.core.openResale, {
      eventId,
      tier: 'regular',
      totalAmount: 2500,
    });

    const order = await t.run(async (ctx) =>
      ctx.db.get('ticket_orders', result.orderId),
    );
    const listing = await t.run(async (ctx) =>
      ctx.db.get('resale_listings', listingId),
    );
    const inventory = await t.run(async (ctx) =>
      ctx.db.get('event_inventory', inventoryId),
    );

    expect(order?.kind).toBe('resale');
    expect(order?.resaleListingId).toBe(listingId);
    expect(listing?.status).toBe('pending');
    expect(listing?.pendingOrderId).toBe(result.orderId);
    expect(inventory?.heldCount).toBe(0);
  });

  it('resale checkout skips the buyer-owned oldest listing and reserves the next eligible listing', async () => {
    const t = convexTest();
    const buyerId = await createUser(
      t,
      'Buyer Seller',
      'buyerseller@example.com',
    );
    const otherSellerId = await createUser(
      t,
      'Other Seller',
      'other-seller@example.com',
    );
    const {eventId} = await createEventWithInventory(t, {
      totalTickets: 1,
      resaleEnabled: true,
    });

    const buyerListingId = await createResaleListing(t, {
      sellerId: buyerId,
      eventId,
    });
    const eligibleListingId = await createResaleListing(t, {
      sellerId: otherSellerId,
      eventId,
    });

    const asBuyer = t.withIdentity({subject: buyerId});
    const result = await asBuyer.mutation(api.orders.core.openResale, {
      eventId,
      tier: 'regular',
      totalAmount: 2500,
    });

    const order = await t.run(async (ctx) =>
      ctx.db.get('ticket_orders', result.orderId),
    );
    const buyerListing = await t.run(async (ctx) =>
      ctx.db.get('resale_listings', buyerListingId),
    );
    const eligibleListing = await t.run(async (ctx) =>
      ctx.db.get('resale_listings', eligibleListingId),
    );

    expect(order?.resaleListingId).toBe(eligibleListingId);
    expect(buyerListing?.status).toBe('listed');
    expect(eligibleListing?.status).toBe('pending');
    expect(eligibleListing?.pendingOrderId).toBe(result.orderId);
  });

  it('resale checkout requires an eligible listing for the requested tier', async () => {
    const t = convexTest();
    const sellerId = await createUser(
      t,
      'Regular Seller',
      'regular-seller@example.com',
    );
    const buyerId = await createUser(
      t,
      'Supporter Buyer',
      'supporter-buyer@example.com',
    );
    const {eventId} = await createEventWithInventory(t, {
      totalTickets: 1,
      resaleEnabled: true,
      supporterDefaultPrice: 5000,
    });

    await createResaleListing(t, {
      sellerId,
      eventId,
      tier: 'regular',
    });

    const asBuyer = t.withIdentity({subject: buyerId});
    await expect(
      asBuyer.mutation(api.orders.core.openResale, {
        eventId,
        tier: 'supporter',
        totalAmount: 5000,
      }),
    ).rejects.toThrow('No resale tickets are available');
  });

  it('resale checkout retry resumes the buyer own held listing instead of rejecting it', async () => {
    const t = convexTest();
    const sellerId = await createUser(
      t,
      'Resume Seller',
      'resume-seller@example.com',
    );
    const buyerId = await createUser(
      t,
      'Resume Buyer',
      'resume-buyer@example.com',
    );
    const {eventId} = await createEventWithInventory(t, {
      totalTickets: 1,
      resaleEnabled: true,
    });
    const listingId = await createResaleListing(t, {sellerId, eventId});
    const asBuyer = t.withIdentity({subject: buyerId});

    const first = await asBuyer.mutation(api.orders.core.openResale, {
      eventId,
      tier: 'regular',
      totalAmount: 2500,
    });

    // Buyer re-enters checkout (reload / retry) while their own hold still
    // pins the only listing to `pending`. Previously this threw
    // LISTING_UNAVAILABLE; it must now resume the same order.
    const second = await asBuyer.mutation(api.orders.core.openResale, {
      eventId,
      tier: 'regular',
      totalAmount: 2500,
    });

    expect(second.orderId).toBe(first.orderId);

    const listing = await t.run(async (ctx) =>
      ctx.db.get('resale_listings', listingId),
    );
    expect(listing?.status).toBe('pending');
    expect(listing?.pendingOrderId).toBe(first.orderId);
    expect(listing?.buyerId).toBe(buyerId);

    const openOrders = await t.run(async (ctx) =>
      ctx.db
        .query('ticket_orders')
        .withIndex('by_owner_user_event_state', (q) =>
          q.eq('userId', buyerId).eq('eventId', eventId).eq('state', 'open'),
        )
        .take(10),
    );
    expect(openOrders).toHaveLength(1);
    expect(openOrders[0]?._id).toBe(first.orderId);
  });

  it('resale checkout rejects a different buyer while the sole listing is held', async () => {
    const t = convexTest();
    const sellerId = await createUser(
      t,
      'Contested Seller',
      'contested-seller@example.com',
    );
    const firstBuyerId = await createUser(
      t,
      'First Buyer',
      'first-buyer@example.com',
    );
    const secondBuyerId = await createUser(
      t,
      'Second Buyer',
      'second-buyer@example.com',
    );
    const {eventId} = await createEventWithInventory(t, {
      totalTickets: 1,
      resaleEnabled: true,
    });
    const listingId = await createResaleListing(t, {sellerId, eventId});

    const firstResult = await t
      .withIdentity({subject: firstBuyerId})
      .mutation(api.orders.core.openResale, {
        eventId,
        tier: 'regular',
        totalAmount: 2500,
      });

    await expect(
      t
        .withIdentity({subject: secondBuyerId})
        .mutation(api.orders.core.openResale, {
          eventId,
          tier: 'regular',
          totalAmount: 2500,
        }),
    ).rejects.toThrow('No resale tickets are available');

    // The first buyer's hold is untouched by the rejected contender.
    const listing = await t.run(async (ctx) =>
      ctx.db.get('resale_listings', listingId),
    );
    expect(listing?.status).toBe('pending');
    expect(listing?.pendingOrderId).toBe(firstResult.orderId);
    expect(listing?.buyerId).toBe(firstBuyerId);
  });

  it('resale checkout retry stays rejected when the held listing is no longer pending', async () => {
    const t = convexTest();
    const sellerId = await createUser(
      t,
      'Sold Seller',
      'sold-seller@example.com',
    );
    const buyerId = await createUser(t, 'Sold Buyer', 'sold-buyer@example.com');
    const {eventId} = await createEventWithInventory(t, {
      totalTickets: 1,
      resaleEnabled: true,
    });
    const listingId = await createResaleListing(t, {sellerId, eventId});
    const asBuyer = t.withIdentity({subject: buyerId});

    await asBuyer.mutation(api.orders.core.openResale, {
      eventId,
      tier: 'regular',
      totalAmount: 2500,
    });

    // Simulate the listing leaving `pending` (e.g. it settled/sold to another
    // path) while the buyer's original order still exists. The resume path is
    // gated on the listing being pending, so the retry must not resurrect it —
    // and with no other `listed` listing the retry stays rejected.
    await t.mutation(api.testing.resale.setResaleListingStatus, {
      listingId,
      status: 'completed',
    });

    await expect(
      asBuyer.mutation(api.orders.core.openResale, {
        eventId,
        tier: 'regular',
        totalAmount: 2500,
      }),
    ).rejects.toThrow('No resale tickets are available');
  });

  it('resale settlement issues the buyer ticket with the canonical order link', async () => {
    const t = convexTest();
    const sellerId = await createUser(
      t,
      'Supporter Seller',
      'supporter-seller@example.com',
    );
    const buyerId = await createUser(
      t,
      'Supporter Buyer',
      'supporter@example.com',
    );
    const {eventId} = await createEventWithInventory(t, {
      totalTickets: 1,
      resaleEnabled: true,
      supporterDefaultPrice: 5000,
    });

    await createResaleListing(t, {
      sellerId,
      eventId,
      tier: 'supporter',
    });

    const asBuyer = t.withIdentity({subject: buyerId});
    const order = await asBuyer.mutation(api.orders.core.openResale, {
      eventId,
      tier: 'supporter',
      totalAmount: 5000,
    });

    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: order.orderId,
      stripePaymentIntentId: 'pi_resale_supporter',
      stripeChargeId: 'ch_resale_supporter',
      note: 'resale_test',
    });

    const buyerTickets = await t.run(async (ctx) =>
      ctx.db
        .query('tickets')
        .withIndex('by_user_event', (q) =>
          q.eq('userId', buyerId).eq('eventId', eventId),
        )
        .collect(),
    );

    const activeBuyerTickets = buyerTickets.filter(
      (ticket) => ticket.status === 'valid',
    );
    expect(activeBuyerTickets).toHaveLength(1);
    expect(activeBuyerTickets[0]?.tier).toBe('supporter');
    expect(activeBuyerTickets[0]?.orderId).toBe(order.orderId);
  });

  it('rejects resale settlement when the listing is no longer pending', async () => {
    const t = convexTest();
    const sellerId = await createUser(
      t,
      'Supporter Seller',
      'supporter-seller-2@example.com',
    );
    const buyerId = await createUser(
      t,
      'Supporter Buyer',
      'supporter-buyer-2@example.com',
    );
    const {eventId} = await createEventWithInventory(t, {
      totalTickets: 1,
      resaleEnabled: true,
      supporterDefaultPrice: 5000,
    });

    const listingId = await createResaleListing(t, {
      sellerId,
      eventId,
      tier: 'supporter',
    });

    const asBuyer = t.withIdentity({subject: buyerId});
    const order = await asBuyer.mutation(api.orders.core.openResale, {
      eventId,
      tier: 'supporter',
      totalAmount: 5000,
    });

    await t.run(async (ctx) => {
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- simulates a stale resale listing that was reopened outside the pending order path
      await ctx.db.patch('resale_listings', listingId, {
        status: 'listed',
        buyerId: undefined,
        pendingOrderId: undefined,
      });
    });

    const result = await t.action(
      internal.orders.core.settlePaidOrderFromStripe,
      {
        orderId: order.orderId,
        stripePaymentIntentId: 'pi_resale_supporter_not_pending',
        stripeChargeId: 'ch_resale_supporter_not_pending',
        note: 'resale_test',
      },
    );
    expect(result.state).toBe('released');

    const {buyerTickets, financialEvents} = await t.run(async (ctx) => ({
      buyerTickets: await ctx.db
        .query('tickets')
        .withIndex('by_user_event', (q) =>
          q.eq('userId', buyerId).eq('eventId', eventId),
        )
        .collect(),
      financialEvents: await ctx.db
        .query('order_financial_events')
        .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
        .collect(),
    }));
    expect(buyerTickets).toHaveLength(0);
    expect(
      financialEvents.some((event) => event.kind === 'payment_refunded'),
    ).toBe(true);
  });

  describe('resale settlement after a primary hold frees up', () => {
    // Resale checkout only opens while the event is sold out. Once the buyer
    // has reserved a listing and paid, an expired primary hold freeing a seat
    // must not block delivery of the resale ticket (or force a refund).
    async function setUpSoldOutResale(t: ReturnType<typeof convexTest>) {
      const sellerId = await createUser(
        t,
        'Resale Seller',
        'resale-seller-freed@example.com',
      );
      const primaryHolderId = await createUser(
        t,
        'Primary Holder',
        'primary-holder-freed@example.com',
      );
      const buyerId = await createUser(
        t,
        'Resale Buyer',
        'resale-buyer-freed@example.com',
      );
      const {eventId, inventoryId} = await createEventWithInventory(t, {
        totalTickets: 2,
        resaleEnabled: true,
      });

      // Seat 1: the seller's ticket, listed for resale.
      const listingId = await createResaleListing(t, {sellerId, eventId});

      // Seat 2: held by an open primary order, so the event is sold out.
      const primaryOrder = await t
        .withIdentity({subject: primaryHolderId})
        .mutation(api.orders.core.open, {
          eventId,
          quantity: 1,
          tier: 'regular',
          totalAmount: 2500,
        });

      const resaleOrder = await t
        .withIdentity({subject: buyerId})
        .mutation(api.orders.core.openResale, {
          eventId,
          tier: 'regular',
          totalAmount: 2500,
        });

      // The primary hold expires while the resale buyer is paying.
      await t.mutation(internal.orders.core.expire, {
        orderId: primaryOrder.orderId,
        force: true,
      });
      const inventory = await t.run(async (ctx) =>
        ctx.db.get('event_inventory', inventoryId),
      );
      expect(inventory?.heldCount).toBe(0);
      expect(inventory?.soldCount).toBe(1);

      return {buyerId, eventId, inventoryId, listingId, resaleOrder};
    }

    async function expectResaleDelivered(
      t: ReturnType<typeof convexTest>,
      args: {
        buyerId: Id<'users'>;
        eventId: Id<'events'>;
        inventoryId: Id<'event_inventory'>;
        listingId: Id<'resale_listings'>;
        orderId: Id<'ticket_orders'>;
      },
    ) {
      const {
        order,
        listing,
        sellerTicket,
        inventory,
        buyerTickets,
        financialEvents,
      } = await t.run(async (ctx) => {
        const listing = await ctx.db.get('resale_listings', args.listingId);
        return {
          order: await ctx.db.get('ticket_orders', args.orderId),
          listing,
          sellerTicket: listing
            ? await ctx.db.get('tickets', listing.ticketId)
            : null,
          inventory: await ctx.db.get('event_inventory', args.inventoryId),
          buyerTickets: await ctx.db
            .query('tickets')
            .withIndex('by_user_event', (q) =>
              q.eq('userId', args.buyerId).eq('eventId', args.eventId),
            )
            .collect(),
          financialEvents: await ctx.db
            .query('order_financial_events')
            .withIndex('by_order', (q) => q.eq('orderId', args.orderId))
            .collect(),
        };
      });

      expect(order?.state).toBe('completed');
      expect(order?.releaseReason).toBeUndefined();
      expect(listing?.status).toBe('completed');
      const validBuyerTickets = buyerTickets.filter(
        (ticket) => ticket.status === 'valid',
      );
      expect(validBuyerTickets).toHaveLength(1);
      expect(validBuyerTickets[0]?.orderId).toBe(args.orderId);
      // The seller's ticket is retired so the seat is not double-counted.
      expect(sellerTicket?.status).toBe('refunded');
      // Resale does not consume primary inventory.
      expect(inventory?.soldCount).toBe(1);
      expect(inventory?.heldCount).toBe(0);
      expect(
        financialEvents.some((event) => event.kind === 'payment_refunded'),
      ).toBe(false);
    }

    it('delivers the ticket for an open resale order', async () => {
      const t = convexTest();
      const {buyerId, eventId, inventoryId, listingId, resaleOrder} =
        await setUpSoldOutResale(t);

      const result = await t.action(
        internal.orders.core.settlePaidOrderFromStripe,
        {
          orderId: resaleOrder.orderId,
          stripePaymentIntentId: 'pi_resale_freed_open',
          stripeChargeId: 'ch_resale_freed_open',
          note: 'resale_test',
        },
      );

      expect(result.state).toBe('completed');
      await expectResaleDelivered(t, {
        buyerId,
        eventId,
        inventoryId,
        listingId,
        orderId: resaleOrder.orderId,
      });
    });

    it('delivers the ticket instead of refunding an expired resale order', async () => {
      const t = convexTest();
      const {buyerId, eventId, inventoryId, listingId, resaleOrder} =
        await setUpSoldOutResale(t);

      // The buyer's own checkout window lapses before the payment webhook
      // lands, which returns the listing to `listed`.
      await t.mutation(internal.orders.core.expire, {
        orderId: resaleOrder.orderId,
        force: true,
      });
      const reopenedListing = await t.run(async (ctx) =>
        ctx.db.get('resale_listings', listingId),
      );
      expect(reopenedListing?.status).toBe('listed');

      const result = await t.action(
        internal.orders.core.settlePaidOrderFromStripe,
        {
          orderId: resaleOrder.orderId,
          stripePaymentIntentId: 'pi_resale_freed_expired',
          stripeChargeId: 'ch_resale_freed_expired',
          note: 'resale_test',
        },
      );

      expect(result.state).toBe('completed');
      await expectResaleDelivered(t, {
        buyerId,
        eventId,
        inventoryId,
        listingId,
        orderId: resaleOrder.orderId,
      });
    });

    it('reopens the listing and never issues a ticket when an expired resale order cannot be finalized', async () => {
      const t = convexTest();
      const {buyerId, eventId, listingId, resaleOrder} =
        await setUpSoldOutResale(t);

      await t.mutation(internal.orders.core.expire, {
        orderId: resaleOrder.orderId,
        force: true,
      });
      const sellerTicketId = await t.run(async (ctx) => {
        const listing = await ctx.db.get('resale_listings', listingId);
        return listing!.ticketId;
      });
      // applyExternalRefund refunds tickets without touching their listing, so
      // a `listed` listing can sit on a refunded seller ticket.
      await t.mutation(api.testing.tickets.setTicketStatus, {
        ticketId: sellerTicketId,
        status: 'refunded',
      });

      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});
      let result;
      try {
        result = await t.mutation(
          internal.orders.core.prepareStripeOrderSettlement,
          {
            orderId: resaleOrder.orderId,
            stripePaymentIntentId: 'pi_resale_unfinalizable',
            stripeChargeId: 'ch_resale_unfinalizable',
            note: 'resale_test',
          },
        );
        // A known rejection of the late payment is a warning. Only an
        // unexpected failure escalates to an error.
        expect(warnSpy).toHaveBeenCalledWith(
          'orders',
          expect.stringContaining(resaleOrder.orderId),
          expect.anything(),
        );
        expect(errorSpy).not.toHaveBeenCalledWith(
          'orders',
          expect.anything(),
          expect.anything(),
        );
      } finally {
        warnSpy.mockRestore();
        errorSpy.mockRestore();
      }
      expect(result.outcome).toBe('refund_required');

      const afterRefund = await t.run(async (ctx) => ({
        order: await ctx.db.get('ticket_orders', resaleOrder.orderId),
        listing: await ctx.db.get('resale_listings', listingId),
      }));
      expect(afterRefund.order?.state).toBe('released');
      expect(afterRefund.order?.releaseReason).toBe('late_invalid');
      expect(afterRefund.listing?.status).toBe('listed');
      expect(afterRefund.listing?.pendingOrderId).toBeUndefined();

      // Before the reopen fix, a failed settlement left the listing `pending`
      // on this order until the stale-listing cron ran, and such rows can
      // still exist. Recreate that state with a valid seller ticket: a
      // redelivered webhook must still not complete the late_invalid order.
      await t.mutation(api.testing.resale.setResaleListingStatus, {
        listingId,
        status: 'pending',
        buyerId,
        pendingOrderId: resaleOrder.orderId,
      });
      await t.mutation(api.testing.tickets.setTicketStatus, {
        ticketId: sellerTicketId,
        status: 'valid',
      });
      const redelivery = await t.mutation(
        internal.orders.core.prepareStripeOrderSettlement,
        {
          orderId: resaleOrder.orderId,
          stripePaymentIntentId: 'pi_resale_unfinalizable',
          stripeChargeId: 'ch_resale_unfinalizable',
          note: 'resale_test_redelivery',
        },
      );
      // The first refund was never marked issued, so the redelivery still
      // asks for one; the Stripe idempotency key keeps it to a single refund.
      expect(redelivery.outcome).toBe('refund_required');

      const final = await t.run(async (ctx) => ({
        order: await ctx.db.get('ticket_orders', resaleOrder.orderId),
        listing: await ctx.db.get('resale_listings', listingId),
        buyerTickets: await ctx.db
          .query('tickets')
          .withIndex('by_user_event', (q) =>
            q.eq('userId', buyerId).eq('eventId', eventId),
          )
          .collect(),
      }));
      expect(final.order?.state).toBe('released');
      expect(final.order?.releaseReason).toBe('late_invalid');
      expect(final.buyerTickets).toHaveLength(0);
      // The redelivery is rejected before any write, so the listing keeps
      // its stale hold until the stale-listing cron reopens it.
      expect(final.listing?.status).toBe('pending');
      expect(final.listing?.pendingOrderId).toBe(resaleOrder.orderId);
    });

    // The seller pays for a real order, so the resale owes them a Stripe
    // refund that finalization queues on the stripePool workpool after the
    // ticket transfer. Returns with the buyer's resale order expired.
    async function setUpExpiredResaleWithPaidSeller(
      t: ReturnType<typeof convexTest>,
    ) {
      const sellerId = await createUser(
        t,
        'Paid Seller',
        'resale-seller-paid@example.com',
      );
      const primaryHolderId = await createUser(
        t,
        'Primary Holder',
        'primary-holder-paid@example.com',
      );
      const buyerId = await createUser(
        t,
        'Resale Buyer',
        'resale-buyer-paid@example.com',
      );
      const {eventId} = await createEventWithInventory(t, {
        totalTickets: 2,
        resaleEnabled: true,
      });

      // Seat 1: the seller's paid ticket, listed for resale.
      const sellerOrder = await t
        .withIdentity({subject: sellerId})
        .mutation(api.orders.core.open, {
          eventId,
          quantity: 1,
          tier: 'regular',
          totalAmount: 2500,
        });
      await t.action(internal.orders.core.settlePaidOrderFromStripe, {
        orderId: sellerOrder.orderId,
        stripePaymentIntentId: 'pi_resale_paid_seller',
        stripeChargeId: 'ch_resale_paid_seller',
        note: 'resale_test',
      });
      const sellerTicketId = await t.run(async (ctx) => {
        const ticket = await ctx.db
          .query('tickets')
          .withIndex('by_order', (q) => q.eq('orderId', sellerOrder.orderId))
          .unique();
        return ticket!._id;
      });
      const listingId = await t.mutation(api.testing.resale.seedResaleListing, {
        ticketId: sellerTicketId,
        eventId,
        sellerId,
        status: 'listed',
      });

      // Seat 2: an open primary hold keeps the event sold out.
      await t
        .withIdentity({subject: primaryHolderId})
        .mutation(api.orders.core.open, {
          eventId,
          quantity: 1,
          tier: 'regular',
          totalAmount: 2500,
        });
      const resaleOrder = await t
        .withIdentity({subject: buyerId})
        .mutation(api.orders.core.openResale, {
          eventId,
          tier: 'regular',
          totalAmount: 2500,
        });
      await t.mutation(internal.orders.core.expire, {
        orderId: resaleOrder.orderId,
        force: true,
      });

      return {
        buyerId,
        eventId,
        listingId,
        resaleOrder,
        sellerOrderId: sellerOrder.orderId,
        sellerTicketId,
      };
    }

    async function countQueuedSellerRefunds(
      t: ReturnType<typeof convexTest>,
    ): Promise<number> {
      return await t.runInComponent('stripePool', async (ctx) => {
        const {db} = ctx as {
          db: {query: (table: 'work') => {collect: () => Promise<unknown[]>}};
        };
        return (await db.query('work').collect()).length;
      });
    }

    it('queues the seller refund when an expired resale order with a paid seller completes', async () => {
      const t = convexTest();
      const {buyerId, eventId, listingId, resaleOrder, sellerTicketId} =
        await setUpExpiredResaleWithPaidSeller(t);

      const result = await t.mutation(
        internal.orders.core.prepareStripeOrderSettlement,
        {
          orderId: resaleOrder.orderId,
          stripePaymentIntentId: 'pi_resale_paid_seller_ok',
          stripeChargeId: 'ch_resale_paid_seller_ok',
          note: 'resale_test',
        },
      );
      expect(result.outcome).toBe('completed');

      const after = await t.run(async (ctx) => ({
        listing: await ctx.db.get('resale_listings', listingId),
        sellerTicket: await ctx.db.get('tickets', sellerTicketId),
        buyerTickets: await ctx.db
          .query('tickets')
          .withIndex('by_user_event', (q) =>
            q.eq('userId', buyerId).eq('eventId', eventId),
          )
          .collect(),
      }));
      expect(after.listing?.status).toBe('completed');
      expect(after.listing?.sellerRefundState).toBe('pending');
      expect(after.sellerTicket?.status).toBe('refunded');
      expect(after.buyerTickets).toHaveLength(1);
      // The nested mutation's workpool write commits with the parent.
      expect(await countQueuedSellerRefunds(t)).toBe(1);
    });

    it('rolls back the ticket transfer when an expired resale order fails after it', async () => {
      const t = convexTest();
      const {
        buyerId,
        eventId,
        listingId,
        resaleOrder,
        sellerOrderId,
        sellerTicketId,
      } = await setUpExpiredResaleWithPaidSeller(t);

      // Fail after the seller refund is really queued, so the rollback has
      // tickets, the listing hold and a workpool item to undo.
      const enqueueSellerRefund = stripePool.enqueueAction.bind(stripePool);
      const enqueueSpy = vi
        .spyOn(stripePool, 'enqueueAction')
        .mockImplementationOnce(async (...args) => {
          await enqueueSellerRefund(...args);
          throw new Error('failed after queueing the seller refund');
        });
      const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});
      let result;
      try {
        result = await t.mutation(
          internal.orders.core.prepareStripeOrderSettlement,
          {
            orderId: resaleOrder.orderId,
            stripePaymentIntentId: 'pi_resale_rollback',
            stripeChargeId: 'ch_resale_rollback',
            note: 'resale_test',
          },
        );
        expect(enqueueSpy).toHaveBeenCalledTimes(1);
        // An unexpected failure is logged as an error with its cause, so a
        // bug-driven refund stands out from an ordinary late payment.
        expect(errorSpy).toHaveBeenCalledWith(
          'orders',
          expect.stringContaining(resaleOrder.orderId),
          expect.objectContaining({
            message: 'failed after queueing the seller refund',
          }),
        );
      } finally {
        enqueueSpy.mockRestore();
        errorSpy.mockRestore();
      }
      expect(result.outcome).toBe('refund_required');
      expect(result.refundedAmountCents).toBe(2500);

      const after = await t.run(async (ctx) => ({
        order: await ctx.db.get('ticket_orders', resaleOrder.orderId),
        listing: await ctx.db.get('resale_listings', listingId),
        sellerTicket: await ctx.db.get('tickets', sellerTicketId),
        buyerTickets: await ctx.db
          .query('tickets')
          .withIndex('by_user_event', (q) =>
            q.eq('userId', buyerId).eq('eventId', eventId),
          )
          .collect(),
        financialEvents: await ctx.db
          .query('order_financial_events')
          .withIndex('by_order', (q) => q.eq('orderId', resaleOrder.orderId))
          .collect(),
        sellerFinancialEvents: await ctx.db
          .query('order_financial_events')
          .withIndex('by_order', (q) => q.eq('orderId', sellerOrderId))
          .collect(),
      }));
      // The buyer is refunded, so no ticket may survive for them and the
      // seller keeps theirs.
      expect(after.buyerTickets).toHaveLength(0);
      expect(after.sellerTicket?.status).toBe('valid');
      expect(after.listing?.status).toBe('listed');
      expect(after.listing?.pendingOrderId).toBeUndefined();
      expect(after.listing?.buyerId).toBeUndefined();
      // The seller is not refunded for a sale that never happened.
      expect(await countQueuedSellerRefunds(t)).toBe(0);
      expect(after.sellerFinancialEvents.map((event) => event.kind)).toEqual([
        'payment_captured',
      ]);
      // The late-invalid refund is still recorded.
      expect(after.order?.state).toBe('released');
      expect(after.order?.releaseReason).toBe('late_invalid');
      expect(after.financialEvents.map((event) => event.kind)).toEqual([
        'late_payment_after_release',
      ]);
    });
  });

  it('settles late invalid payments by refunding instead of issuing tickets', async () => {
    const t = convexTest();
    const originalIsTest = process.env['IS_TEST'];
    process.env['IS_TEST'] = 'true';
    const firstBuyerId = await createUser(
      t,
      'First Buyer',
      'first@example.com',
    );
    const secondBuyerId = await createUser(
      t,
      'Second Buyer',
      'second@example.com',
    );
    const {eventId, inventoryId} = await createEventWithInventory(t, {
      totalTickets: 1,
    });

    const firstBuyer = t.withIdentity({subject: firstBuyerId});
    const secondBuyer = t.withIdentity({subject: secondBuyerId});

    try {
      const firstOrder = await firstBuyer.mutation(api.orders.core.open, {
        eventId,
        quantity: 1,
        tier: 'regular',
        totalAmount: 2500,
      });
      await t.mutation(internal.orders.core.expire, {
        orderId: firstOrder.orderId,
        force: true,
      });

      const secondOrder = await secondBuyer.mutation(api.orders.core.open, {
        eventId,
        quantity: 1,
        tier: 'regular',
        totalAmount: 2500,
      });
      await t.action(internal.orders.core.settlePaidOrderFromStripe, {
        orderId: secondOrder.orderId,
        stripePaymentIntentId: 'pi_live_second',
        stripeChargeId: 'ch_live_second',
        note: 'second_payment',
      });

      await t.action(internal.orders.core.settlePaidOrderFromStripe, {
        orderId: firstOrder.orderId,
        stripePaymentIntentId: 'pi_late_first',
        stripeChargeId: 'ch_late_first',
        note: 'late_payment',
      });

      const lateOrder = await t.run(async (ctx) =>
        ctx.db.get('ticket_orders', firstOrder.orderId),
      );
      const lateEvents = await t.run(async (ctx) =>
        ctx.db
          .query('order_financial_events')
          .withIndex('by_order', (q) => q.eq('orderId', firstOrder.orderId))
          .collect(),
      );
      const inventory = await t.run(async (ctx) =>
        ctx.db.get('event_inventory', inventoryId),
      );
      const lateTickets = await t.run(async (ctx) =>
        ctx.db
          .query('tickets')
          .withIndex('by_order', (q) => q.eq('orderId', firstOrder.orderId))
          .collect(),
      );

      expect(lateOrder?.state).toBe('released');
      expect(lateOrder?.releaseReason).toBe('late_invalid');
      expect(lateTickets).toHaveLength(0);
      expect(inventory?.soldCount).toBe(1);
      expect(lateEvents.map((event) => event.kind)).toEqual([
        'late_payment_after_release',
        'payment_refunded',
      ]);
      expect(lateEvents[1]?.stripeRefundId).toBeDefined();
    } finally {
      if (originalIsTest === undefined) {
        delete process.env['IS_TEST'];
      } else {
        process.env['IS_TEST'] = originalIsTest;
      }
    }
  });

  it('scheduler-fired expiry releases the hold without operator intervention', async () => {
    // Production expiry is driven by the scheduler registered inside
    // openPrimaryOrderState — ORDER_RELEASE_GRACE_MS after expiresAt. Other
    // tests call internal.orders.core.expire directly; this one exercises the real
    // scheduled path so a regression in the scheduler registration or
    // releaseOpenOrder idempotency guard would surface.
    vi.useFakeTimers();
    try {
      const t = convexTest();
      const userId = await createUser(
        t,
        'Scheduler Buyer',
        'scheduler@example.com',
      );
      const {eventId, inventoryId} = await createEventWithInventory(t, {
        totalTickets: 10,
      });
      const asUser = t.withIdentity({subject: userId});

      const order = await asUser.mutation(api.orders.core.open, {
        eventId,
        quantity: 2,
        tier: 'regular',
        totalAmount: 5000,
      });

      const beforeExpiry = await t.run(async (ctx) =>
        ctx.db.get('event_inventory', inventoryId),
      );
      expect(beforeExpiry?.heldCount).toBe(2);

      // Fast-forward well past the grace period; the scheduler's expire
      // callback should fire and release the hold.
      vi.advanceTimersByTime(24 * 60 * 60 * 1000);
      await finishAllScheduledFunctions(t);

      const releasedOrder = await t.run(async (ctx) =>
        ctx.db.get('ticket_orders', order.orderId),
      );
      const afterExpiry = await t.run(async (ctx) =>
        ctx.db.get('event_inventory', inventoryId),
      );

      expect(releasedOrder?.state).toBe('released');
      expect(releasedOrder?.releaseReason).toBe('expired');
      expect(afterExpiry?.heldCount).toBe(0);
      expect(afterExpiry?.soldCount).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reschedules expiry when checkout extends the reservation past the original job', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'));

    try {
      const t = convexTest();
      const userId = await createUser(
        t,
        'Extended Reservation Buyer',
        'extended-reservation@example.com',
      );
      const {eventId, inventoryId} = await createEventWithInventory(t, {
        totalTickets: 10,
      });
      const asUser = t.withIdentity({subject: userId});

      const order = await asUser.mutation(api.orders.core.open, {
        eventId,
        quantity: 2,
        tier: 'regular',
        totalAmount: 5000,
      });
      const extendedExpiresAt = Date.now() + 60 * 60 * 1000;

      await t.run(async (ctx) => {
        // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Force the exact checkout-extension race: scheduled job fires before the extended reservation expires.
        await ctx.db.patch('ticket_orders', order.orderId, {
          expiresAt: extendedExpiresAt,
        });
      });

      vi.advanceTimersByTime(32 * 60 * 1000 + 1);
      await finishAllScheduledFunctions(t);

      let currentOrder = await t.run(async (ctx) =>
        ctx.db.get('ticket_orders', order.orderId),
      );
      let inventory = await t.run(async (ctx) =>
        ctx.db.get('event_inventory', inventoryId),
      );
      expect(currentOrder?.state).toBe('open');
      expect(inventory?.heldCount).toBe(2);

      vi.advanceTimersByTime(60 * 60 * 1000 + ORDER_RELEASE_GRACE_MS);
      await finishAllScheduledFunctions(t);

      currentOrder = await t.run(async (ctx) =>
        ctx.db.get('ticket_orders', order.orderId),
      );
      inventory = await t.run(async (ctx) =>
        ctx.db.get('event_inventory', inventoryId),
      );
      expect(currentOrder?.state).toBe('released');
      expect(currentOrder?.releaseReason).toBe('expired');
      expect(inventory?.heldCount).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('full lifecycle: open → settle moves held → sold atomically and creates valid tickets', async () => {
    // Covers the canonical sale path end-to-end so a regression in either the
    // inventory transition or ticket insertion side trips this test.
    const t = convexTest();
    const userId = await createUser(t, 'Lifecycle Buyer', 'life@example.com');
    const {eventId, inventoryId} = await createEventWithInventory(t, {
      totalTickets: 10,
    });
    const asUser = t.withIdentity({subject: userId});

    const order = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 3,
      tier: 'regular',
      totalAmount: 7500,
    });

    // Mid-order assertion: inventory reflects a live hold, nothing sold yet.
    let inventory = await t.run(async (ctx) =>
      ctx.db.get('event_inventory', inventoryId),
    );
    expect(inventory?.heldCount).toBe(3);
    expect(inventory?.soldCount).toBe(0);

    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: order.orderId,
      stripePaymentIntentId: 'pi_lifecycle',
      stripeChargeId: 'ch_lifecycle',
      note: 'lifecycle_settle',
    });

    inventory = await t.run(async (ctx) =>
      ctx.db.get('event_inventory', inventoryId),
    );
    const completedOrder = await t.run(async (ctx) =>
      ctx.db.get('ticket_orders', order.orderId),
    );
    const tickets = await t.run(async (ctx) =>
      ctx.db
        .query('tickets')
        .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
        .collect(),
    );

    expect(completedOrder?.state).toBe('completed');
    // soldCount and heldCount move as a pair — the invariant that protects
    // remaining = total - sold - held.
    expect(inventory?.heldCount).toBe(0);
    expect(inventory?.soldCount).toBe(3);
    // Ticket count must match the inventory transition — same quantity, no drift.
    expect(tickets).toHaveLength(3);
    expect(tickets.every((ticket) => ticket.status === 'valid')).toBe(true);
    expect(tickets.some((ticket) => 'paymentId' in ticket)).toBe(false);
  });

  it('rejects settlement for another session before issuing tickets', async () => {
    const t = convexTest();
    const {eventId} = await createEventWithInventory(t);
    const {sessionToken} = await createGuestSession(t);
    const {orderId} = await openGuestHold(t, sessionToken, eventId);
    await t.mutation(internal.orders.core.bindCheckoutSession, {
      orderId,
      stripeCheckoutSessionId: 'cs_bound',
    });

    await expect(
      t.mutation(internal.orders.core.prepareStripeOrderSettlement, {
        orderId,
        stripeCheckoutSessionId: 'cs_other',
        stripePaymentIntentId: 'pi_other',
      }),
    ).rejects.toThrow();
    const order = await t.run((ctx) => ctx.db.get('ticket_orders', orderId));
    expect(order?.state).toBe('open');
    expect(order?.stripeCheckoutSessionId).toBe('cs_bound');
    expect(order?.stripePaymentIntentId).toBeUndefined();
  });

  it('completion preserves the checkout session id for webhook-first buyer sync', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Webhook First Buyer',
      'webhook-first@example.com',
    );
    const {eventId} = await createEventWithInventory(t, {
      totalTickets: 10,
    });
    const asUser = t.withIdentity({subject: userId});

    const order = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    });

    await t.mutation(internal.orders.core.bindCheckoutSession, {
      orderId: order.orderId,
      stripeCheckoutSessionId: 'cs_webhook_first',
    });
    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: order.orderId,
      stripePaymentIntentId: 'pi_webhook_first',
      stripeChargeId: 'ch_webhook_first',
      note: 'webhook_first_regression',
    });
    await expect(
      t.mutation(internal.orders.core.prepareStripeOrderSettlement, {
        orderId: order.orderId,
        stripeCheckoutSessionId: 'cs_webhook_first',
        stripePaymentIntentId: 'pi_conflicting',
      }),
    ).rejects.toThrow();

    const completedOrder = await t.run(async (ctx) =>
      ctx.db.get('ticket_orders', order.orderId),
    );

    expect(completedOrder?.state).toBe('completed');
    expect(completedOrder?.stripeCheckoutSessionId).toBe('cs_webhook_first');
    expect(completedOrder?.stripePaymentIntentId).toBe('pi_webhook_first');
    expect(completedOrder?.stripeChargeId).toBe('ch_webhook_first');
  });

  it('rejects a released primary order before any write unless the caller opts in', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Guard Buyer',
      'primary-guard@example.com',
    );
    const {eventId, inventoryId} = await createEventWithInventory(t, {
      totalTickets: 5,
    });
    const order = await t
      .withIdentity({subject: userId})
      .mutation(api.orders.core.open, {
        eventId,
        quantity: 1,
        tier: 'regular',
        totalAmount: 2500,
      });
    await t.mutation(internal.orders.core.expire, {
      orderId: order.orderId,
      force: true,
    });

    await expect(
      t.run(async (ctx) =>
        completePrimaryOrderState(ctx, {orderId: order.orderId}),
      ),
    ).rejects.toThrow('Released orders complete through');

    const after = await t.run(async (ctx) => ({
      order: await ctx.db.get('ticket_orders', order.orderId),
      inventory: await ctx.db.get('event_inventory', inventoryId),
      tickets: await ctx.db
        .query('tickets')
        .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
        .collect(),
    }));
    expect(after.order?.state).toBe('released');
    expect(after.order?.releaseReason).toBe('expired');
    expect(after.inventory?.soldCount).toBe(0);
    expect(after.tickets).toHaveLength(0);
  });

  it('rejects a released resale order before any write unless the caller opts in', async () => {
    const t = convexTest();
    const sellerId = await createUser(
      t,
      'Guard Seller',
      'resale-guard-seller@example.com',
    );
    const buyerId = await createUser(
      t,
      'Guard Resale Buyer',
      'resale-guard-buyer@example.com',
    );
    const {eventId} = await createEventWithInventory(t, {
      totalTickets: 1,
      resaleEnabled: true,
    });
    const listingId = await createResaleListing(t, {sellerId, eventId});
    const order = await t
      .withIdentity({subject: buyerId})
      .mutation(api.orders.core.openResale, {
        eventId,
        tier: 'regular',
        totalAmount: 2500,
      });
    await t.mutation(internal.orders.core.expire, {
      orderId: order.orderId,
      force: true,
    });

    await expect(
      t.run(async (ctx) =>
        completeResaleOrderState(ctx, {orderId: order.orderId}),
      ),
    ).rejects.toThrow('Released orders complete through');

    const after = await t.run(async (ctx) => ({
      listing: await ctx.db.get('resale_listings', listingId),
      buyerTickets: await ctx.db
        .query('tickets')
        .withIndex('by_user_event', (q) =>
          q.eq('userId', buyerId).eq('eventId', eventId),
        )
        .collect(),
    }));
    // The listing is not re-acquired for the released order.
    expect(after.listing?.status).toBe('listed');
    expect(after.listing?.pendingOrderId).toBeUndefined();
    expect(after.buyerTickets).toHaveLength(0);
  });

  it('requires a refund when intervening free, paid, or held tickets leave too little room under the buyer limit', async () => {
    vi.useFakeTimers();
    try {
      const start = new Date('2030-06-01T12:00:00.000Z').getTime();
      vi.setSystemTime(start);
      const t = convexTest();
      const userId = await createUser(t, 'Buyer', 'late-limit@example.com');
      const buyer = t.withIdentity({subject: userId});
      const eventId = await createMixedTierEvent(t, 4);
      const {orderId} = await buyer.mutation(api.orders.core.open, {
        eventId,
        quantity: 2,
        tier: 'regular',
        totalAmount: 5000,
      });
      await t.mutation(internal.orders.core.expire, {orderId, force: true});

      await buyer.mutation(api.orders.core.claimFreeTicket, {
        eventId,
        quantity: 1,
        tier: 'free',
        idempotencyKey: 'free-after-expiry',
      });
      const paid = await buyer.mutation(api.orders.core.open, {
        eventId,
        quantity: 1,
        tier: 'regular',
        totalAmount: 2500,
      });
      await t.mutation(internal.orders.core.prepareStripeOrderSettlement, {
        orderId: paid.orderId,
        stripePaymentIntentId: 'pi_after_expiry',
      });
      // Advance past the 2/min orderOpen bucket before opening an active hold.
      vi.setSystemTime(start + 31_000);
      await buyer.mutation(api.orders.core.open, {
        eventId,
        quantity: 1,
        tier: 'regular',
        totalAmount: 2500,
        acknowledgedPaidOrderId: paid.orderId,
      });

      const late = await t.mutation(
        internal.orders.core.prepareStripeOrderSettlement,
        {
          orderId,
          stripePaymentIntentId: 'pi_late_limit',
        },
      );
      expect(late.outcome).toBe('refund_required');
      expect(late.refundedAmountCents).toBe(5000);
      const tickets = await t.run((ctx) =>
        ctx.db
          .query('tickets')
          .withIndex('by_user_event', (q) =>
            q.eq('userId', userId).eq('eventId', eventId),
          )
          .collect(),
      );
      expect(tickets).toHaveLength(2);
      expect(tickets.some((ticket) => ticket.orderId === orderId)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('requires a refund when an expired resale payment would exceed the buyer limit', async () => {
    const t = convexTest();
    const sellerId = await createUser(
      t,
      'Resale Limit Seller',
      'resale-limit-seller@example.com',
    );
    const buyerId = await createUser(
      t,
      'Resale Limit Buyer',
      'resale-limit-buyer@example.com',
    );
    const {eventId} = await createEventWithInventory(t, {
      totalTickets: 2,
      soldCount: 2,
      maxTicketsPerUser: 1,
      resaleEnabled: true,
      supporterDefaultPrice: 3000,
    });
    const listingId = await createResaleListing(t, {
      sellerId,
      eventId,
      tier: 'regular',
    });
    const buyer = t.withIdentity({subject: buyerId});

    const resaleOrder = await buyer.mutation(api.orders.core.openResale, {
      eventId,
      tier: 'regular',
      totalAmount: 2500,
    });
    await t.mutation(internal.orders.core.expire, {
      orderId: resaleOrder.orderId,
      force: true,
    });

    // Buyer acquires a different tier's listing so `listingId` stays listed
    // and only the per-buyer ticket limit blocks late fulfillment.
    await createResaleListing(t, {sellerId, eventId, tier: 'supporter'});
    const secondResale = await buyer.mutation(api.orders.core.openResale, {
      eventId,
      tier: 'supporter',
      totalAmount: 3000,
    });
    await t.mutation(internal.orders.core.prepareStripeOrderSettlement, {
      orderId: secondResale.orderId,
      stripePaymentIntentId: 'pi_resale_within_limit',
    });

    const late = await t.mutation(
      internal.orders.core.prepareStripeOrderSettlement,
      {
        orderId: resaleOrder.orderId,
        stripePaymentIntentId: 'pi_resale_over_limit',
      },
    );
    expect(late.outcome).toBe('refund_required');
    expect(late.refundedAmountCents).toBe(2500);

    const after = await t.run(async (ctx) => ({
      listing: await ctx.db.get('resale_listings', listingId),
      buyerTickets: await ctx.db
        .query('tickets')
        .withIndex('by_user_event', (q) =>
          q.eq('userId', buyerId).eq('eventId', eventId),
        )
        .collect(),
    }));
    expect(after.listing?.status).toBe('listed');
    expect(after.buyerTickets).toHaveLength(1);
    expect(after.buyerTickets[0]?.orderId).toBe(secondResale.orderId);
  });

  it('throttles sweepCheckoutSessions per order so an outage does not enqueue duplicate stripePool jobs every minute', async () => {
    vi.useFakeTimers();
    const enqueueSpy = vi
      .spyOn(stripePool, 'enqueueActionBatch')
      .mockResolvedValue([]);
    try {
      const start = new Date('2030-06-01T12:00:00.000Z').getTime();
      vi.setSystemTime(start);
      const t = convexTest();
      const {eventId} = await createEventWithInventory(t);
      const {sessionToken} = await createGuestSession(t);
      const {orderId} = await openGuestHold(t, sessionToken, eventId);
      await t.mutation(internal.orders.core.bindCheckoutSession, {
        orderId,
        stripeCheckoutSessionId: 'cs_sweep_cooldown',
      });

      // Advance past expiry so the order enters the sweep.
      vi.setSystemTime(start + 35 * 60_000);
      await t.mutation(internal.orders.core.sweepCheckoutSessions, {});
      expect(enqueueSpy).toHaveBeenCalledTimes(1);

      // One minute later (inside the 2-minute cooldown): must NOT re-enqueue.
      vi.setSystemTime(start + 36 * 60_000);
      await t.mutation(internal.orders.core.sweepCheckoutSessions, {});
      expect(enqueueSpy).toHaveBeenCalledTimes(1);

      // Two minutes after the first attempt: eligible to retry once more.
      vi.setSystemTime(start + 37 * 60_000);
      await t.mutation(internal.orders.core.sweepCheckoutSessions, {});
      expect(enqueueSpy).toHaveBeenCalledTimes(2);
    } finally {
      enqueueSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('closes a needs_review session and releases its hold when forced expire matches the bound session ID', async () => {
    const t = convexTest();
    const {eventId, inventoryId} = await createEventWithInventory(t);
    const {sessionToken} = await createGuestSession(t);
    const {orderId} = await openGuestHold(t, sessionToken, eventId);
    await t.mutation(internal.orders.core.bindCheckoutSession, {
      orderId,
      stripeCheckoutSessionId: 'cs_missing_404',
    });
    await t.mutation(internal.orders.core.flagCheckoutForReview, {
      orderId,
      stripeCheckoutSessionId: 'cs_missing_404',
    });

    await t.mutation(internal.orders.core.expire, {
      orderId,
      force: true,
      stripeCheckoutSessionId: 'cs_missing_404',
    });

    const [order, inventory] = await t.run(async (ctx) => [
      await ctx.db.get('ticket_orders', orderId),
      await ctx.db.get('event_inventory', inventoryId),
    ]);
    expect(order).toMatchObject({
      state: 'released',
      releaseReason: 'expired',
      stripeCheckoutSessionState: 'closed',
    });
    expect(inventory?.heldCount).toBe(0);
  });

  it('rolls back a late primary completion that fails after issuing tickets', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Rollback Buyer',
      'primary-rollback@example.com',
    );
    const {eventId, inventoryId} = await createEventWithInventory(t, {
      totalTickets: 5,
    });
    const order = await t
      .withIdentity({subject: userId})
      .mutation(api.orders.core.open, {
        eventId,
        quantity: 2,
        tier: 'regular',
        totalAmount: 5000,
      });
    await t.mutation(internal.orders.core.expire, {
      orderId: order.orderId,
      force: true,
    });

    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});
    broadcastCatchupFailure.error = new Error('broadcast catch-up failed');
    let result;
    try {
      result = await t.mutation(
        internal.orders.core.prepareStripeOrderSettlement,
        {
          orderId: order.orderId,
          stripePaymentIntentId: 'pi_primary_rollback',
          stripeChargeId: 'ch_primary_rollback',
          note: 'primary_rollback',
        },
      );
      // Proves the failure was the injected one, which runs after inventory,
      // order state and tickets are written.
      expect(errorSpy).toHaveBeenCalledWith(
        'orders',
        expect.stringContaining(order.orderId),
        expect.objectContaining({message: 'broadcast catch-up failed'}),
      );
    } finally {
      broadcastCatchupFailure.error = null;
      errorSpy.mockRestore();
    }
    expect(result.outcome).toBe('refund_required');
    expect(result.refundedAmountCents).toBe(5000);

    const after = await t.run(async (ctx) => ({
      order: await ctx.db.get('ticket_orders', order.orderId),
      inventory: await ctx.db.get('event_inventory', inventoryId),
      tickets: await ctx.db
        .query('tickets')
        .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
        .collect(),
      financialEvents: await ctx.db
        .query('order_financial_events')
        .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
        .collect(),
    }));
    // The buyer is refunded, so no ticket and no sold seat may survive.
    expect(after.tickets).toHaveLength(0);
    expect(after.inventory?.soldCount).toBe(0);
    expect(after.inventory?.heldCount).toBe(0);
    expect(after.order?.state).toBe('released');
    expect(after.order?.releaseReason).toBe('late_invalid');
    expect(after.financialEvents.map((event) => event.kind)).toEqual([
      'late_payment_after_release',
    ]);
  });

  it('expired-then-paid recovery: releases hold, then completing adds soldCount without re-decrementing heldCount', async () => {
    // Simulates the Stripe race: order expired locally, webhook arrives later
    // confirming payment. completePrimaryOrderState takes the releaseReason='expired'
    // branch which only increments soldCount — correct because releaseOpenOrder
    // already decremented heldCount at expiry time.
    const t = convexTest();
    const userId = await createUser(
      t,
      'Recovery Buyer',
      'recovery@example.com',
    );
    const {eventId, inventoryId} = await createEventWithInventory(t, {
      totalTickets: 5,
    });
    const asUser = t.withIdentity({subject: userId});

    const order = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 2,
      tier: 'regular',
      totalAmount: 5000,
    });

    // Simulate expiry: heldCount should drop back to 0.
    await t.mutation(internal.orders.core.expire, {
      orderId: order.orderId,
      force: true,
    });

    const postExpireInventory = await t.run(async (ctx) =>
      ctx.db.get('event_inventory', inventoryId),
    );
    const expiredOrder = await t.run(async (ctx) =>
      ctx.db.get('ticket_orders', order.orderId),
    );
    expect(expiredOrder?.state).toBe('released');
    expect(expiredOrder?.releaseReason).toBe('expired');
    expect(postExpireInventory?.heldCount).toBe(0);
    expect(postExpireInventory?.soldCount).toBe(0);

    // Late Stripe webhook arrives. completePrimaryOrderState must handle this
    // path without double-decrementing heldCount (would underflow past 0) and
    // without leaving the order stuck in 'released'.
    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: order.orderId,
      stripePaymentIntentId: 'pi_recovery_late',
      stripeChargeId: 'ch_recovery_late',
      note: 'expired_recovery',
    });

    const recoveredOrder = await t.run(async (ctx) =>
      ctx.db.get('ticket_orders', order.orderId),
    );
    const finalInventory = await t.run(async (ctx) =>
      ctx.db.get('event_inventory', inventoryId),
    );
    const recoveredTickets = await t.run(async (ctx) =>
      ctx.db
        .query('tickets')
        .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
        .collect(),
    );

    expect(recoveredOrder?.state).toBe('completed');
    expect(finalInventory?.heldCount).toBe(0);
    expect(finalInventory?.soldCount).toBe(2);
    expect(recoveredTickets).toHaveLength(2);
    expect(recoveredTickets.every((ticket) => ticket.status === 'valid')).toBe(
      true,
    );
  });

  it('getManagementSummary public query surfaces canonical inventory shape', async () => {
    // Exercises the public reactive query end-to-end so the auth gate
    // cannot silently regress the canonical
    // sold/held/remaining/isSoldOut/totalTickets contract.
    const t = convexTest();
    const adminId = await createRootAdmin(
      t,
      'Action Admin',
      'action-admin@example.com',
    );
    const holdingBuyerId = await createUser(
      t,
      'Action Holder',
      'action-hold@example.com',
    );
    const payingBuyerId = await createUser(
      t,
      'Action Payer',
      'action-pay@example.com',
    );
    const {eventId} = await createEventWithInventory(t, {
      totalTickets: 10,
      maxTicketsPerUser: 10,
    });
    const asHoldingBuyer = t.withIdentity({subject: holdingBuyerId});
    const asPayingBuyer = t.withIdentity({subject: payingBuyerId});
    const asAdmin = t.withIdentity({subject: adminId});

    await asHoldingBuyer.mutation(api.orders.core.open, {
      eventId,
      quantity: 7,
      tier: 'regular',
      totalAmount: 17500,
    });
    const soldOrder = await asPayingBuyer.mutation(api.orders.core.open, {
      eventId,
      quantity: 3,
      tier: 'regular',
      totalAmount: 7500,
    });
    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: soldOrder.orderId,
      stripePaymentIntentId: 'pi_action_sold',
      stripeChargeId: 'ch_action_sold',
      note: 'action_sold',
    });

    const data = await asAdmin.query(
      api.events.management.getManagementSummary,
      {
        eventId,
      },
    );

    expect(data.soldCount).toBe(3);
    expect(data.heldCount).toBe(7);
    expect(data.remainingCount).toBe(0);
    expect(data.isSoldOut).toBe(true);
    expect(data.totalTickets).toBe(10);
  });

  it('applies external refunds incrementally instead of revoking every ticket at once', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Refund Buyer', 'refund@example.com');
    const {eventId, inventoryId} = await createEventWithInventory(t, {
      totalTickets: 5,
    });
    const asUser = t.withIdentity({subject: userId});

    const order = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 2,
      tier: 'regular',
      totalAmount: 5000,
    });
    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: order.orderId,
      stripePaymentIntentId: 'pi_partial_refund',
      stripeChargeId: 'ch_partial_refund',
      note: 'initial_payment',
    });

    await t.mutation(internal.orders.core.applyExternalRefund, {
      orderId: order.orderId,
      refundedAmountCents: 2500,
      stripeRefundId: 're_partial_1',
    });

    let tickets = await t.run(async (ctx) =>
      ctx.db
        .query('tickets')
        .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
        .collect(),
    );
    let inventory = await t.run(async (ctx) =>
      ctx.db.get('event_inventory', inventoryId),
    );
    let financialEvents = await t.run(async (ctx) =>
      ctx.db
        .query('order_financial_events')
        .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
        .collect(),
    );

    expect(
      tickets.filter((ticket) => ticket.status === 'refunded'),
    ).toHaveLength(1);
    expect(tickets.filter((ticket) => ticket.status === 'valid')).toHaveLength(
      1,
    );
    expect(inventory?.soldCount).toBe(1);
    expect(
      financialEvents
        .filter((event) => event.kind === 'payment_refunded')
        .reduce((sum, event) => sum + (event.amountCents ?? 0), 0),
    ).toBe(2500);

    await t.mutation(internal.orders.core.applyExternalRefund, {
      orderId: order.orderId,
      refundedAmountCents: 5000,
      stripeRefundId: 're_partial_2',
    });

    tickets = await t.run(async (ctx) =>
      ctx.db
        .query('tickets')
        .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
        .collect(),
    );
    inventory = await t.run(async (ctx) =>
      ctx.db.get('event_inventory', inventoryId),
    );
    financialEvents = await t.run(async (ctx) =>
      ctx.db
        .query('order_financial_events')
        .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
        .collect(),
    );

    expect(
      tickets.filter((ticket) => ticket.status === 'refunded'),
    ).toHaveLength(2);
    expect(inventory?.soldCount).toBe(0);
    expect(
      financialEvents
        .filter((event) => event.kind === 'payment_refunded')
        .reduce((sum, event) => sum + (event.amountCents ?? 0), 0),
    ).toBe(5000);
  });

  it('external refund auto-selection refunds valid tickets and preserves used (checked-in) tickets', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'External Refund Used Ticket Buyer',
      'external-refund-used@example.com',
    );
    const {eventId, inventoryId} = await createEventWithInventory(t, {
      totalTickets: 5,
    });
    const asUser = t.withIdentity({subject: userId});

    const order = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 2,
      tier: 'regular',
      totalAmount: 5000,
    });
    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: order.orderId,
      stripePaymentIntentId: 'pi_external_refund_used',
      stripeChargeId: 'ch_external_refund_used',
      note: 'initial_payment',
    });

    const seededTickets = await t.run(async (ctx) =>
      ctx.db
        .query('tickets')
        .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
        .collect(),
    );
    seededTickets.sort((a, b) => a._creationTime - b._creationTime);
    // The oldest ticket is the one auto-selection would pick first when it
    // (incorrectly) considers 'used' tickets — checking it in makes the bug
    // observable: a valid-only selection must skip it and refund the newer
    // still-valid ticket instead.
    const usedTicketId = seededTickets[0]!._id;
    const validTicketId = seededTickets[1]!._id;
    await t.run(async (ctx) => {
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- simulates scanner check-in before an external (dashboard) refund arrives
      await ctx.db.patch('tickets', usedTicketId, {status: 'used'});
    });

    // External dashboard refund: no explicit ticketIdsToRefund, so the handler
    // auto-selects which ticket(s) to invalidate for a $25 partial refund.
    await t.mutation(internal.orders.core.applyExternalRefund, {
      orderId: order.orderId,
      refundedAmountCents: 2500,
      stripeRefundId: 're_external_used_partial',
    });

    let usedTicket = await t.run(async (ctx) => ctx.db.get(usedTicketId));
    let validTicket = await t.run(async (ctx) => ctx.db.get(validTicketId));
    let inventory = await t.run(async (ctx) =>
      ctx.db.get('event_inventory', inventoryId),
    );

    // The checked-in ticket must survive to preserve the attendance record.
    expect(usedTicket?.status).toBe('used');
    // The still-valid ticket is the one that gets refunded.
    expect(validTicket?.status).toBe('refunded');
    // Only the valid seat is freed; the physically-occupied seat stays sold.
    expect(inventory?.soldCount).toBe(1);

    // A subsequent external refund covering the full order value must NOT
    // invalidate the used ticket to "fill" the refund — matching the admin
    // refund path, which never revokes checked-in tickets automatically.
    await t.mutation(internal.orders.core.applyExternalRefund, {
      orderId: order.orderId,
      refundedAmountCents: 5000,
      stripeRefundId: 're_external_used_full',
    });

    usedTicket = await t.run(async (ctx) => ctx.db.get(usedTicketId));
    validTicket = await t.run(async (ctx) => ctx.db.get(validTicketId));
    inventory = await t.run(async (ctx) =>
      ctx.db.get('event_inventory', inventoryId),
    );

    expect(usedTicket?.status).toBe('used');
    expect(validTicket?.status).toBe('refunded');
    expect(inventory?.soldCount).toBe(1);
  });

  it('keeps per-refund ledger amounts separate from cumulative external refund state', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Out Of Order Refund Buyer',
      'out-of-order-refund@example.com',
    );
    const {eventId, inventoryId} = await createEventWithInventory(t, {
      totalTickets: 5,
    });
    const asUser = t.withIdentity({subject: userId});

    const order = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 2,
      tier: 'regular',
      totalAmount: 5000,
    });
    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: order.orderId,
      stripePaymentIntentId: 'pi_out_of_order_refund',
      stripeChargeId: 'ch_out_of_order_refund',
      note: 'initial_payment',
    });

    await t.mutation(internal.orders.core.applyExternalRefund, {
      orderId: order.orderId,
      refundedAmountCents: 5000,
      stripeRefundId: 're_partial_2',
      ledgerRefundAmountCents: 2500,
      connectedAccountNetCents: -2400,
    });

    let [tickets, inventory, financialEvents] = await Promise.all([
      t.run(async (ctx) =>
        ctx.db
          .query('tickets')
          .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
          .collect(),
      ),
      t.run(async (ctx) => ctx.db.get('event_inventory', inventoryId)),
      t.run(async (ctx) =>
        ctx.db
          .query('order_financial_events')
          .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
          .collect(),
      ),
    ]);

    expect(
      tickets.filter((ticket) => ticket.status === 'refunded'),
    ).toHaveLength(2);
    expect(inventory?.soldCount).toBe(0);
    expect(
      financialEvents
        .filter((event) => event.kind === 'payment_refunded')
        .reduce((sum, event) => sum + (event.amountCents ?? 0), 0),
    ).toBe(2500);

    await t.mutation(internal.orders.core.applyExternalRefund, {
      orderId: order.orderId,
      refundedAmountCents: 2500,
      stripeRefundId: 're_partial_1',
      ledgerRefundAmountCents: 2500,
      connectedAccountNetCents: -2400,
    });

    [tickets, inventory, financialEvents] = await Promise.all([
      t.run(async (ctx) =>
        ctx.db
          .query('tickets')
          .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
          .collect(),
      ),
      t.run(async (ctx) => ctx.db.get('event_inventory', inventoryId)),
      t.run(async (ctx) =>
        ctx.db
          .query('order_financial_events')
          .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
          .collect(),
      ),
    ]);

    expect(
      tickets.filter((ticket) => ticket.status === 'refunded'),
    ).toHaveLength(2);
    expect(inventory?.soldCount).toBe(0);
    expect(
      financialEvents
        .filter((event) => event.kind === 'payment_refunded')
        .reduce((sum, event) => sum + (event.amountCents ?? 0), 0),
    ).toBe(5000);
  });

  it('enriches a bare capture ledger row with Stripe settlement fields', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Capture Enrichment Buyer',
      'capture-enrichment@example.com',
    );
    const {eventId} = await createEventWithInventory(t);
    const asUser = t.withIdentity({subject: userId});

    const order = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    });
    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: order.orderId,
      stripePaymentIntentId: 'pi_capture_enrich',
      stripeChargeId: 'ch_capture_enrich',
      stripeEventId: 'evt_checkout_complete',
      note: 'checkout.session.completed',
    });

    await t.mutation(internal.orders.core.recordFinancialEvent, {
      orderId: order.orderId,
      eventId,
      kind: 'payment_captured',
      amountCents: 2500,
      stripePaymentIntentId: 'pi_capture_enrich',
      stripeChargeId: 'ch_capture_enrich',
      stripeEventId: 'evt_checkout_complete',
      processorFeeCents: 100,
      platformFeeCents: 50,
      connectedAccountNetCents: 2350,
    });

    const captures = await t.run(async (ctx) =>
      ctx.db
        .query('order_financial_events')
        .withIndex('by_order_and_kind', (q) =>
          q.eq('orderId', order.orderId).eq('kind', 'payment_captured'),
        )
        .collect(),
    );

    expect(captures).toHaveLength(1);
    expect(captures[0]).toMatchObject({
      amountCents: 2500,
      processorFeeCents: 100,
      platformFeeCents: 50,
      connectedAccountNetCents: 2350,
    });
  });

  it('enriches an existing refund ledger row with Stripe settlement fields', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Refund Enrichment Buyer',
      'refund-enrichment@example.com',
    );
    const {eventId} = await createEventWithInventory(t, {totalTickets: 5});
    const asUser = t.withIdentity({subject: userId});

    const order = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 2,
      tier: 'regular',
      totalAmount: 5000,
    });
    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: order.orderId,
      stripePaymentIntentId: 'pi_refund_enrich',
      stripeChargeId: 'ch_refund_enrich',
      note: 'initial_payment',
    });
    await t.mutation(internal.orders.core.applyExternalRefund, {
      orderId: order.orderId,
      refundedAmountCents: 2500,
      stripeRefundId: 're_refund_enrich',
    });

    await t.mutation(internal.orders.core.applyExternalRefund, {
      orderId: order.orderId,
      refundedAmountCents: 2500,
      stripeRefundId: 're_refund_enrich',
      processorFeeCents: 0,
      platformFeeCents: -50,
      connectedAccountNetCents: -2450,
    });

    const refunds = await t.run(async (ctx) =>
      ctx.db
        .query('order_financial_events')
        .withIndex('by_order_and_kind_and_stripeRefundId', (q) =>
          q
            .eq('orderId', order.orderId)
            .eq('kind', 'payment_refunded')
            .eq('stripeRefundId', 're_refund_enrich'),
        )
        .collect(),
    );

    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({
      amountCents: 2500,
      processorFeeCents: 0,
      platformFeeCents: -50,
      connectedAccountNetCents: -2450,
    });
  });

  it('maps rounded-full external refunds to all tickets for uneven per-ticket pricing', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Rounded Refund Buyer',
      'rounded-refund@example.com',
    );
    const {eventId, inventoryId} = await createEventWithInventory(t, {
      totalTickets: 5,
    });
    const asUser = t.withIdentity({subject: userId});

    const order = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 3,
      tier: 'regular',
      totalAmount: 7500,
    });
    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: order.orderId,
      stripePaymentIntentId: 'pi_external_refund_edge',
      stripeChargeId: 'ch_external_refund_edge',
      note: 'initial_payment',
    });
    await t.run(async (ctx) => {
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- creates a legacy uneven order total to exercise external refund inference
      await ctx.db.patch('ticket_orders', order.orderId, {
        amountCents: 10_001,
      });
      const capture = await ctx.db
        .query('order_financial_events')
        .withIndex('by_order_and_kind', (q) =>
          q.eq('orderId', order.orderId).eq('kind', 'payment_captured'),
        )
        .first();
      if (!capture) throw new Error('Expected capture event');
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- keeps the synthetic legacy ledger consistent with the patched order total
      await ctx.db.patch('order_financial_events', capture._id, {
        amountCents: 10_001,
      });
    });

    await t.mutation(internal.orders.core.applyExternalRefund, {
      orderId: order.orderId,
      refundedAmountCents: 10001,
      stripeRefundId: 're_full_rounded',
    });

    const [tickets, inventory, financialEvents] = await Promise.all([
      t.run(async (ctx) =>
        ctx.db
          .query('tickets')
          .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
          .collect(),
      ),
      t.run(async (ctx) => ctx.db.get('event_inventory', inventoryId)),
      t.run(async (ctx) =>
        ctx.db
          .query('order_financial_events')
          .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
          .collect(),
      ),
    ]);

    expect(
      tickets.filter((ticket) => ticket.status === 'refunded'),
    ).toHaveLength(3);
    expect(inventory?.soldCount).toBe(0);
    expect(
      financialEvents
        .filter((event) => event.kind === 'payment_refunded')
        .reduce((sum, event) => sum + (event.amountCents ?? 0), 0),
    ).toBe(10001);
  });

  it('admin partial refunds append canonical ledger events without fully refunding the order', async () => {
    const t = convexTest();
    const originalIsTest = process.env['IS_TEST'];
    process.env['IS_TEST'] = 'true';
    const adminId = await createRootAdmin(
      t,
      'Admin',
      'admin-refund@example.com',
    );
    const buyerId = await createUser(
      t,
      'Partial Buyer',
      'partial-buyer@example.com',
    );
    const {eventId, inventoryId} = await createEventWithInventory(t, {
      totalTickets: 5,
    });
    const asBuyer = t.withIdentity({subject: buyerId});
    const asAdmin = t.withIdentity({subject: adminId});

    try {
      const order = await asBuyer.mutation(api.orders.core.open, {
        eventId,
        quantity: 2,
        tier: 'regular',
        totalAmount: 5000,
      });
      await t.action(internal.orders.core.settlePaidOrderFromStripe, {
        orderId: order.orderId,
        stripePaymentIntentId: 'pi_admin_partial_refund',
        stripeChargeId: 'ch_admin_partial_refund',
        note: 'initial_payment',
      });

      const tickets = await t.run(async (ctx) =>
        ctx.db
          .query('tickets')
          .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
          .collect(),
      );
      expect(tickets).toHaveLength(2);
      await t.run(async (ctx) => {
        // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- simulates a checked-in (used) ticket to test partial refund logic; no production path transitions a ticket from 'valid' to 'used' without the check-in scanner flow
        await ctx.db.patch('tickets', tickets[0]!._id, {status: 'used'});
      });

      await asAdmin.action(api.payments.refunds.refund, {
        orderId: order.orderId,
      });

      const [refreshedTickets, inventory, financialEvents] = await Promise.all([
        t.run(async (ctx) =>
          ctx.db
            .query('tickets')
            .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
            .collect(),
        ),
        t.run(async (ctx) => ctx.db.get('event_inventory', inventoryId)),
        t.run(async (ctx) =>
          ctx.db
            .query('order_financial_events')
            .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
            .collect(),
        ),
      ]);

      expect(
        refreshedTickets.filter((ticket) => ticket.status === 'refunded'),
      ).toHaveLength(1);
      expect(
        refreshedTickets.filter((ticket) => ticket.status === 'used'),
      ).toHaveLength(1);
      expect(inventory?.soldCount).toBe(1);
      expect(
        financialEvents.filter((event) => event.kind === 'payment_refunded'),
      ).toEqual([
        expect.objectContaining({
          amountCents: 2500,
          stripeRefundId: expect.stringMatching(/^re_mock_/),
        }),
      ]);
    } finally {
      if (originalIsTest === undefined) {
        delete process.env['IS_TEST'];
      } else {
        process.env['IS_TEST'] = originalIsTest;
      }
    }
  });

  it('admin full refunds mark the order refunded and consume the remaining canonical balance', async () => {
    const t = convexTest();
    const originalIsTest = process.env['IS_TEST'];
    process.env['IS_TEST'] = 'true';
    const adminId = await createRootAdmin(
      t,
      'Admin',
      'admin-force-refund@example.com',
    );
    const buyerId = await createUser(
      t,
      'Force Buyer',
      'force-buyer@example.com',
    );
    const {eventId, inventoryId} = await createEventWithInventory(t, {
      totalTickets: 5,
    });
    const asBuyer = t.withIdentity({subject: buyerId});
    const asAdmin = t.withIdentity({subject: adminId});

    try {
      const order = await asBuyer.mutation(api.orders.core.open, {
        eventId,
        quantity: 2,
        tier: 'regular',
        totalAmount: 5000,
      });
      await t.action(internal.orders.core.settlePaidOrderFromStripe, {
        orderId: order.orderId,
        stripePaymentIntentId: 'pi_admin_force_refund',
        stripeChargeId: 'ch_admin_force_refund',
        note: 'initial_payment',
      });

      const tickets = await t.run(async (ctx) =>
        ctx.db
          .query('tickets')
          .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
          .collect(),
      );
      await t.run(async (ctx) => {
        // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- simulates a checked-in (used) ticket to test full force-refund path; no production path transitions a ticket from 'valid' to 'used' without the check-in scanner flow
        await ctx.db.patch('tickets', tickets[0]!._id, {status: 'used'});
      });

      await asAdmin.action(api.payments.refunds.refund, {
        orderId: order.orderId,
      });
      await asAdmin.action(api.payments.refunds.forceRefundAll, {
        orderId: order.orderId,
      });

      const [refreshedTickets, inventory, financialEvents] = await Promise.all([
        t.run(async (ctx) =>
          ctx.db
            .query('tickets')
            .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
            .collect(),
        ),
        t.run(async (ctx) => ctx.db.get('event_inventory', inventoryId)),
        t.run(async (ctx) =>
          ctx.db
            .query('order_financial_events')
            .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
            .collect(),
        ),
      ]);

      expect(
        refreshedTickets.filter((ticket) => ticket.status === 'refunded'),
      ).toHaveLength(2);
      expect(inventory?.soldCount).toBe(0);
      expect(
        financialEvents
          .filter((event) => event.kind === 'payment_refunded')
          .map((event) => event.amountCents),
      ).toEqual([2500, 2500]);
    } finally {
      if (originalIsTest === undefined) {
        delete process.env['IS_TEST'];
      } else {
        process.env['IS_TEST'] = originalIsTest;
      }
    }
  });

  it('admin single-ticket refunds append canonical refund events for the exact ticket', async () => {
    const t = convexTest();
    const originalIsTest = process.env['IS_TEST'];
    process.env['IS_TEST'] = 'true';
    const adminId = await createRootAdmin(
      t,
      'Admin',
      'admin-ticket-refund@example.com',
    );
    const buyerId = await createUser(
      t,
      'Ticket Buyer',
      'ticket-buyer@example.com',
    );
    const {eventId, inventoryId} = await createEventWithInventory(t, {
      totalTickets: 5,
    });
    const asBuyer = t.withIdentity({subject: buyerId});
    const asAdmin = t.withIdentity({subject: adminId});

    try {
      const order = await asBuyer.mutation(api.orders.core.open, {
        eventId,
        quantity: 2,
        tier: 'regular',
        totalAmount: 5000,
      });
      await t.action(internal.orders.core.settlePaidOrderFromStripe, {
        orderId: order.orderId,
        stripePaymentIntentId: 'pi_admin_ticket_refund',
        stripeChargeId: 'ch_admin_ticket_refund',
        note: 'initial_payment',
      });

      const tickets = await t.run(async (ctx) =>
        ctx.db
          .query('tickets')
          .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
          .collect(),
      );
      expect(tickets).toHaveLength(2);

      await asAdmin.action(api.payments.refunds.refundTicket, {
        ticketId: tickets[0]!._id,
      });

      const [refreshedTickets, inventory, financialEvents] = await Promise.all([
        t.run(async (ctx) =>
          ctx.db
            .query('tickets')
            .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
            .collect(),
        ),
        t.run(async (ctx) => ctx.db.get('event_inventory', inventoryId)),
        t.run(async (ctx) =>
          ctx.db
            .query('order_financial_events')
            .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
            .collect(),
        ),
      ]);

      expect(
        refreshedTickets.find((ticket) => ticket._id === tickets[0]!._id)
          ?.status,
      ).toBe('refunded');
      expect(
        refreshedTickets.find((ticket) => ticket._id === tickets[1]!._id)
          ?.status,
      ).toBe('valid');
      expect(inventory?.soldCount).toBe(1);
      expect(
        financialEvents.filter((event) => event.kind === 'payment_refunded'),
      ).toEqual([
        expect.objectContaining({
          amountCents: 2500,
          stripeRefundId: expect.stringMatching(/^re_mock_/),
        }),
      ]);
    } finally {
      if (originalIsTest === undefined) {
        delete process.env['IS_TEST'];
      } else {
        process.env['IS_TEST'] = originalIsTest;
      }
    }
  });

  it('single-ticket refunds use cumulative odd-cent deltas for Stripe and ledger amounts', async () => {
    const t = convexTest();
    const originalIsTest = process.env['IS_TEST'];
    process.env['IS_TEST'] = 'true';
    const adminId = await createRootAdmin(
      t,
      'Admin',
      'admin-odd-cent-refund@example.com',
    );
    const buyerId = await createUser(
      t,
      'Odd Cent Buyer',
      'odd-cent-buyer@example.com',
    );
    const {eventId} = await createEventWithInventory(t, {
      price: 3333,
      totalTickets: 5,
    });
    const asBuyer = t.withIdentity({subject: buyerId});
    const asAdmin = t.withIdentity({subject: adminId});

    try {
      const order = await asBuyer.mutation(api.orders.core.open, {
        eventId,
        quantity: 3,
        tier: 'regular',
        totalAmount: 9999,
      });
      await t.action(internal.orders.core.settlePaidOrderFromStripe, {
        orderId: order.orderId,
        stripePaymentIntentId: 'pi_odd_cent_refund',
        stripeChargeId: 'ch_odd_cent_refund',
        note: 'initial_payment',
      });
      await t.run(async (ctx) => {
        // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- simulates a legacy odd-cent order total that cannot be represented by the current per-tier pricing form
        await ctx.db.patch('ticket_orders', order.orderId, {
          amountCents: 10_001,
        });
        const capture = await ctx.db
          .query('order_financial_events')
          .withIndex('by_order_and_kind', (q) =>
            q.eq('orderId', order.orderId).eq('kind', 'payment_captured'),
          )
          .first();
        if (!capture) throw new Error('Expected capture event');
        // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- keeps the synthetic legacy ledger consistent with the patched order total
        await ctx.db.patch('order_financial_events', capture._id, {
          amountCents: 10_001,
        });
      });

      const tickets = await t.run(async (ctx) =>
        ctx.db
          .query('tickets')
          .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
          .collect(),
      );
      tickets.sort((a, b) => a._creationTime - b._creationTime);

      const firstRefund = await asAdmin.action(
        api.payments.refunds.refundTicket,
        {ticketId: tickets[0]!._id},
      );
      const secondRefund = await asAdmin.action(
        api.payments.refunds.refundTicket,
        {ticketId: tickets[1]!._id},
      );
      const thirdRefund = await asAdmin.action(
        api.payments.refunds.refundTicket,
        {ticketId: tickets[2]!._id},
      );

      const refundEvents = await t.run(async (ctx) =>
        ctx.db
          .query('order_financial_events')
          .withIndex('by_order_and_kind', (q) =>
            q.eq('orderId', order.orderId).eq('kind', 'payment_refunded'),
          )
          .collect(),
      );
      refundEvents.sort((a, b) => a._creationTime - b._creationTime);

      expect([
        firstRefund.refundedAmount,
        secondRefund.refundedAmount,
        thirdRefund.refundedAmount,
      ]).toEqual([3334, 3333, 3334]);
      expect(refundEvents.map((event) => event.amountCents)).toEqual([
        3334, 3333, 3334,
      ]);
      expect(
        refundEvents.reduce((sum, event) => sum + (event.amountCents ?? 0), 0),
      ).toBe(10_001);
    } finally {
      if (originalIsTest === undefined) {
        delete process.env['IS_TEST'];
      } else {
        process.env['IS_TEST'] = originalIsTest;
      }
    }
  });

  it('normal single-ticket refunds reject used tickets without invalidating them', async () => {
    const t = convexTest();
    const originalIsTest = process.env['IS_TEST'];
    process.env['IS_TEST'] = 'true';
    const adminId = await createRootAdmin(
      t,
      'Admin',
      'admin-used-ticket-refund@example.com',
    );
    const buyerId = await createUser(
      t,
      'Used Ticket Buyer',
      'used-ticket-buyer@example.com',
    );
    const {eventId} = await createEventWithInventory(t, {
      totalTickets: 5,
    });
    const asBuyer = t.withIdentity({subject: buyerId});
    const asAdmin = t.withIdentity({subject: adminId});

    try {
      const order = await asBuyer.mutation(api.orders.core.open, {
        eventId,
        quantity: 1,
        tier: 'regular',
        totalAmount: 2500,
      });
      await t.action(internal.orders.core.settlePaidOrderFromStripe, {
        orderId: order.orderId,
        stripePaymentIntentId: 'pi_used_ticket_refund',
        stripeChargeId: 'ch_used_ticket_refund',
        note: 'initial_payment',
      });

      const [ticket] = await t.run(async (ctx) =>
        ctx.db
          .query('tickets')
          .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
          .collect(),
      );
      await t.run(async (ctx) => {
        // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- simulates scanner check-in before an admin attempts the normal single-ticket refund path
        await ctx.db.patch('tickets', ticket!._id, {status: 'used'});
      });

      await expect(
        asAdmin.action(api.payments.refunds.refundTicket, {
          ticketId: ticket!._id,
        }),
      ).rejects.toThrow('Used tickets require force refund');

      const [refreshedTicket, refundEvents] = await Promise.all([
        t.run(async (ctx) => ctx.db.get(ticket!._id)),
        t.run(async (ctx) =>
          ctx.db
            .query('order_financial_events')
            .withIndex('by_order_and_kind', (q) =>
              q.eq('orderId', order.orderId).eq('kind', 'payment_refunded'),
            )
            .collect(),
        ),
      ]);
      expect(refreshedTicket?.status).toBe('used');
      expect(refundEvents).toHaveLength(0);
    } finally {
      if (originalIsTest === undefined) {
        delete process.env['IS_TEST'];
      } else {
        process.env['IS_TEST'] = originalIsTest;
      }
    }
  });

  it('single-ticket refund query rejects tickets for impossible order quantity', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Invalid Quantity Buyer',
      'invalid-quantity@example.com',
    );
    const {eventId} = await createEventWithInventory(t);
    const asUser = t.withIdentity({subject: userId});

    const order = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 2,
      tier: 'regular',
      totalAmount: 5000,
    });
    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: order.orderId,
      stripePaymentIntentId: 'pi_invalid_qty',
      stripeChargeId: 'ch_invalid_qty',
      note: 'initial_payment',
    });

    const tickets = await t.run(async (ctx) =>
      ctx.db
        .query('tickets')
        .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
        .collect(),
    );

    await t.run(async (ctx) => {
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- simulates corrupt legacy order quantity to verify refund code fails closed
      await ctx.db.patch('ticket_orders', order.orderId, {
        quantity: 0,
      });
    });

    const refundInfo = await t.run(async (ctx) =>
      ctx.runQuery(internal.payments.refunds.calculateSingleTicketRefund, {
        ticketId: tickets[0]!._id,
      }),
    );

    expect(refundInfo.canRefund).toBe(false);
    expect(refundInfo.refundAmount).toBe(0);
    expect(refundInfo.reason).toBe('Order has no refundable tickets');
  });

  it('admin refunds fail closed when processor identifiers are missing', async () => {
    const t = convexTest();
    const originalIsTest = process.env['IS_TEST'];
    process.env['IS_TEST'] = 'true';
    const adminId = await createRootAdmin(
      t,
      'Admin',
      'admin-processor-missing@example.com',
    );
    const buyerId = await createUser(
      t,
      'Processor Missing Buyer',
      'missing-processor@example.com',
    );
    const {eventId} = await createEventWithInventory(t);
    const asBuyer = t.withIdentity({subject: buyerId});
    const asAdmin = t.withIdentity({subject: adminId});

    try {
      const order = await asBuyer.mutation(api.orders.core.open, {
        eventId,
        quantity: 2,
        tier: 'regular',
        totalAmount: 5000,
      });
      await t.action(internal.orders.core.settlePaidOrderFromStripe, {
        orderId: order.orderId,
        stripePaymentIntentId: 'pi_missing_processor',
        stripeChargeId: 'ch_missing_processor',
        note: 'initial_payment',
      });

      await t.run(async (ctx) => {
        // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- simulates corrupt paid order missing processor identifiers
        await ctx.db.patch('ticket_orders', order.orderId, {
          stripePaymentIntentId: undefined,
        });
      });

      await expect(
        asAdmin.action(api.payments.refunds.refund, {orderId: order.orderId}),
      ).rejects.toThrow('order cannot be refunded');
    } finally {
      if (originalIsTest === undefined) {
        delete process.env['IS_TEST'];
      } else {
        process.env['IS_TEST'] = originalIsTest;
      }
    }
  });

  it('reuses the original processor fee when refunding multiple tickets over time', async () => {
    const t = convexTest();
    const originalIsTest = process.env['IS_TEST'];
    process.env['IS_TEST'] = 'true';
    const adminId = await createRootAdmin(
      t,
      'Admin',
      'admin-fee-regression@example.com',
    );
    const buyerId = await createUser(t, 'Fee Buyer', 'fee-buyer@example.com');
    const {eventId} = await createEventWithInventory(t, {
      totalTickets: 8,
    });
    const asBuyer = t.withIdentity({subject: buyerId});
    const asAdmin = t.withIdentity({subject: adminId});

    try {
      const order = await asBuyer.mutation(api.orders.core.open, {
        eventId,
        quantity: 4,
        tier: 'regular',
        totalAmount: 10000,
      });
      await t.action(internal.orders.core.settlePaidOrderFromStripe, {
        orderId: order.orderId,
        stripePaymentIntentId: 'pi_fee_regression',
        stripeChargeId: 'ch_fee_regression',
        note: 'initial_payment',
      });

      const tickets = await t.run(async (ctx) =>
        ctx.db
          .query('tickets')
          .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
          .collect(),
      );

      const firstRefund = await asAdmin.action(
        api.payments.refunds.refundTicket,
        {
          ticketId: tickets[0]!._id,
        },
      );
      const secondRefund = await asAdmin.action(
        api.payments.refunds.refundTicket,
        {
          ticketId: tickets[1]!._id,
        },
      );

      expect(firstRefund.lostProcessingFee).toBe(80);
      expect(secondRefund.lostProcessingFee).toBe(80);
    } finally {
      if (originalIsTest === undefined) {
        delete process.env['IS_TEST'];
      } else {
        process.env['IS_TEST'] = originalIsTest;
      }
    }
  });

  it('listMyOrders returns the newest 100 orders instead of the first 100 in index order', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Collector', 'collector@example.com');
    const {eventId} = await createEventWithInventory(t);

    // bulk-inserts 100 completed + 1 released orders to test pagination boundary;
    // 'released' state is not reachable via seedPayment, and running 101 mutations is impractically slow for this invariant test
    /* eslint-disable no-raw-db-mutations/no-raw-db-mutation */
    await t.run(async (ctx) => {
      for (let i = 0; i < 100; i += 1) {
        await ctx.db.insert('ticket_orders', {
          userId,
          eventId,
          kind: 'primary',
          quantity: 1,
          tier: 'regular',
          amountCents: 2500,
          currency: 'USD',
          state: 'completed',
          expiresAt: Date.now() + 60_000,
          completedAt: Date.now() + i,
          trustSource: 'open_access',
        });
      }

      await ctx.db.insert('ticket_orders', {
        userId,
        eventId,
        kind: 'primary',
        quantity: 1,
        tier: 'regular',
        amountCents: 2500,
        currency: 'USD',
        state: 'released',
        expiresAt: Date.now() + 60_000,
        releasedAt: Date.now() + 1_000,
        releaseReason: 'cancelled',
        trustSource: 'open_access',
      });
    });
    /* eslint-enable no-raw-db-mutations/no-raw-db-mutation */

    const asUser = t.withIdentity({subject: userId});
    const orders = await asUser.query(api.orders.core.listMyOrders, {});

    expect(orders).toHaveLength(100);
    expect(orders[0]?.state).toBe('released');
    expect(
      orders.some(
        (order: (typeof orders)[number]) => order.state === 'released',
      ),
    ).toBe(true);
  });

  it('recordFinancialEvent dedupes dispute ledger rows for the same dispute', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Dispute User', 'dispute@example.com');
    const {eventId} = await createEventWithInventory(t);

    // creates a completed order without a payment_captured ledger row so the dedup test
    // can assert toHaveLength(1); seedPayment would add that row and break the count assertion
    const orderId = await t.run(async (ctx) => {
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- intentionally invalid state: completed order with no financial events, to test dedup in isolation
      return ctx.db.insert('ticket_orders', {
        userId,
        eventId,
        kind: 'primary',
        quantity: 1,
        tier: 'regular',
        amountCents: 2500,
        currency: 'USD',
        state: 'completed',
        expiresAt: Date.now() + 60_000,
        completedAt: Date.now(),
        trustSource: 'open_access',
      });
    });

    await t.mutation(internal.orders.core.recordFinancialEvent, {
      orderId,
      eventId,
      kind: 'dispute_opened',
      amountCents: 2500,
      stripeDisputeId: 'dp_dup_1',
    });
    await t.mutation(internal.orders.core.recordFinancialEvent, {
      orderId,
      eventId,
      kind: 'dispute_opened',
      amountCents: 2500,
      stripeDisputeId: 'dp_dup_1',
    });

    const [duplicateEvent, events] = await Promise.all([
      t.run(async (ctx) =>
        ctx.db
          .query('order_financial_events')
          .withIndex('by_order_and_kind_and_stripeDisputeId', (q) =>
            q
              .eq('orderId', orderId)
              .eq('kind', 'dispute_opened')
              .eq('stripeDisputeId', 'dp_dup_1'),
          )
          .unique(),
      ),
      t.run(async (ctx) =>
        ctx.db
          .query('order_financial_events')
          .withIndex('by_order', (q) => q.eq('orderId', orderId))
          .collect(),
      ),
    ]);

    expect(events).toHaveLength(1);
    expect(duplicateEvent?.stripeDisputeId).toBe('dp_dup_1');
  });

  it('snapshots the organizer stripeConnectedAccountId onto ticket_orders.connectedAccountId for direct-charge events', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Connect Buyer',
      'connect-buyer@example.com',
    );
    // Non-platform organizer with a connected Stripe account — the
    // direct-charge branch that every real promoter event will hit.
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Connected Org',
        isPlatformOrganizer: false,
        stripeConnectedAccountId: 'acct_ORDER_SNAPSHOT',
      },
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Connected Event',
      price: 2500,
      totalTickets: 10,
      maxTicketsPerUser: 4,
      date: '2030-12-15',
      visibility: 'public',
      organizerId,
    });

    const asUser = t.withIdentity({subject: userId});
    const result = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    });

    const order = await t.run(async (ctx) =>
      ctx.db.get('ticket_orders', result.orderId),
    );
    expect(order?.connectedAccountId).toBe('acct_ORDER_SNAPSHOT');
  });

  it('omits connectedAccountId on ticket_orders for platform-owned events even when the organizer carries one', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Platform Buyer',
      'platform-buyer@example.com',
    );
    // Platform-owned organizer: the direct-charge snapshot must be
    // skipped even if the org row carries a connected account id — the
    // charge path for platform events runs on the platform account.
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Platform Org',
        isPlatformOrganizer: true,
        stripeConnectedAccountId: 'acct_PLATFORM_IGNORED',
      },
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Platform Event',
      price: 2500,
      totalTickets: 10,
      maxTicketsPerUser: 4,
      date: '2030-12-15',
      visibility: 'public',
      organizerId,
    });

    const asUser = t.withIdentity({subject: userId});
    const result = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    });

    const order = await t.run(async (ctx) =>
      ctx.db.get('ticket_orders', result.orderId),
    );
    expect(order?.connectedAccountId).toBeUndefined();
  });

  describe('repeat-purchase guard on paid opens', () => {
    it('blocks unacknowledged and stale-acknowledged repeat opens for signed-in users and allows acknowledging the newest active paid order', async () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date('2030-06-01T12:00:00.000Z'));
        const t = convexTest();
        const buyerA = await createUser(
          t,
          'Repeat Buyer A',
          'repeat-buyer-a@example.com',
        );
        const buyerB = await createUser(
          t,
          'Repeat Buyer B',
          'repeat-buyer-b@example.com',
        );
        const {eventId, inventoryId} = await createEventWithInventory(t, {
          totalTickets: 10,
          maxTicketsPerUser: 6,
        });
        const {eventId: otherEventId} = await createEventWithInventory(t, {
          title: 'Other Event',
          totalTickets: 10,
          maxTicketsPerUser: 6,
        });
        const asBuyerA = t.withIdentity({subject: buyerA});
        const asBuyerB = t.withIdentity({subject: buyerB});

        const order1 = await asBuyerA.mutation(api.orders.core.open, {
          eventId,
          quantity: 1,
          tier: 'regular',
          totalAmount: 2500,
        });
        await t.action(internal.orders.core.settlePaidOrderFromStripe, {
          orderId: order1.orderId,
          stripePaymentIntentId: 'pi_repeat_1',
          stripeChargeId: 'ch_repeat_1',
          note: 'repeat_guard_1',
        });
        const order1Doc = await t.run((ctx) =>
          ctx.db.get('ticket_orders', order1.orderId),
        );
        expect(order1Doc?.completedAt).toBeTypeOf('number');

        let unacknowledgedError: unknown;
        try {
          await asBuyerA.mutation(api.orders.core.open, {
            eventId,
            quantity: 1,
            tier: 'regular',
            totalAmount: 2500,
          });
        } catch (err) {
          unacknowledgedError = err;
        }
        expect(unacknowledgedError).toBeInstanceOf(ConvexError);
        if (!(unacknowledgedError instanceof ConvexError)) {
          throw new Error('Expected ConvexError');
        }
        expect(unacknowledgedError.data).toMatchObject({
          code: 'EXISTING_PAID_ORDER',
          orderId: order1.orderId,
          quantity: 1,
          completedAt: order1Doc!.completedAt,
        });
        const invAfterReject = await t.run((ctx) =>
          ctx.db.get('event_inventory', inventoryId),
        );
        expect(invAfterReject?.heldCount).toBe(0);

        // Strict scoping: another buyer on the same event and the same buyer on
        // a different event are both unaffected.
        await expect(
          asBuyerB.mutation(api.orders.core.open, {
            eventId,
            quantity: 1,
            tier: 'regular',
            totalAmount: 2500,
          }),
        ).resolves.toMatchObject({state: 'open'});
        await expect(
          asBuyerA.mutation(api.orders.core.open, {
            eventId: otherEventId,
            quantity: 1,
            tier: 'regular',
            totalAmount: 2500,
          }),
        ).resolves.toMatchObject({state: 'open'});

        // Acknowledging the newest active paid order allows a second purchase.
        vi.setSystemTime(new Date('2030-06-01T12:05:00.000Z'));
        const order2 = await asBuyerA.mutation(api.orders.core.open, {
          eventId,
          quantity: 2,
          tier: 'regular',
          totalAmount: 5000,
          acknowledgedPaidOrderId: order1.orderId,
        });
        await t.action(internal.orders.core.settlePaidOrderFromStripe, {
          orderId: order2.orderId,
          stripePaymentIntentId: 'pi_repeat_2',
          stripeChargeId: 'ch_repeat_2',
          note: 'repeat_guard_2',
        });
        const order2Doc = await t.run((ctx) =>
          ctx.db.get('ticket_orders', order2.orderId),
        );
        expect(order2Doc?.completedAt).toBeGreaterThan(order1Doc!.completedAt!);

        // Passing the now-stale order1 ID is rejected with order2's details.
        let staleError: unknown;
        try {
          await asBuyerA.mutation(api.orders.core.open, {
            eventId,
            quantity: 1,
            tier: 'regular',
            totalAmount: 2500,
            acknowledgedPaidOrderId: order1.orderId,
          });
        } catch (err) {
          staleError = err;
        }
        expect(staleError).toBeInstanceOf(ConvexError);
        if (!(staleError instanceof ConvexError)) {
          throw new Error('Expected ConvexError');
        }
        expect(staleError.data).toMatchObject({
          code: 'EXISTING_PAID_ORDER',
          orderId: order2.orderId,
          quantity: 2,
          completedAt: order2Doc!.completedAt,
        });

        // Acknowledging order2 succeeds.
        const order3 = await asBuyerA.mutation(api.orders.core.open, {
          eventId,
          quantity: 1,
          tier: 'regular',
          totalAmount: 2500,
          acknowledgedPaidOrderId: order2.orderId,
        });
        expect(order3.state).toBe('open');
      } finally {
        vi.useRealTimers();
      }
    });

    it('enforces the repeat-purchase guard on openForGuest and scopes strictly to guestSessionId', async () => {
      const t = convexTest();
      const {eventId, inventoryId} = await createEventWithInventory(t, {
        totalTickets: 10,
        maxTicketsPerUser: 6,
      });
      const guestSessionA1 = await createGuestSession(
        t,
        'repeat-guest@example.com',
      );
      const guestSessionA2 = await createGuestSession(
        t,
        'repeat-guest@example.com',
      );
      const guestSessionB = await createGuestSession(
        t,
        'other-repeat-guest@example.com',
      );

      const first = await openGuestHold(
        t,
        guestSessionA1.sessionToken,
        eventId,
      );
      await t.action(internal.orders.core.settlePaidOrderFromStripe, {
        orderId: first.orderId,
        stripePaymentIntentId: 'pi_guest_repeat_1',
        stripeChargeId: 'ch_guest_repeat_1',
        note: 'guest_repeat_1',
      });
      const firstDoc = await t.run((ctx) =>
        ctx.db.get('ticket_orders', first.orderId),
      );
      expect(firstDoc?.completedAt).toBeTypeOf('number');

      let unacknowledgedError: unknown;
      try {
        await openGuestHold(t, guestSessionA1.sessionToken, eventId);
      } catch (err) {
        unacknowledgedError = err;
      }
      expect(unacknowledgedError).toBeInstanceOf(ConvexError);
      if (!(unacknowledgedError instanceof ConvexError)) {
        throw new Error('Expected ConvexError');
      }
      expect(unacknowledgedError.data).toMatchObject({
        code: 'EXISTING_PAID_ORDER',
        orderId: first.orderId,
        quantity: 1,
        completedAt: firstDoc!.completedAt,
      });
      const invAfterReject = await t.run((ctx) =>
        ctx.db.get('event_inventory', inventoryId),
      );
      expect(invAfterReject?.heldCount).toBe(0);

      // Strict guestSessionId scoping: a different guest session (same or
      // different email) is unaffected.
      const otherSessionOrder = await openGuestHold(
        t,
        guestSessionA2.sessionToken,
        eventId,
      );
      expect(otherSessionOrder.state).toBe('open');
      await expect(
        openGuestHold(t, guestSessionB.sessionToken, eventId),
      ).resolves.toMatchObject({state: 'open'});

      // A stale/non-matching acknowledgedPaidOrderId is still rejected.
      await expect(
        t.mutation(api.orders.core.openForGuest, {
          sessionToken: guestSessionA1.sessionToken,
          eventId,
          quantity: 1,
          tier: 'regular',
          totalAmount: 2500,
          termsAccepted: true,
          acknowledgedPaidOrderId: otherSessionOrder.orderId,
        }),
      ).rejects.toMatchObject({
        data: expect.objectContaining({
          code: 'EXISTING_PAID_ORDER',
          orderId: first.orderId,
        }),
      });

      // Acknowledging the active paid order succeeds for the owning session.
      const second = await t.mutation(api.orders.core.openForGuest, {
        sessionToken: guestSessionA1.sessionToken,
        eventId,
        quantity: 1,
        tier: 'regular',
        totalAmount: 2500,
        termsAccepted: true,
        acknowledgedPaidOrderId: first.orderId,
      });
      expect(second.state).toBe('open');
    });

    it('enforces the repeat-purchase guard on openResale without holding the listing on rejection', async () => {
      const t = convexTest();
      const sellerId = await createUser(
        t,
        'Resale Guard Seller',
        'resale-guard-seller@example.com',
      );
      const buyerId = await createUser(
        t,
        'Resale Guard Buyer',
        'resale-guard-buyer@example.com',
      );
      const {eventId} = await createEventWithInventory(t, {
        totalTickets: 2,
        soldCount: 1,
        maxTicketsPerUser: 4,
        resaleEnabled: true,
      });
      const asBuyer = t.withIdentity({subject: buyerId});

      const primary = await asBuyer.mutation(api.orders.core.open, {
        eventId,
        quantity: 1,
        tier: 'regular',
        totalAmount: 2500,
      });
      await t.action(internal.orders.core.settlePaidOrderFromStripe, {
        orderId: primary.orderId,
        stripePaymentIntentId: 'pi_resale_guard_1',
        stripeChargeId: 'ch_resale_guard_1',
        note: 'resale_guard_1',
      });
      const primaryDoc = await t.run((ctx) =>
        ctx.db.get('ticket_orders', primary.orderId),
      );

      const listingId = await createResaleListing(t, {sellerId, eventId});

      let rejectedError: unknown;
      try {
        await asBuyer.mutation(api.orders.core.openResale, {
          eventId,
          tier: 'regular',
          totalAmount: 2500,
        });
      } catch (err) {
        rejectedError = err;
      }
      expect(rejectedError).toBeInstanceOf(ConvexError);
      if (!(rejectedError instanceof ConvexError)) {
        throw new Error('Expected ConvexError');
      }
      expect(rejectedError.data).toMatchObject({
        code: 'EXISTING_PAID_ORDER',
        orderId: primary.orderId,
        quantity: 1,
        completedAt: primaryDoc!.completedAt,
      });

      const listingAfterReject = await t.run((ctx) =>
        ctx.db.get('resale_listings', listingId),
      );
      expect(listingAfterReject?.status).toBe('listed');
      expect(listingAfterReject?.pendingOrderId).toBeUndefined();

      const resaleOrder = await asBuyer.mutation(api.orders.core.openResale, {
        eventId,
        tier: 'regular',
        totalAmount: 2500,
        acknowledgedPaidOrderId: primary.orderId,
      });
      expect(resaleOrder.state).toBe('open');
      const listingAfterAccept = await t.run((ctx) =>
        ctx.db.get('resale_listings', listingId),
      );
      expect(listingAfterAccept?.status).toBe('pending');
      expect(listingAfterAccept?.pendingOrderId).toBe(resaleOrder.orderId);
    });

    it('ignores free orders and fully refunded paid orders while still blocking when a paid ticket is used', async () => {
      const t = convexTest();
      const buyerId = await createUser(
        t,
        'Free And Refund Buyer',
        'free-and-refund-buyer@example.com',
      );
      const eventId = await createMixedTierEvent(t, 6);
      const asBuyer = t.withIdentity({subject: buyerId});

      // A completed free order (amountCents === 0) must not trigger the guard.
      await asBuyer.mutation(api.orders.core.claimFreeTicket, {
        eventId,
        quantity: 1,
        tier: 'free',
        idempotencyKey: 'idem-free-before-paid',
      });
      const paidOrder = await asBuyer.mutation(api.orders.core.open, {
        eventId,
        quantity: 2,
        tier: 'regular',
        totalAmount: 5000,
      });
      await t.action(internal.orders.core.settlePaidOrderFromStripe, {
        orderId: paidOrder.orderId,
        stripePaymentIntentId: 'pi_paid_refund_check',
        stripeChargeId: 'ch_paid_refund_check',
        note: 'paid_refund_check',
      });

      const tickets = await t.run((ctx) =>
        ctx.db
          .query('tickets')
          .withIndex('by_order', (q) => q.eq('orderId', paidOrder.orderId))
          .collect(),
      );
      expect(tickets).toHaveLength(2);

      // One ticket refunded + one ticket checked in ('used') still counts as active.
      await t.mutation(api.testing.tickets.setTicketStatus, {
        ticketId: tickets[0]!._id,
        status: 'refunded',
      });
      await t.mutation(api.testing.tickets.setTicketStatus, {
        ticketId: tickets[1]!._id,
        status: 'used',
      });
      await expect(
        asBuyer.mutation(api.orders.core.open, {
          eventId,
          quantity: 1,
          tier: 'regular',
          totalAmount: 2500,
        }),
      ).rejects.toMatchObject({
        data: expect.objectContaining({
          code: 'EXISTING_PAID_ORDER',
          orderId: paidOrder.orderId,
        }),
      });

      // Once all tickets on the paid order are refunded, no active paid order remains.
      await t.mutation(api.testing.tickets.setTicketStatus, {
        ticketId: tickets[1]!._id,
        status: 'refunded',
      });
      const reopened = await asBuyer.mutation(api.orders.core.open, {
        eventId,
        quantity: 1,
        tier: 'regular',
        totalAmount: 2500,
      });
      expect(reopened.state).toBe('open');
    });
  });
});
