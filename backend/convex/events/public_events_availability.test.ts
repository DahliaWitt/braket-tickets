import {describe, expect, it, vi} from 'vitest';
import {api, internal} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import {convexTest} from '../setup.testing';

async function createEventWithInventory(
  t: ReturnType<typeof convexTest>,
  overrides: Partial<{
    visibility: 'public' | 'public_viewable' | 'private';
    soldCount: number;
    heldCount: number;
    totalTickets: number;
  }> = {},
) {
  const organizerId = await t.mutation(api.testing.communities.seedOrganizer, {
    name: 'Test Org',
  });
  const eventId = await t.mutation(api.testing.events.seedEvent, {
    title: 'Availability Event',
    price: 1000,
    totalTickets: overrides.totalTickets ?? 10,
    date: '2030-12-15T00:00:00.000Z',
    status: 'published',
    visibility: overrides.visibility ?? 'public',
    organizerId,
  });
  const inventoryId = await t.run(async (ctx) => {
    const event = await ctx.db.get('events', eventId as Id<'events'>);
    return event!.inventoryId!;
  });
  // Override soldCount/heldCount on the inventory if requested
  if (overrides.soldCount !== undefined || overrides.heldCount !== undefined) {
    await t.run(async (ctx) => {
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- overriding inventory soldCount/heldCount to test availability math boundary conditions; seedEvent does not expose per-inventory counts
      await ctx.db.patch(inventoryId, {
        soldCount: overrides.soldCount ?? 0,
        heldCount: overrides.heldCount ?? 0,
      });
    });
  }
  return {eventId, inventoryId};
}

describe('events.getAvailability', () => {
  it('uses canonical inventory for public unauthenticated availability', async () => {
    const t = convexTest();
    const {eventId} = await createEventWithInventory(t, {
      soldCount: 6,
      heldCount: 2,
      totalTickets: 10,
    });

    const result = await t.query(api.events.public.getAvailability, {
      eventId,
      now: Date.now(),
    });

    expect(result).not.toBeNull();
    expect(result?.isSoldOut).toBe(false);
    expect(result?.ticketSalesStatus).toBe('active');
    expect(result?.userTicketCount).toBe(0);
    expect('soldCount' in (result ?? {})).toBe(false);
  });

  it('marks the event sold out when sold + held consumes all capacity', async () => {
    const t = convexTest();
    const {eventId} = await createEventWithInventory(t, {
      soldCount: 7,
      heldCount: 3,
      totalTickets: 10,
    });

    const result = await t.query(api.events.public.getAvailability, {
      eventId,
      now: Date.now(),
    });

    expect(result?.isSoldOut).toBe(true);
  });

  it('returns null for unauthenticated users on private events', async () => {
    const t = convexTest();
    const {eventId} = await createEventWithInventory(t, {
      visibility: 'private',
    });

    const result = await t.query(api.events.public.getAvailability, {
      eventId,
      now: Date.now(),
    });

    expect(result).toBeNull();
  });
});

