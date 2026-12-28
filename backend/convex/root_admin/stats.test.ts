import {describe, expect, it} from 'vitest';
import {api} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import {appendFinancialEvent} from '../lib/orders/financial_events';
import {convexTest} from '../setup.testing';
import {insertSeedOrderRow} from '../testing/orders';

const DAY_MS = 24 * 60 * 60 * 1000;

async function seedUser(
  t: ReturnType<typeof convexTest>,
  name: string,
  isRootAdmin = false,
) {
  const email = `${name}@example.com`;
  const userId = (await t.mutation(api.testing.users.createUserDirectly, {
    name,
    email,
    isRootAdmin,
  })) as Id<'users'>;
  return {userId, session: t.withIdentity({subject: userId, email})};
}

describe('getPlatformStats', () => {
  it('refuses anyone who is not a root admin', async () => {
    const t = convexTest();
    const {session} = await seedUser(t, 'member');

    await expect(
      session.query(api.root_admin.stats.getPlatformStats, {
        weeksEndAt: Date.now(),
      }),
    ).rejects.toMatchObject({data: {code: 'FORBIDDEN'}});
  });

  it('totals sales, takes a fee only from connected communities, and counts a resold ticket once', async () => {
    const t = convexTest();
    const now = Date.now();
    const {userId, session} = await seedUser(t, 'root', true);

    const seedEvent = async (
      name: string,
      organizer: {
        isPlatformOrganizer?: boolean;
        stripeConnectedAccountId?: string;
      },
    ) => {
      const organizerId = await t.mutation(
        api.testing.communities.seedOrganizer,
        {name, status: 'published', ...organizer},
      );
      return await t.mutation(api.testing.events.seedEvent, {
        organizerId,
        title: name,
        date: new Date(now + 30 * DAY_MS).toISOString(),
        status: 'published',
        visibility: 'public',
      });
    };
    const partnerEventId = await seedEvent('Partner', {
      stripeConnectedAccountId: 'acct_partner',
    });
    const ownEventId = await seedEvent('Own', {isPlatformOrganizer: true});

    const seedOrder = async (order: {
      eventId: Id<'events'>;
      amountCents: number;
      quantity: number;
      daysAgo: number;
      connectedAccountId?: string;
      kind?: 'primary' | 'resale';
      refundedCents?: number;
    }) =>
      await t.run(async (ctx) => {
        const {daysAgo, refundedCents, ...fields} = order;
        const completedAt = now - daysAgo * DAY_MS;
        const orderId = await insertSeedOrderRow(ctx, {
          ...fields,
          userId,
          tier: 'regular',
          state: 'completed',
          expiresAt: completedAt,
          completedAt,
        });
        const row = {orderId, eventId: order.eventId, occurredAt: completedAt};
        await appendFinancialEvent(ctx.db, {
          ...row,
          kind: 'payment_captured',
          amountCents: order.amountCents,
        });
        if (refundedCents) {
          await appendFinancialEvent(ctx.db, {
            ...row,
            kind: 'payment_refunded',
            amountCents: refundedCents,
            stripeRefundId: 're_seller',
          });
        }
      });

    // The seller's order, refunded less a fee when their ticket resold.
    await seedOrder({
      eventId: partnerEventId,
      connectedAccountId: 'acct_partner',
      amountCents: 5000,
      quantity: 1,
      daysAgo: 10,
      refundedCents: 4000,
    });
    await seedOrder({
      eventId: partnerEventId,
      connectedAccountId: 'acct_partner',
      amountCents: 5000,
      quantity: 1,
      daysAgo: 1,
      kind: 'resale',
    });
    // Older than the first signup's week, so only the total includes it.
    await seedOrder({
      eventId: ownEventId,
      amountCents: 10_000,
      quantity: 3,
      daysAgo: 400,
    });

    const stats = await session.query(api.root_admin.stats.getPlatformStats, {
      weeksEndAt: now,
    });

    expect(stats.total).toMatchObject({
      grossCents: 20_000,
      refundedCents: 4000,
      // 2% of the $10 and $50 the partner kept.
      platformFeeCents: 120,
      ticketsSold: 4,
      events: 2,
      communities: 2,
    });
    expect(stats.upcomingEvents).toBe(2);
    expect(stats.weeks.map((week) => week.grossCents)).toEqual([
      ...Array<number>(10).fill(0),
      5000,
      5000,
    ]);
  });
});
