import {afterEach, describe, expect, it, vi} from 'vitest';
import type {EventTicketTier} from '@shared/domain/ticket-tier';
import {
  createAutoDrainConvexTest,
  finishAllScheduledFunctions,
} from '../../setup.testing';
import {api, internal} from '../../_generated/api';
import type {Id} from '../../_generated/dataModel';
import {addMember, authz} from '../authz';

const convexTest = createAutoDrainConvexTest();

async function setupSoldOutEventWithSubscriber(options: {
  subscriptionEmail: string;
  userEmail: string | null;
  visibility?: 'public' | 'public_viewable' | 'private';
}) {
  const t = convexTest();

  const orgId = await t.mutation(api.testing.communities.seedOrganizer, {
    name: 'Resale Community',
  });

  const sellerId = await t.mutation(api.testing.users.createUserDirectly, {
    name: 'Seller',
    email: 'seller@example.com',
  });

  const subscriberId: Id<'users'> =
    options.userEmail === null
      ? // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- no production seed path for a user without an email; canonical user lookup must return null for this branch
        await t.run(async (ctx) => ctx.db.insert('users', {name: 'Subscriber'}))
      : await t.mutation(api.testing.users.createUserDirectly, {
          name: 'Subscriber',
          email: options.userEmail,
        });

  // Sold-out event (totalTickets=1, soldCount=1 → remaining=0 so
  // notifySubscribersForListedTicket proceeds past the inventory gate).
  const eventId = await t.mutation(api.testing.events.seedEvent, {
    title: 'Sold Out Event',
    date: '2099-01-01T00:00:00.000Z',
    price: 1000,
    organizerId: orgId,
    totalTickets: 1,
    visibility: options.visibility ?? 'public',
    soldCount: 1,
    resaleEnabled: true,
  });

  // Use production seed helpers to get a real ticket + order pair, then
  // directly insert the resale_listing and resale_notifications rows (no
  // production mutation creates these minimal shapes without driving the
  // full purchase/list flow, which is out of scope for this test).
  const ticketId = await t.mutation(api.testing.tickets.seedTicket, {
    userId: sellerId,
    eventId,
    status: 'valid',
    tier: 'regular',
    trustSource: 'open_access',
  });

  await t.mutation(api.testing.resale.seedResaleListing, {
    ticketId,
    eventId,
    sellerId,
    status: 'listed',
  });

  const subscriptionId = await t.run(async (ctx) =>
    // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- test setup for resale_notifications with a stored email distinct from the canonical user email
    ctx.db.insert('resale_notifications', {
      userId: subscriberId,
      eventId,
      email: options.subscriptionEmail,
    }),
  );

  return {t, eventId, sellerId, subscriberId, subscriptionId};
}

describe('notifySubscribersForListedTicketState', () => {
  it('uses the canonical users.email when it differs from stored subscription email', async () => {
    const {t, eventId, sellerId, subscriptionId} =
      await setupSoldOutEventWithSubscriber({
        subscriptionEmail: 'stale-email@example.com',
        userEmail: 'fresh-email@example.com',
      });

    const count = await t.mutation(
      internal.resale.listings.notifySubscribersForListedTicket,
      {eventId, sellerId},
    );
    expect(count).toBe(1);

    const subscription = await t.run(async (ctx) =>
      ctx.db.get('resale_notifications', subscriptionId),
    );
    expect(subscription).not.toBeNull();
    expect(subscription?.email).toBe('fresh-email@example.com');
    expect(subscription?.notifiedAt).toEqual(expect.any(Number));
  });

  it('falls back to the stored subscription email when users.email is unavailable', async () => {
    const {t, eventId, sellerId, subscriptionId} =
      await setupSoldOutEventWithSubscriber({
        subscriptionEmail: 'stored-email@example.com',
        userEmail: null,
      });

    const count = await t.mutation(
      internal.resale.listings.notifySubscribersForListedTicket,
      {eventId, sellerId},
    );
    expect(count).toBe(1);

    const subscription = await t.run(async (ctx) =>
      ctx.db.get('resale_notifications', subscriptionId),
    );
    expect(subscription).not.toBeNull();
    // Stored subscription email is preserved (no canonical email to promote).
    expect(subscription?.email).toBe('stored-email@example.com');
    expect(subscription?.notifiedAt).toEqual(expect.any(Number));
  });

  it('removes and skips subscribers who no longer have purchase access', async () => {
    const {t, eventId, sellerId, subscriptionId} =
      await setupSoldOutEventWithSubscriber({
        subscriptionEmail: 'private-subscriber@example.com',
        userEmail: 'private-subscriber@example.com',
        visibility: 'private',
      });

    const count = await t.mutation(
      internal.resale.listings.notifySubscribersForListedTicket,
      {eventId, sellerId},
    );
    expect(count).toBe(0);

    const subscription = await t.run(async (ctx) =>
      ctx.db.get('resale_notifications', subscriptionId),
    );
    expect(subscription).toBeNull();
  });
});