describe('events.getAvailability resaleTierIds', () => {
  async function seedResaleEvent(t: ReturnType<typeof convexTest>) {
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Resale Org',
      },
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Resale Tier Event',
      price: 1000,
      totalTickets: 10,
      date: '2030-12-15T00:00:00.000Z',
      status: 'published',
      visibility: 'public',
      organizerId,
      resaleEnabled: true,
    });
    const createUser = (name: string) =>
      t.mutation(api.testing.users.createUserDirectly, {
        name,
        email: `${name.toLowerCase().replaceAll(' ', '-')}@example.com`,
      });
    const list = async (sellerId: Id<'users'>, tier: string) => {
      const ticketId = await t.mutation(api.testing.tickets.seedTicket, {
        userId: sellerId,
        eventId,
        status: 'valid',
        tier,
        trustSource: 'open_access',
      });
      await t.mutation(api.testing.resale.seedResaleListing, {
        ticketId,
        eventId,
        sellerId,
        status: 'listed',
      });
    };
    return {eventId, createUser, list};
  }

  it("lists the distinct tiers of other sellers' listed tickets, not the caller's own", async () => {
    const t = convexTest();
    const {eventId, createUser, list} = await seedResaleEvent(t);
    const seller = await createUser('Resale Seller');
    const buyer = await createUser('Resale Buyer');
    await list(seller, 'regular');
    await list(seller, 'regular');
    await list(buyer, 'supporter');

    const asBuyer = await t
      .withIdentity({subject: buyer})
      .query(api.events.public.getAvailability, {eventId, now: Date.now()});
    expect(asBuyer?.resaleAvailable).toBe(3);
    expect(asBuyer?.resaleTierIds).toEqual(['regular']);

    const asSeller = await t
      .withIdentity({subject: seller})
      .query(api.events.public.getAvailability, {eventId, now: Date.now()});
    expect(asSeller?.resaleTierIds).toEqual(['supporter']);
  });

  it('gives anonymous callers no resale tiers, like resaleAvailable', async () => {
    const t = convexTest();
    const {eventId, createUser, list} = await seedResaleEvent(t);
    await list(await createUser('Resale Seller'), 'regular');

    const result = await t.query(api.events.public.getAvailability, {
      eventId,
      now: Date.now(),
    });
    expect(result?.resaleAvailable).toBe(0);
    expect(result?.resaleTierIds).toEqual([]);
  });

  it('leaves out batch results, which do not look up resale tiers', async () => {
    const t = convexTest();
    const {eventId, createUser, list} = await seedResaleEvent(t);
    const buyer = await createUser('Resale Buyer');
    await list(await createUser('Resale Seller'), 'regular');

    const batch = await t
      .withIdentity({subject: buyer})
      .query(api.events.public.getBatchAvailability, {
        eventIds: [eventId],
        now: Date.now(),
      });
    expect(batch[eventId]).not.toBeNull();
    expect(batch[eventId]).not.toHaveProperty('resaleTierIds');
  });

  it('filters out resale listings whose tier was removed from the event and hides resale when disabled', async () => {
    const t = convexTest();
    const {eventId, createUser, list} = await seedResaleEvent(t);
    const seller = await createUser('Legacy Resale Seller');
    const buyer = await createUser('Legacy Resale Buyer');
    await list(seller, 'regular');
    await list(seller, 'removed_tier');

    const withResale = await t
      .withIdentity({subject: buyer})
      .query(api.events.public.getAvailability, {eventId, now: Date.now()});
    expect(withResale?.resaleTierIds).toEqual(['regular']);

    await t.run(async (ctx) => {
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Test seed: toggle resaleEnabled off to verify resale queries are skipped.
      await ctx.db.patch('events', eventId, {resaleEnabled: false});
    });
    const withoutResale = await t
      .withIdentity({subject: buyer})
      .query(api.events.public.getAvailability, {eventId, now: Date.now()});
    expect(withoutResale?.resaleAvailable).toBe(0);
    expect(withoutResale?.resaleTierIds).toEqual([]);
  });

  it('includes soldOutTierIds on public event list cards', async () => {
    const t = convexTest();
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'List SoldOut Org',
        slug: `list-so-${Math.random().toString(36).slice(2, 8)}`,
        isPublicDirectory: true,
      },
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Sold Out Tier Card Event',
      date: '2030-11-01',
      price: 2000,
      totalTickets: 10,
      status: 'published',
      visibility: 'public',
      organizerId,
      ticketTiers: [
        {
          id: 'early',
          name: 'Early Bird',
          pricing: {kind: 'fixed', priceCents: 1000},
          limit: 1,
        },
        {
          id: 'ga',
          name: 'General',
          pricing: {kind: 'fixed', priceCents: 2000},
        },
      ],
    });
    await t.run(async (ctx) => {
      const ev = await ctx.db.get('events', eventId);
      if (ev?.inventoryId) {
        // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Test seed: mark Early Bird sold out in canonical inventory.
        await ctx.db.patch('event_inventory', ev.inventoryId, {
          soldCount: 1,
          tierCounts: {
            early: {soldCount: 1, heldCount: 0},
            ga: {soldCount: 0, heldCount: 0},
          },
        });
      }
    });

    const cards = await t.query(
      internal.events.public.listPublicUpcomingInternal,
      {},
    );
    const card = cards.find((c) => c._id === eventId);
    expect(card?.soldOutTierIds).toEqual(['early']);
  });
});

