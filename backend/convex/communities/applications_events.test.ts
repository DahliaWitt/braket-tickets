import {convexTest, finishAllScheduledFunctions} from '../setup.testing';
import {describe, it, expect, vi} from 'vitest';
import {api} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import {appendFinancialEvent} from '../lib/orders/financial_events';
import {releaseOrderState} from '../lib/orders/release';
import {insertSeedOrder} from '../testing/orders';
import {insertSeedUsers} from '../testing/users';

async function createRootAdmin(
  t: ReturnType<typeof convexTest>,
  name: string,
): Promise<Id<'users'>> {
  const userId = await t.mutation(api.testing.users.createUserDirectly, {
    name,
    email: `${name.toLowerCase().replace(/\s+/g, '-')}-${Date.now()}@test.com`,
    isRootAdmin: true,
  });
  return userId;
}

describe('Events', () => {
  it('admin can delete event without tickets', async () => {
    const t = convexTest();
    const adminId = await createRootAdmin(t, 'Admin');

    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Test Org',
        slug: 'test-org',
      },
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Dead Event',
      date: '2024-01-01T00:00:00.000Z',
      price: 0,
      totalTickets: 10,
      status: 'draft',
      visibility: 'public',
      organizerId,
    });

    const admin = t.withIdentity({subject: adminId});
    await admin.mutation(api.events.management.remove, {id: eventId});

    const event = await t.run(async (ctx) => await ctx.db.get(eventId));
    expect(event).toBeNull();
  });

  it('admin deletes events with more than 200 released orders via scheduled continuation', async () => {
    vi.useFakeTimers();
    try {
      const t = convexTest();
      const adminId = await createRootAdmin(t, 'Admin');

      const organizerId = await t.mutation(
        api.testing.communities.seedOrganizer,
        {
          name: 'Test Org',
          slug: 'test-org-batched-delete',
        },
      );
      const eventId = await t.mutation(api.testing.events.seedEvent, {
        title: 'Busy Event',
        date: '2026-01-01T00:00:00.000Z',
        price: 2500,
        totalTickets: 500,
        status: 'published',
        visibility: 'public',
        organizerId,
      });
      const inventoryId = await t.run(
        async (ctx) => (await ctx.db.get('events', eventId))!.inventoryId!,
      );

      await t.run(async (ctx) => {
        for (let index = 0; index < 201; index += 1) {
          const [userId] = await insertSeedUsers(ctx, [
            {
              name: `Released Order User ${index}`,
              email: `released-order-${index}@example.com`,
            },
          ]);
          const {orderId} = await insertSeedOrder(ctx, {
            userId,
            eventId,
            amount: 2500,
            quantity: 1,
            status: 'pending',
            tier: 'regular',
            trustSource: 'open_access',
            stripePaymentIntentId: `pi_batched_${index}`,
          });
          await releaseOrderState(ctx.db, {orderId, reason: 'cancelled'});
          await appendFinancialEvent(ctx.db, {
            orderId,
            eventId,
            kind: 'payment_captured',
            amountCents: 2500,
            stripePaymentIntentId: `pi_batched_${index}`,
            stripeChargeId: `ch_batched_${index}`,
          });
        }
      });

      const admin = t.withIdentity({subject: adminId});
      await admin.mutation(api.events.management.remove, {id: eventId});

      await finishAllScheduledFunctions(t);

      const [event, inventory, remainingOrders, remainingFinancialEvents] =
        await Promise.all([
          t.run(async (ctx) => await ctx.db.get(eventId)),
          t.run(async (ctx) => await ctx.db.get(inventoryId)),
          t.run(async (ctx) =>
            ctx.db
              .query('ticket_orders')
              .withIndex('by_event_and_state', (q) =>
                q.eq('eventId', eventId).eq('state', 'released'),
              )
              .collect(),
          ),
          t.run(async (ctx) =>
            ctx.db
              .query('order_financial_events')
              .withIndex('by_event', (q) => q.eq('eventId', eventId))
              .collect(),
          ),
        ]);

      expect(event).toBeNull();
      expect(inventory).toBeNull();
      expect(remainingOrders).toHaveLength(0);
      expect(remainingFinancialEvents).toHaveLength(0);

      const auditLog = await t.run(async (ctx) =>
        ctx.db
          .query('adminAuditLogs')
          .withIndex('by_organizer', (q) => q.eq('organizerId', organizerId))
          .first(),
      );
      expect(auditLog?.action).toBe('event.delete');
    } finally {
      vi.useRealTimers();
    }
  });

  it('prevents deleting event with completed orders', async () => {
    const t = convexTest();
    const adminId = await createRootAdmin(t, 'Admin');

    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Test Org',
        slug: 'test-org-delete-blocked',
      },
    );
    const eventId = (await t.mutation(api.testing.events.seedEvent, {
      title: 'Blocked Delete Event',
      date: '2026-01-01T00:00:00.000Z',
      price: 2500,
      totalTickets: 100,
      status: 'published',
      visibility: 'public',
      organizerId,
    })) as Id<'events'>;
    const userId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Completed Order User',
      email: 'completed-order-user@example.com',
    });
    await t.mutation(api.testing.orders.seedPayment, {
      userId,
      eventId,
      amount: 2500,
      status: 'completed',
      trustSource: 'open_access',
    });

    const admin = t.withIdentity({subject: adminId});
    await expect(
      admin.mutation(api.events.management.remove, {id: eventId}),
    ).rejects.toThrow(/completed orders/i);
  });

  it('admin deletes an event when a released order has more than 200 financial events', async () => {
    vi.useFakeTimers();
    try {
      const t = convexTest();
      const adminId = await createRootAdmin(t, 'Admin');

      const organizerId2 = await t.mutation(
        api.testing.communities.seedOrganizer,
        {
          name: 'Test Org',
          slug: 'test-org-batched-financial-events',
        },
      );
      const eventId2 = await t.mutation(api.testing.events.seedEvent, {
        title: 'Deep Cleanup Event',
        date: '2026-01-01T00:00:00.000Z',
        price: 2500,
        totalTickets: 500,
        status: 'published',
        visibility: 'public',
        organizerId: organizerId2,
      });
      const {inventoryId, orderId} = await t.run(async (ctx) => {
        const event = await ctx.db.get('events', eventId2);
        const inventoryId = event!.inventoryId!;

        const [userId] = await insertSeedUsers(ctx, [
          {
            name: 'Released Order User',
            email: 'released-order-financial-events@example.com',
          },
        ]);
        const {orderId} = await insertSeedOrder(ctx, {
          userId,
          eventId: eventId2,
          amount: 2500,
          quantity: 1,
          status: 'pending',
          tier: 'regular',
          trustSource: 'open_access',
          stripePaymentIntentId: 'pi_deep_cleanup',
        });
        await releaseOrderState(ctx.db, {orderId, reason: 'cancelled'});

        for (let index = 0; index < 201; index += 1) {
          // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- 201 ledger rows on one order; the production ledger writer keeps one capture per order
          await ctx.db.insert('order_financial_events', {
            orderId,
            eventId: eventId2,
            currency: 'USD',
            kind: 'payment_captured',
            amountCents: 2500,
            stripePaymentIntentId: `pi_deep_cleanup_${index}`,
            stripeChargeId: `ch_deep_cleanup_${index}`,
            occurredAt: Date.now() + index,
          });
        }

        return {inventoryId, orderId};
      });

      const admin = t.withIdentity({subject: adminId});
      await admin.mutation(api.events.management.remove, {id: eventId2});

      await finishAllScheduledFunctions(t);

      const [event, inventory, order, financialEvents] = await Promise.all([
        t.run(async (ctx) => await ctx.db.get(eventId2)),
        t.run(async (ctx) => await ctx.db.get(inventoryId)),
        t.run(async (ctx) => await ctx.db.get('ticket_orders', orderId)),
        t.run(async (ctx) =>
          ctx.db
            .query('order_financial_events')
            .withIndex('by_order', (q) => q.eq('orderId', orderId))
            .collect(),
        ),
      ]);

      expect(event).toBeNull();
      expect(inventory).toBeNull();
      expect(order).toBeNull();
      expect(financialEvents).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('prevents deleting event with tickets', async () => {
    const t = convexTest();
    const adminId = await createRootAdmin(t, 'Admin');

    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Test Org',
        slug: 'test-org-with-tickets',
      },
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Event with tickets',
      date: '2024-01-01T00:00:00.000Z',
      price: 100,
      totalTickets: 10,
      status: 'published',
      visibility: 'public',
      organizerId,
    });
    await t.mutation(api.testing.tickets.seedTicket, {
      eventId,
      userId: adminId,
      status: 'valid',
      tier: 'regular',
      trustSource: 'open_access',
    });

    const admin = t.withIdentity({subject: adminId});
    await expect(
      admin.mutation(api.events.management.remove, {id: eventId}),
    ).rejects.toThrow(/existing tickets/i);
  });
});