describe('subscribeToResaleNotifications', () => {
  it('rejects subscribers who cannot purchase the event', async () => {
    const t = convexTest();
    const orgId = await t.mutation(api.testing.communities.seedOrganizer, {
      name: 'Private Resale Community',
    });
    const userId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Private Outsider',
      email: 'private-outsider@example.com',
    });
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Private Resale Event',
      date: '2099-01-01T00:00:00.000Z',
      price: 1000,
      organizerId: orgId,
      totalTickets: 1,
      visibility: 'private',
      soldCount: 1,
      resaleEnabled: true,
    });

    const asUser = t.withIdentity({subject: userId});
    await expect(
      asUser.mutation(api.resale.listings.subscribeToResaleNotifications, {
        eventId,
      }),
    ).rejects.toThrow('Not authorized to subscribe to this event');
  });

  it('allows subscribers with shared purchase access', async () => {
    const t = convexTest();
    const eventOrgId = await t.mutation(api.testing.communities.seedOrganizer, {
      name: 'Shared Resale Event Community',
    });
    const trustedOrgId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Trusted Resale Community',
      },
    );
    const userId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Shared Resale Subscriber',
      email: 'shared-resale-subscriber@example.com',
    });
    await t.mutation(api.testing.trust_links.seedTrustLink, {
      trustingOrganizerId: eventOrgId,
      trustedOrganizerId: trustedOrgId,
      createdBy: userId,
    });
    await t.run(async (ctx) => addMember(ctx, userId, trustedOrgId));

    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Shared Private Resale Event',
      date: '2099-01-01T00:00:00.000Z',
      price: 1000,
      organizerId: eventOrgId,
      totalTickets: 1,
      visibility: 'private',
      soldCount: 1,
      resaleEnabled: true,
    });

    const asUser = t.withIdentity({subject: userId});
    const subscriptionId = await asUser.mutation(
      api.resale.listings.subscribeToResaleNotifications,
      {eventId},
    );

    const subscription = await t.run(async (ctx) =>
      ctx.db.get('resale_notifications', subscriptionId),
    );
    expect(subscription?.userId).toBe(userId);
    expect(subscription?.eventId).toBe(eventId);
  });
});

