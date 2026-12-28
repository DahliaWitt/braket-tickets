import {convexTest} from '../setup.testing';
import {describe, expect, it} from 'vitest';
import {api} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import {insertSeedGuest} from '../testing/guests';
import {insertSeedOrder} from '../testing/orders';
import {
  insertSeedResaleListing,
  insertSeedResaleNotification,
} from '../testing/resale';
import {insertSeedTicket} from '../testing/tickets';
import {
  MANAGEMENT_DATASET_LIMITS,
  MANAGEMENT_DATA_TOO_LARGE_CODE,
} from '../lib/management_limits';

async function setupManagementFixture(
  t: ReturnType<typeof convexTest>,
): Promise<{
  adminId: Id<'users'>;
  eventId: Id<'events'>;
}> {
  const adminId = await t.mutation(api.testing.users.createUserDirectly, {
    name: 'Admin',
    email: 'admin-mgmt@test-limits.com',
    isRootAdmin: true,
  });
  const organizerId = await t.mutation(api.testing.communities.seedOrganizer, {
    name: 'Management Org',
    slug: 'management-org',
  });
  const eventId = await t.mutation(api.testing.events.seedEvent, {
    title: 'Large Event',
    date: '2030-06-01T00:00:00.000Z',
    price: 2_000,
    totalTickets: 20_000,
    status: 'published',
    visibility: 'public',
    organizerId,
  });
  return {adminId: adminId as Id<'users'>, eventId: eventId as Id<'events'>};
}

async function insertMany(
  t: ReturnType<typeof convexTest>,
  total: number,
  insertBatch: (offset: number, count: number) => Promise<void>,
): Promise<void> {
  const batchSize = 250;

  for (let offset = 0; offset < total; offset += batchSize) {
    const count = Math.min(batchSize, total - offset);
    await insertBatch(offset, count);
  }
}

async function expectOversizeError(
  call: () => Promise<unknown>,
  limit: number,
): Promise<void> {
  await expect(call()).rejects.toThrow(
    new RegExp(`${MANAGEMENT_DATA_TOO_LARGE_CODE}.*${limit}`),
  );
}

describe('per-surface management query oversized datasets', () => {
  it('summary: throws an explicit limit error when ticket metrics would be truncated', async () => {
    const t = convexTest();
    const {adminId, eventId} = await setupManagementFixture(t);
    const ticketOwnerId = await t.mutation(
      api.testing.users.seedEmaillessUser,
      {name: 'Bulk Ticket Owner'},
    );
    const totalTickets = MANAGEMENT_DATASET_LIMITS.tickets + 1;

    await insertMany(t, totalTickets, async (_offset, count) => {
      await t.run(async (ctx) => {
        for (let index = 0; index < count; index += 1) {
          await insertSeedTicket(ctx, {
            eventId,
            userId: ticketOwnerId,
            status: 'valid',
            tier: 'regular',
          });
        }
      });
    });

    const asAdmin = t.withIdentity({subject: adminId});
    await expectOversizeError(
      () =>
        asAdmin.query(api.events.management.getManagementSummary, {eventId}),
      MANAGEMENT_DATASET_LIMITS.tickets,
    );
  });

  it('guests.listByEvent: throws an explicit limit error when guest metrics would be truncated', async () => {
    const t = convexTest();
    const {adminId, eventId} = await setupManagementFixture(t);
    const totalGuests = MANAGEMENT_DATASET_LIMITS.guests + 1;

    await insertMany(t, totalGuests, async (offset, count) => {
      await t.run(async (ctx) => {
        for (let index = 0; index < count; index += 1) {
          await insertSeedGuest(ctx, {
            eventId,
            name: `Guest ${offset + index}`,
            type: 'guest',
          });
        }
      });
    });

    const asAdmin = t.withIdentity({subject: adminId});
    await expectOversizeError(
      () => asAdmin.query(api.events.guests.listByEvent, {eventId}),
      MANAGEMENT_DATASET_LIMITS.guests,
    );
  });

  it('purchases: throws an explicit limit error when order purchases would be truncated', async () => {
    const t = convexTest();
    const {adminId, eventId} = await setupManagementFixture(t);
    const buyerId = await t.mutation(api.testing.users.seedEmaillessUser, {
      name: 'Bulk Buyer',
    });
    const orderLimit = MANAGEMENT_DATASET_LIMITS.orders;
    const totalOrders = orderLimit + 1;

    await insertMany(t, totalOrders, async (_offset, count) => {
      await t.run(async (ctx) => {
        for (let index = 0; index < count; index += 1) {
          await insertSeedOrder(ctx, {
            userId: buyerId,
            eventId,
            amount: 2500,
            quantity: 1,
            status: 'completed',
            tier: 'regular',
            trustSource: 'open_access',
          });
        }
      });
    });

    const asAdmin = t.withIdentity({subject: adminId});
    await expectOversizeError(
      () =>
        asAdmin.query(api.events.management.getManagementPurchases, {eventId}),
      orderLimit,
    );
  });

  it('resale: throws an explicit limit error when resale listing metrics would be truncated', async () => {
    const t = convexTest();
    const {adminId, eventId} = await setupManagementFixture(t);
    const sellerId = await t.mutation(api.testing.users.seedEmaillessUser, {
      name: 'Bulk Seller',
    });
    const ticketId = await t.mutation(api.testing.tickets.seedTicket, {
      eventId,
      userId: sellerId,
      status: 'valid',
      tier: 'regular',
      trustSource: 'open_access',
    });
    await t.mutation(api.testing.events.setResaleEnabled, {
      eventId,
      resaleEnabled: true,
    });
    const totalListings = MANAGEMENT_DATASET_LIMITS.resaleListings + 1;

    await insertMany(t, totalListings, async (_offset, count) => {
      await t.run(async (ctx) => {
        for (let index = 0; index < count; index += 1) {
          await insertSeedResaleListing(ctx, {
            eventId,
            ticketId,
            sellerId,
            status: 'listed',
          });
        }
      });
    });

    const asAdmin = t.withIdentity({subject: adminId});
    await expectOversizeError(
      () => asAdmin.query(api.events.management.getManagementResale, {eventId}),
      MANAGEMENT_DATASET_LIMITS.resaleListings,
    );
  });

  it('resale: throws an explicit limit error when resale notification metrics would be truncated', async () => {
    const t = convexTest();
    const {adminId, eventId} = await setupManagementFixture(t);
    const userId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Resale Watcher',
      email: 'watcher@example.com',
    });
    const totalNotifications =
      MANAGEMENT_DATASET_LIMITS.resaleNotifications + 1;

    await insertMany(t, totalNotifications, async (_offset, count) => {
      await t.run(async (ctx) => {
        for (let index = 0; index < count; index += 1) {
          await insertSeedResaleNotification(ctx, {
            eventId,
            userId,
            email: 'watcher@example.com',
          });
        }
      });
    });

    const asAdmin = t.withIdentity({subject: adminId});
    await expectOversizeError(
      () => asAdmin.query(api.events.management.getManagementResale, {eventId}),
      MANAGEMENT_DATASET_LIMITS.resaleNotifications,
    );
  });
});