describe("events.getAvailability counts the caller's own open orders as released", () => {
  const TIER_A = 'tier_a';
  const TIER_B = 'tier_b';
  const ORDER_HOLD_MS = 30 * 60 * 1000;

  /** Capacity 1 shared by two tiers that each allow 10. */
  async function seedCappedEvent(
    t: ReturnType<typeof convexTest>,
    overrides: {resaleEnabled?: boolean} = {},
  ) {
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {name: 'Own Hold Org', isPlatformOrganizer: true},
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Own Hold Event',
      ticketTiers: [
        {
          id: TIER_A,
          name: 'Tier A',
          pricing: {kind: 'fixed', priceCents: 1500},
          limit: 10,
        },
        {
          id: TIER_B,
          name: 'Tier B',
          pricing: {kind: 'fixed', priceCents: 2500},
          limit: 10,
        },
      ],
      totalTickets: 1,
      maxTicketsPerUser: 4,
      date: '2030-12-15',
      visibility: 'public',
      ticketSalesStatus: 'active',
      resaleEnabled: overrides.resaleEnabled,
      organizerId,
    });
    return eventId;
  }

  const createUser = (t: ReturnType<typeof convexTest>, name: string) =>
    t.mutation(api.testing.users.createUserDirectly, {
      name,
      email: `${name.toLowerCase().replaceAll(' ', '-')}@example.com`,
    });

  async function seedGuest(t: ReturnType<typeof convexTest>, email: string) {
    const now = Date.now();
    const sessionToken = `guest-${email}-${Math.random()}`;
    await t.mutation(api.testing.guest_sessions.seedGuestSession, {
      email,
      sessionToken,
      expiresAt: now + 24 * 60 * 60 * 1000,
      lastActiveAt: now,
    });
    return sessionToken;
  }

  function availabilityAs(
    t: ReturnType<typeof convexTest>,
    eventId: Id<'events'>,
    caller: {userId?: Id<'users'>; guestSessionToken?: string},
    now = Date.now(),
  ) {
    const client = caller.userId ? t.withIdentity({subject: caller.userId}) : t;
    return client.query(api.events.public.getAvailability, {
      eventId,
      now,
      ...(caller.guestSessionToken
        ? {guestSessionToken: caller.guestSessionToken}
        : {}),
    });
  }

  it('gives a signed-in buyer back the capacity their own hold takes, in every tier', async () => {
    const t = convexTest();
    const eventId = await seedCappedEvent(t);
    const buyer = await createUser(t, 'Holding Buyer');
    const other = await createUser(t, 'Other Buyer');
    await t.withIdentity({subject: buyer}).mutation(api.orders.core.open, {
      eventId,
      tier: TIER_A,
      quantity: 1,
      totalAmount: 1500,
    });

    const own = await availabilityAs(t, eventId, {userId: buyer});
    expect(own?.isSoldOut).toBe(false);
    expect(own?.soldOutTierIds).toEqual([]);
    expect(own?.tierRemaining).toEqual({[TIER_A]: 1, [TIER_B]: 1});

    const others = await availabilityAs(t, eventId, {userId: other});
    expect(others?.isSoldOut).toBe(true);
    expect(others?.tierRemaining).toEqual({[TIER_A]: 0, [TIER_B]: 0});

    // The server agrees: a new checkout in the other tier releases the hold.
    await expect(
      t.withIdentity({subject: buyer}).mutation(api.orders.core.open, {
        eventId,
        tier: TIER_B,
        quantity: 1,
        totalAmount: 2500,
      }),
    ).resolves.toBeDefined();
  });

  it('gives a guest back their own hold only for the session token that opened it', async () => {
    const t = convexTest();
    const eventId = await seedCappedEvent(t);
    const holderToken = await seedGuest(t, 'holder@example.com');
    const otherToken = await seedGuest(t, 'other@example.com');
    await t.mutation(api.orders.core.openForGuest, {
      sessionToken: holderToken,
      eventId,
      tier: TIER_A,
      quantity: 1,
      totalAmount: 1500,
      termsAccepted: true,
    });

    const own = await availabilityAs(t, eventId, {
      guestSessionToken: holderToken,
    });
    expect(own?.isSoldOut).toBe(false);
    expect(own?.tierRemaining).toEqual({[TIER_A]: 1, [TIER_B]: 1});

    for (const caller of [
      {guestSessionToken: otherToken},
      {guestSessionToken: 'not-a-real-token'},
      {},
    ]) {
      const result = await availabilityAs(t, eventId, caller);
      expect(result?.isSoldOut).toBe(true);
      expect(result?.tierRemaining).toEqual({[TIER_A]: 0, [TIER_B]: 0});
    }
  });

  it('ignores a guest token when the caller is signed in', async () => {
    const t = convexTest();
    const eventId = await seedCappedEvent(t);
    const guestToken = await seedGuest(t, 'guest-holder@example.com');
    const user = await createUser(t, 'Signed In Viewer');
    await t.mutation(api.orders.core.openForGuest, {
      sessionToken: guestToken,
      eventId,
      tier: TIER_A,
      quantity: 1,
      totalAmount: 1500,
      termsAccepted: true,
    });

    const result = await availabilityAs(t, eventId, {
      userId: user,
      guestSessionToken: guestToken,
    });
    expect(result?.isSoldOut).toBe(true);
  });

  it('does not give back an own order past its expiry', async () => {
    const t = convexTest();
    const eventId = await seedCappedEvent(t);
    const buyer = await createUser(t, 'Expired Holder');
    await t.withIdentity({subject: buyer}).mutation(api.orders.core.open, {
      eventId,
      tier: TIER_A,
      quantity: 1,
      totalAmount: 1500,
    });

    const afterExpiry = await availabilityAs(
      t,
      eventId,
      {userId: buyer},
      Date.now() + ORDER_HOLD_MS + 1,
    );
    expect(afterExpiry?.isSoldOut).toBe(true);
    expect(afterExpiry?.tierRemaining).toEqual({[TIER_A]: 0, [TIER_B]: 0});
  });

  it("counts the listing the buyer's own resale order holds as available to them", async () => {
    const t = convexTest();
    const eventId = await seedCappedEvent(t, {resaleEnabled: true});
    const seller = await createUser(t, 'Resale Seller');
    const buyer = await createUser(t, 'Resale Buyer');
    const other = await createUser(t, 'Resale Onlooker');
    const ticketId = await t.mutation(api.testing.tickets.seedTicket, {
      userId: seller,
      eventId,
      status: 'valid',
      tier: TIER_A,
      trustSource: 'open_access',
    });
    await t.run(async (ctx) => {
      const event = await ctx.db.get('events', eventId);
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Test seed: count the seller's ticket as sold so primary is sold out and resale opens.
      await ctx.db.patch('event_inventory', event!.inventoryId!, {
        soldCount: 1,
        tierCounts: {[TIER_A]: {soldCount: 1, heldCount: 0}},
      });
    });
    await t.mutation(api.testing.resale.seedResaleListing, {
      ticketId,
      eventId,
      sellerId: seller,
      status: 'listed',
    });
    await t
      .withIdentity({subject: buyer})
      .mutation(api.orders.core.openResale, {
        eventId,
        tier: TIER_A,
        totalAmount: 1500,
      });

    const own = await availabilityAs(t, eventId, {userId: buyer});
    expect(own?.isSoldOut).toBe(true);
    expect(own?.resaleAvailable).toBe(1);
    expect(own?.resaleTierIds).toEqual([TIER_A]);

    const others = await availabilityAs(t, eventId, {userId: other});
    expect(others?.resaleAvailable).toBe(0);
    expect(others?.resaleTierIds).toEqual([]);
  });
});