describe('resale notifications and tier visibility', () => {
  async function setupTieredResale() {
    const t = convexTest();
    const orgId = await t.mutation(api.testing.communities.seedOrganizer, {
      name: 'Tiered Resale Community',
    });
    const sellerId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Tier Seller',
      email: 'tier-seller@example.com',
    });
    const memberId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Tier Member',
      email: 'tier-member@example.com',
    });
    await t.mutation(api.testing.applications.seedApprovedApplication, {
      userId: memberId,
      organizerId: orgId,
    });
    const outsiderId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Tier Outsider',
      email: 'tier-outsider@example.com',
    });
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Tiered Sold Out Event',
      date: '2099-01-01T00:00:00.000Z',
      organizerId: orgId,
      totalTickets: 1,
      visibility: 'public',
      resaleEnabled: true,
      ticketTiers: [
        {id: 'open', name: 'Open', pricing: {kind: 'fixed', priceCents: 1000}},
        {
          id: 'members',
          name: 'Members',
          pricing: {kind: 'fixed', priceCents: 1000},
          visibility: 'public_viewable',
        },
        {
          id: 'secret',
          name: 'Secret',
          pricing: {kind: 'fixed', priceCents: 1000},
          visibility: 'private',
        },
      ],
    });
    const ticketId = await t.mutation(api.testing.tickets.seedTicket, {
      userId: sellerId,
      eventId,
      status: 'valid',
      tier: 'secret',
      trustSource: 'direct',
    });
    await t.mutation(api.testing.resale.seedResaleListing, {
      ticketId,
      eventId,
      sellerId,
      status: 'listed',
    });
    const subscriptions = {
      member: await t
        .withIdentity({subject: memberId})
        .mutation(api.resale.listings.subscribeToResaleNotifications, {
          eventId,
        }),
      outsider: await t
        .withIdentity({subject: outsiderId})
        .mutation(api.resale.listings.subscribeToResaleNotifications, {
          eventId,
        }),
    };
    return {t, eventId, sellerId, subscriptions};
  }

  async function notifiedAt(
    t: ReturnType<typeof convexTest>,
    subscriptionId: Id<'resale_notifications'>,
  ) {
    // t.run serializes `undefined` to `null`.
    return t.run(
      async (ctx) =>
        (await ctx.db.get('resale_notifications', subscriptionId))
          ?.notifiedAt ?? null,
    );
  }

  for (const tier of ['secret', 'members']) {
    it(`notifies only subscribers who can buy a listed ${tier} ticket`, async () => {
      const {t, eventId, sellerId, subscriptions} = await setupTieredResale();

      const count = await t.mutation(
        internal.resale.listings.notifySubscribersForListedTicket,
        {eventId, sellerId, tier},
      );
      expect(count).toBe(1);
      expect(await notifiedAt(t, subscriptions.member)).toEqual(
        expect.any(Number),
      );
      expect(await notifiedAt(t, subscriptions.outsider)).toBeNull();
      // The outsider stays subscribed for tiers they can buy.
      const outsiderRow = await t.run((ctx) =>
        ctx.db.get('resale_notifications', subscriptions.outsider),
      );
      expect(outsiderRow).not.toBeNull();
    });
  }

  it('notifies everyone who can buy the event for an open tier', async () => {
    const {t, eventId, sellerId} = await setupTieredResale();
    const count = await t.mutation(
      internal.resale.listings.notifySubscribersForListedTicket,
      {eventId, sellerId, tier: 'open'},
    );
    expect(count).toBe(2);
  });

  it('notifies only vetted subscribers for a job scheduled without a tier', async () => {
    const {t, eventId, sellerId, subscriptions} = await setupTieredResale();
    const count = await t.mutation(
      internal.resale.listings.notifySubscribersForListedTicket,
      {eventId, sellerId},
    );
    expect(count).toBe(1);
    expect(await notifiedAt(t, subscriptions.outsider)).toBeNull();
  });

  it('passes the listed ticket tier when a ticket is listed', async () => {
    const {t, eventId, sellerId, subscriptions} = await setupTieredResale();
    const secondTicketId = await t.mutation(api.testing.tickets.seedTicket, {
      userId: sellerId,
      eventId,
      status: 'valid',
      tier: 'members',
      trustSource: 'direct',
    });
    await t
      .withIdentity({subject: sellerId})
      .mutation(api.resale.listings.listTicketForResale, {
        ticketId: secondTicketId,
      });
    await finishAllScheduledFunctions(t);
    expect(await notifiedAt(t, subscriptions.member)).toEqual(
      expect.any(Number),
    );
    expect(await notifiedAt(t, subscriptions.outsider)).toBeNull();
  });
});

