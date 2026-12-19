import {describe, expect, it} from 'vitest';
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