describe('events.getAvailability latestPaidOrder', () => {
  async function seedMixedEvent(t: ReturnType<typeof convexTest>) {
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {name: 'Latest Paid Org', isPlatformOrganizer: true},
    );
    return await t.mutation(api.testing.events.seedEvent, {
      title: 'Latest Paid Event',
      date: '2030-12-15',
      totalTickets: 10,
      maxTicketsPerUser: 6,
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

  it('returns the newest active completed paid order for a signed-in buyer and omits it for free orders, refunded orders, or other callers', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2030-06-01T10:00:00.000Z'));
      const t = convexTest();
      const eventId = await seedMixedEvent(t);
      const buyer = await t.mutation(api.testing.users.createUserDirectly, {
        name: 'Paid Buyer',
        email: 'latest-paid-buyer@example.com',
      });
      const other = await t.mutation(api.testing.users.createUserDirectly, {
        name: 'Other Viewer',
        email: 'latest-paid-other@example.com',
      });
      const asBuyer = t.withIdentity({subject: buyer});
      const asOther = t.withIdentity({subject: other});

      // Free orders do not populate latestPaidOrder.
      await asBuyer.mutation(api.orders.core.claimFreeTicket, {
        eventId,
        quantity: 1,
        tier: 'free',
        idempotencyKey: 'idem-avail-free-only',
      });
      const afterFree = await asBuyer.query(api.events.public.getAvailability, {
        eventId,
        now: Date.now(),
      });
      expect(afterFree?.latestPaidOrder).toBeUndefined();

      // An open (uncompleted) paid order does not populate latestPaidOrder.
      const order1 = await asBuyer.mutation(api.orders.core.open, {
        eventId,
        quantity: 1,
        tier: 'regular',
        totalAmount: 2500,
      });
      const whileOpen = await asBuyer.query(api.events.public.getAvailability, {
        eventId,
        now: Date.now(),
      });
      expect(whileOpen?.latestPaidOrder).toBeUndefined();

      // Completing the paid order populates latestPaidOrder for the buyer only.
      await t.action(internal.orders.core.settlePaidOrderFromStripe, {
        orderId: order1.orderId,
        stripePaymentIntentId: 'pi_avail_1',
        stripeChargeId: 'ch_avail_1',
        note: 'avail_1',
      });
      const order1Doc = await t.run((ctx) =>
        ctx.db.get('ticket_orders', order1.orderId),
      );

      const afterFirstPaid = await asBuyer.query(
        api.events.public.getAvailability,
        {eventId, now: Date.now()},
      );
      expect(afterFirstPaid?.latestPaidOrder).toEqual({
        orderId: order1.orderId,
        quantity: 1,
        completedAt: order1Doc!.completedAt,
      });

      const asOtherResult = await asOther.query(
        api.events.public.getAvailability,
        {eventId, now: Date.now()},
      );
      const asAnonResult = await t.query(api.events.public.getAvailability, {
        eventId,
        now: Date.now(),
      });
      expect(asOtherResult?.latestPaidOrder).toBeUndefined();
      expect(asAnonResult?.latestPaidOrder).toBeUndefined();

      // Second completed paid order supersedes latestPaidOrder.
      vi.setSystemTime(new Date('2030-06-01T10:10:00.000Z'));
      const order2 = await asBuyer.mutation(api.orders.core.open, {
        eventId,
        quantity: 2,
        tier: 'regular',
        totalAmount: 5000,
        acknowledgedPaidOrderId: order1.orderId,
      });
      await t.action(internal.orders.core.settlePaidOrderFromStripe, {
        orderId: order2.orderId,
        stripePaymentIntentId: 'pi_avail_2',
        stripeChargeId: 'ch_avail_2',
        note: 'avail_2',
      });
      const order2Doc = await t.run((ctx) =>
        ctx.db.get('ticket_orders', order2.orderId),
      );

      const afterSecondPaid = await asBuyer.query(
        api.events.public.getAvailability,
        {eventId, now: Date.now()},
      );
      expect(afterSecondPaid?.latestPaidOrder).toEqual({
        orderId: order2.orderId,
        quantity: 2,
        completedAt: order2Doc!.completedAt,
      });

      // Refunding all tickets on order2 falls back to order1 (even when used).
      const [order1Tickets, order2Tickets] = await Promise.all([
        t.run((ctx) =>
          ctx.db
            .query('tickets')
            .withIndex('by_order', (q) => q.eq('orderId', order1.orderId))
            .collect(),
        ),
        t.run((ctx) =>
          ctx.db
            .query('tickets')
            .withIndex('by_order', (q) => q.eq('orderId', order2.orderId))
            .collect(),
        ),
      ]);
      for (const ticket of order2Tickets) {
        await t.mutation(api.testing.tickets.setTicketStatus, {
          ticketId: ticket._id,
          status: 'refunded',
        });
      }
      await t.mutation(api.testing.tickets.setTicketStatus, {
        ticketId: order1Tickets[0]!._id,
        status: 'used',
      });

      const afterOrder2Refund = await asBuyer.query(
        api.events.public.getAvailability,
        {eventId, now: Date.now()},
      );
      expect(afterOrder2Refund?.latestPaidOrder).toEqual({
        orderId: order1.orderId,
        quantity: 1,
        completedAt: order1Doc!.completedAt,
      });

      // Refunding order1 leaves no active paid orders.
      await t.mutation(api.testing.tickets.setTicketStatus, {
        ticketId: order1Tickets[0]!._id,
        status: 'refunded',
      });
      const afterAllRefunded = await asBuyer.query(
        api.events.public.getAvailability,
        {eventId, now: Date.now()},
      );
      expect(afterAllRefunded?.latestPaidOrder).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the guest ticket count and latest paid order only to the purchasing session', async () => {
    const t = convexTest();
    const eventId = await seedMixedEvent(t);
    const now = Date.now();
    const ownerToken = `guest-owner-${Math.random()}`;
    const otherToken = `guest-other-${Math.random()}`;
    await t.mutation(api.testing.guest_sessions.seedGuestSession, {
      email: 'guest-latest-paid@example.com',
      sessionToken: ownerToken,
      expiresAt: now + 24 * 60 * 60 * 1000,
      lastActiveAt: now,
    });
    await t.mutation(api.testing.guest_sessions.seedGuestSession, {
      email: 'guest-latest-paid@example.com',
      sessionToken: otherToken,
      expiresAt: now + 24 * 60 * 60 * 1000,
      lastActiveAt: now,
    });
    const signedInViewer = await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Signed In Non-Buyer',
        email: 'signed-in-non-buyer@example.com',
      },
    );

    const guestOrder = await t.mutation(api.orders.core.openForGuest, {
      sessionToken: ownerToken,
      eventId,
      quantity: 2,
      tier: 'regular',
      totalAmount: 5000,
      termsAccepted: true,
    });
    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: guestOrder.orderId,
      stripePaymentIntentId: 'pi_guest_avail_1',
      stripeChargeId: 'ch_guest_avail_1',
      note: 'guest_avail_1',
    });
    const orderDoc = await t.run((ctx) =>
      ctx.db.get('ticket_orders', guestOrder.orderId),
    );

    const ownerAvail = await t.query(api.events.public.getAvailability, {
      eventId,
      now: Date.now(),
      guestSessionToken: ownerToken,
    });
    expect(ownerAvail?.userTicketCount).toBe(2);
    expect(ownerAvail?.latestPaidOrder).toEqual({
      orderId: guestOrder.orderId,
      quantity: 2,
      completedAt: orderDoc!.completedAt,
    });

    for (const query of [
      t.query(api.events.public.getAvailability, {
        eventId,
        now: Date.now(),
        guestSessionToken: otherToken,
      }),
      t.query(api.events.public.getAvailability, {
        eventId,
        now: Date.now(),
        guestSessionToken: 'not-a-real-guest-token',
      }),
      t.query(api.events.public.getAvailability, {
        eventId,
        now: Date.now(),
      }),
      t
        .withIdentity({subject: signedInViewer})
        .query(api.events.public.getAvailability, {
          eventId,
          now: Date.now(),
          guestSessionToken: ownerToken,
        }),
    ]) {
      const availability = await query;
      expect(availability?.userTicketCount).toBe(0);
      expect(availability?.latestPaidOrder).toBeUndefined();
    }

    const tickets = await t.run((ctx) =>
      ctx.db
        .query('tickets')
        .withIndex('by_order', (q) => q.eq('orderId', guestOrder.orderId))
        .collect(),
    );
    await t.mutation(api.testing.tickets.setTicketStatus, {
      ticketId: tickets[0]!._id,
      status: 'refunded',
    });
    const partlyRefunded = await t.query(api.events.public.getAvailability, {
      eventId,
      now: Date.now(),
      guestSessionToken: ownerToken,
    });
    expect(partlyRefunded?.userTicketCount).toBe(1);

    // A stale client clock cannot extend access to the session.
    vi.useFakeTimers();
    try {
      vi.setSystemTime(now + 25 * 60 * 60 * 1000);
      const expired = await t.query(api.events.public.getAvailability, {
        eventId,
        now,
        guestSessionToken: ownerToken,
      });
      expect(expired?.userTicketCount).toBe(0);
      expect(expired?.latestPaidOrder).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }

    await t.mutation(api.testing.tickets.setTicketStatus, {
      ticketId: tickets[1]!._id,
      status: 'refunded',
    });
    const afterRefund = await t.query(api.events.public.getAvailability, {
      eventId,
      now: Date.now(),
      guestSessionToken: ownerToken,
    });
    expect(afterRefund?.userTicketCount).toBe(0);
    expect(afterRefund?.latestPaidOrder).toBeUndefined();
  });
});