describe('resale alerts follow the per-caller sold-out rule', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const open = (limit?: number): EventTicketTier => ({
    id: 'open',
    name: 'Open',
    pricing: {kind: 'fixed', priceCents: 1000},
    ...(limit !== undefined ? {limit} : {}),
  });
  const members = (limit: number): EventTicketTier => ({
    id: 'members',
    name: 'Members',
    pricing: {kind: 'fixed', priceCents: 1000},
    visibility: 'public_viewable',
    limit,
  });
  const secret = (limit: number): EventTicketTier => ({
    id: 'secret',
    name: 'Secret',
    pricing: {kind: 'fixed', priceCents: 1000},
    visibility: 'private',
    limit,
  });

  /**
   * Public event with the given tiers. The seller holds one ticket per entry
   * of `sold` (each sold ticket uses up tier stock), and the first one is
   * listed. A vetted member and an unvetted outsider are subscribed.
   */
  async function setup(ticketTiers: EventTicketTier[], sold: string[]) {
    const t = convexTest();
    const orgId = await t.mutation(api.testing.communities.seedOrganizer, {
      name: 'Per Caller Community',
    });
    const sellerId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Seller',
      email: 'per-caller-seller@example.com',
    });
    const memberId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Member',
      email: 'per-caller-member@example.com',
    });
    await t.mutation(api.testing.applications.seedApprovedApplication, {
      userId: memberId,
      organizerId: orgId,
    });
    const outsiderId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Outsider',
      email: 'per-caller-outsider@example.com',
    });
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Per Caller Event',
      date: '2099-01-01T00:00:00.000Z',
      organizerId: orgId,
      totalTickets: 100,
      visibility: 'public',
      resaleEnabled: true,
      ticketTiers,
    });
    const ticketIds: Id<'tickets'>[] = [];
    for (const tier of sold) {
      ticketIds.push(
        await t.mutation(api.testing.tickets.seedTicket, {
          userId: sellerId,
          eventId,
          status: 'valid',
          tier,
          trustSource: 'direct',
        }),
      );
    }
    await t.mutation(api.testing.resale.seedResaleListing, {
      ticketId: ticketIds[0],
      eventId,
      sellerId,
      status: 'listed',
    });
    const subscribe = (userId: Id<'users'>) =>
      t
        .withIdentity({subject: userId})
        .mutation(api.resale.listings.subscribeToResaleNotifications, {
          eventId,
        });
    const subscriptions = {
      member: await subscribe(memberId),
      outsider: await subscribe(outsiderId),
    };
    const notify = (tier: string) =>
      t.mutation(internal.resale.listings.notifySubscribersForListedTicket, {
        eventId,
        sellerId,
        tier,
      });
    const notified = async () =>
      t.run(async (ctx) => {
        const read = async (id: Id<'resale_notifications'>) =>
          (await ctx.db.get('resale_notifications', id))?.notifiedAt !==
          undefined;
        return {
          member: await read(subscriptions.member),
          outsider: await read(subscriptions.outsider),
        };
      });
    return {t, notify, notified};
  }

  function purchaseLookups(canSpy: {mock: {calls: unknown[][]}}) {
    return canSpy.mock.calls.filter((call) => call.includes('event:purchase'));
  }

  it('alerts only the subscriber for whom the event is sold out (D4 example 1)', async () => {
    // Open sold out and listed; Secret (hidden) still on sale. Sold out for
    // the outsider only, so only they hear about the Open listing.
    const {notify, notified} = await setup([open(1), secret(5)], ['open']);
    expect(await notify('open')).toBe(1);
    expect(await notified()).toEqual({member: false, outsider: true});
  });

  it('alerts nobody while a locked tier is on sale (D4 example 2)', async () => {
    const {notify, notified} = await setup([open(1), members(5)], ['open']);
    expect(await notify('open')).toBe(0);
    expect(await notified()).toEqual({member: false, outsider: false});
  });

  it('does no vetted lookups for an ordinary public event', async () => {
    const {notify, notified} = await setup([open(1)], ['open']);
    const canSpy = vi.spyOn(authz, 'can');
    expect(await notify('open')).toBe(2);
    expect(purchaseLookups(canSpy)).toEqual([]);
    expect(await notified()).toEqual({member: true, outsider: true});
  });

  it('does no vetted lookups for an open-tier listing on an event sold out for everyone', async () => {
    const {notify, notified} = await setup(
      [open(1), members(1), secret(1)],
      ['open', 'members', 'secret'],
    );
    const canSpy = vi.spyOn(authz, 'can');
    expect(await notify('open')).toBe(2);
    expect(purchaseLookups(canSpy)).toEqual([]);
    expect(await notified()).toEqual({member: true, outsider: true});
  });

  it('looks up vetted status when the listed tier is restricted', async () => {
    const {notify, notified} = await setup(
      [members(1), open(1), secret(1)],
      ['members', 'open', 'secret'],
    );
    const canSpy = vi.spyOn(authz, 'can');
    expect(await notify('members')).toBe(1);
    expect(purchaseLookups(canSpy).length).toBeGreaterThan(0);
    expect(await notified()).toEqual({member: true, outsider: false});
  });
});
