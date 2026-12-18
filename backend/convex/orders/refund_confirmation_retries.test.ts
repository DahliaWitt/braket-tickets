import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {api, internal} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import {convexTest, finishAllScheduledFunctions} from '../setup.testing';
import {REFUND_CONFIRMATION_MAX_ATTEMPTS} from '../lib/orders/refund_confirmation';

/**
 * Recovery for refund confirmations whose enqueue fails inside the refund
 * state application: the refund must still commit, and the rendered email is
 * parked in `refundConfirmationRetries` for the retry cron.
 */

const enqueueControl = vi.hoisted(() => ({failuresRemaining: 0}));

vi.mock('../lib/email_delivery_wrapper', async () => {
  const actual = await vi.importActual<
    typeof import('../lib/email_delivery_wrapper')
  >('../lib/email_delivery_wrapper');
  return {
    ...actual,
    enqueueEmailDelivery: async (
      ...args: Parameters<typeof actual.enqueueEmailDelivery>
    ) => {
      if (enqueueControl.failuresRemaining > 0) {
        enqueueControl.failuresRemaining -= 1;
        throw new Error('scheduler unavailable');
      }
      return await actual.enqueueEmailDelivery(...args);
    },
  };
});

async function seedPaidOrder(
  t: ReturnType<typeof convexTest>,
  buyerEmail: string,
  piSuffix: string,
): Promise<Id<'ticket_orders'>> {
  const buyerId = await t.mutation(api.testing.users.createUserDirectly, {
    name: 'Retry Buyer',
    email: buyerEmail,
  });
  const organizerId = await t.mutation(api.testing.communities.seedOrganizer, {
    name: 'Retry Organizer',
    isPlatformOrganizer: true,
  });
  const eventId = await t.mutation(api.testing.events.seedEvent, {
    title: 'Retry Event',
    price: 2500,
    totalTickets: 10,
    maxTicketsPerUser: 4,
    date: '2030-12-15',
    visibility: 'public',
    ticketSalesStatus: 'active',
    organizerId,
  });
  const order = await t
    .withIdentity({subject: buyerId})
    .mutation(api.orders.core.open, {
      eventId,
      quantity: 2,
      tier: 'regular',
      totalAmount: 5000,
    });
  await t.action(internal.orders.core.settlePaidOrderFromStripe, {
    orderId: order.orderId,
    stripePaymentIntentId: `pi_${piSuffix}`,
    stripeChargeId: `ch_${piSuffix}`,
    note: 'initial_payment',
  });
  return order.orderId;
}

async function getRefundEmails(
  t: ReturnType<typeof convexTest>,
  to: string,
): Promise<Array<{subject: string; html: string}>> {
  const emails = await t.query(api.testing.email.getSentEmails, {to});
  return emails.filter((email) => email.subject.startsWith('Your '));
}

async function listRetries(t: ReturnType<typeof convexTest>) {
  return await t.run(async (ctx) =>
    ctx.db.query('refundConfirmationRetries').take(10),
  );
}

describe('refund confirmation retries', () => {
  const originalIsTest = process.env['IS_TEST'];

  beforeEach(() => {
    process.env['IS_TEST'] = 'true';
    enqueueControl.failuresRemaining = 0;
  });

  afterEach(() => {
    if (originalIsTest === undefined) {
      delete process.env['IS_TEST'];
    } else {
      process.env['IS_TEST'] = originalIsTest;
    }
  });

  it('parks a failed enqueue, keeps refund state, and the retry sends it once', async () => {
    const t = convexTest();
    const buyerEmail = 'retry-buyer@example.com';
    const orderId = await seedPaidOrder(t, buyerEmail, 'retry_park');

    enqueueControl.failuresRemaining = 1;
    await t.mutation(internal.orders.core.applyExternalRefund, {
      orderId,
      refundedAmountCents: 2500,
      stripeRefundId: 're_retry_park',
      ledgerRefundAmountCents: 2500,
    });

    // Refund state committed despite the email failure.
    const tickets = await t.run(async (ctx) =>
      ctx.db
        .query('tickets')
        .withIndex('by_order', (q) => q.eq('orderId', orderId))
        .take(10),
    );
    expect(
      tickets.filter((ticket) => ticket.status === 'refunded'),
    ).toHaveLength(1);
    expect(await getRefundEmails(t, buyerEmail)).toHaveLength(0);
    const parked = await listRetries(t);
    expect(parked).toHaveLength(1);
    expect(parked[0]!.attempts).toBe(1);
    expect(parked[0]!.lastError).toContain('scheduler unavailable');

    const result = await t.mutation(
      internal.orders.refund_confirmation_retries
        .retryPendingRefundConfirmations,
      {},
    );
    expect(result).toEqual({enqueued: 1, failed: 0});
    const sent = await getRefundEmails(t, buyerEmail);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.html).toContain('$25.00 USD');
    expect(await listRetries(t)).toHaveLength(0);

    // A redelivered webhook for the same refund does not send again.
    await t.mutation(internal.orders.core.applyExternalRefund, {
      orderId,
      refundedAmountCents: 2500,
      stripeRefundId: 're_retry_park',
      ledgerRefundAmountCents: 2500,
    });
    expect(await getRefundEmails(t, buyerEmail)).toHaveLength(1);
  });

  it('stops automatic retries after the attempt cap and allows a forced retry', async () => {
    const t = convexTest();
    const buyerEmail = 'retry-cap-buyer@example.com';
    const orderId = await seedPaidOrder(t, buyerEmail, 'retry_cap');

    enqueueControl.failuresRemaining = REFUND_CONFIRMATION_MAX_ATTEMPTS;
    await t.mutation(internal.orders.core.applyExternalRefund, {
      orderId,
      refundedAmountCents: 2500,
      stripeRefundId: 're_retry_cap',
      ledgerRefundAmountCents: 2500,
    });
    for (let i = 1; i < REFUND_CONFIRMATION_MAX_ATTEMPTS; i += 1) {
      const result = await t.mutation(
        internal.orders.refund_confirmation_retries
          .retryPendingRefundConfirmations,
        {},
      );
      expect(result).toEqual({enqueued: 0, failed: 1});
    }
    const exhausted = await listRetries(t);
    expect(exhausted[0]!.attempts).toBe(REFUND_CONFIRMATION_MAX_ATTEMPTS);

    // The cron no longer picks the row up.
    expect(
      await t.mutation(
        internal.orders.refund_confirmation_retries
          .retryPendingRefundConfirmations,
        {},
      ),
    ).toEqual({enqueued: 0, failed: 0});
    expect(await getRefundEmails(t, buyerEmail)).toHaveLength(0);

    // Operator forces the exhausted row once the cause is fixed.
    expect(
      await t.mutation(
        internal.orders.refund_confirmation_retries
          .retryPendingRefundConfirmations,
        {retryId: exhausted[0]!._id},
      ),
    ).toEqual({enqueued: 1, failed: 0});
    expect(await getRefundEmails(t, buyerEmail)).toHaveLength(1);
    expect(await listRetries(t)).toHaveLength(0);
  });

  it('purges exhausted rows after 30 days but keeps recent ones', async () => {
    const t = convexTest();
    const orderId = await seedPaidOrder(t, 'purge-buyer@example.com', 'purge');
    const now = Date.now();
    const base = {
      orderId,
      sourceId: `${orderId}:x`,
      recipient: 'purge-buyer@example.com',
      subject: 'Your refund',
      html: '<p>refund</p>',
      lastError: 'scheduler unavailable',
    };
    await t.run(async (ctx) => {
      await ctx.db.insert('refundConfirmationRetries', {
        ...base,
        dedupKey: 'old-exhausted',
        attempts: REFUND_CONFIRMATION_MAX_ATTEMPTS,
        lastFailedAt: now - 31 * 24 * 60 * 60 * 1000,
      });
      await ctx.db.insert('refundConfirmationRetries', {
        ...base,
        dedupKey: 'recent-exhausted',
        attempts: REFUND_CONFIRMATION_MAX_ATTEMPTS,
        lastFailedAt: now - 24 * 60 * 60 * 1000,
      });
      await ctx.db.insert('refundConfirmationRetries', {
        ...base,
        dedupKey: 'old-pending',
        attempts: 1,
        lastFailedAt: now - 31 * 24 * 60 * 60 * 1000,
      });
    });

    expect(
      await t.mutation(
        internal.orders.refund_confirmation_retries
          .cleanupExhaustedRefundConfirmations,
        {},
      ),
    ).toEqual({deleted: 1});
    const remaining = (await listRetries(t)).map((row) => row.dedupKey).sort();
    expect(remaining).toEqual(['old-pending', 'recent-exhausted']);
  });

  it('purge pages past a full batch of still-retrying old rows', async () => {
    vi.useFakeTimers();
    const t = convexTest();
    const orderId = await seedPaidOrder(t, 'page-buyer@example.com', 'page');
    const old = Date.now() - 31 * 24 * 60 * 60 * 1000;
    await t.run(async (ctx) => {
      for (let i = 0; i < 101; i += 1) {
        await ctx.db.insert('refundConfirmationRetries', {
          orderId,
          dedupKey: `pending-${i}`,
          sourceId: `${orderId}:${i}`,
          recipient: 'page-buyer@example.com',
          subject: 'Your refund',
          html: '<p>refund</p>',
          lastError: 'scheduler unavailable',
          attempts: 1,
          lastFailedAt: old,
        });
      }
      await ctx.db.insert('refundConfirmationRetries', {
        orderId,
        dedupKey: 'exhausted-behind',
        sourceId: `${orderId}:x`,
        recipient: 'page-buyer@example.com',
        subject: 'Your refund',
        html: '<p>refund</p>',
        lastError: 'scheduler unavailable',
        attempts: REFUND_CONFIRMATION_MAX_ATTEMPTS,
        lastFailedAt: old + 1,
      });
    });

    await t.mutation(
      internal.orders.refund_confirmation_retries
        .cleanupExhaustedRefundConfirmations,
      {},
    );
    await finishAllScheduledFunctions(t);

    const remaining = await t.run(async (ctx) =>
      ctx.db
        .query('refundConfirmationRetries')
        .withIndex('by_dedupKey', (q) => q.eq('dedupKey', 'exhausted-behind'))
        .first(),
    );
    expect(remaining).toBeNull();
    vi.useRealTimers();
  });

  it('purge continuations reuse the first run cutoff so the cursor stays valid', async () => {
    vi.useFakeTimers();
    const t = convexTest();
    const orderId = await seedPaidOrder(t, 'cutoff-buyer@example.com', 'cut');
    const retentionMs = 30 * 24 * 60 * 60 * 1000;
    const firstRunCutoff = Date.now() - retentionMs;
    await t.run(async (ctx) => {
      for (let i = 0; i < 101; i += 1) {
        await ctx.db.insert('refundConfirmationRetries', {
          orderId,
          dedupKey: `cutoff-pending-${i}`,
          sourceId: `${orderId}:${i}`,
          recipient: 'cutoff-buyer@example.com',
          subject: 'Your refund',
          html: '<p>refund</p>',
          lastError: 'scheduler unavailable',
          attempts: 1,
          lastFailedAt: firstRunCutoff - 1000,
        });
      }
    });

    const before = Date.now();
    await t.mutation(
      internal.orders.refund_confirmation_retries
        .cleanupExhaustedRefundConfirmations,
      {},
    );

    // The continuation must carry the first run's cutoff: recomputing it
    // from a later clock changes the index range and invalidates the cursor.
    const continuations = await t.run(async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect()).filter(
        (job) => job.name.includes('cleanupExhaustedRefundConfirmations'),
      ),
    );
    expect(continuations).toHaveLength(1);
    const carried: unknown = continuations[0]!.args[0]?.cutoff;
    expect(typeof carried).toBe('number');
    // convex-test's clock can run a few ms ahead of the test's.
    expect(Math.abs((carried as number) - (before - retentionMs))).toBeLessThan(
      5_000,
    );

    // An explicit cutoff is honored: an exhausted row newer than it stays.
    const keptId = await t.run(async (ctx) =>
      ctx.db.insert('refundConfirmationRetries', {
        orderId,
        dedupKey: 'cutoff-exhausted-newer',
        sourceId: `${orderId}:kept`,
        recipient: 'cutoff-buyer@example.com',
        subject: 'Your refund',
        html: '<p>refund</p>',
        lastError: 'scheduler unavailable',
        attempts: REFUND_CONFIRMATION_MAX_ATTEMPTS,
        lastFailedAt: firstRunCutoff - 1000,
      }),
    );
    await t.mutation(
      internal.orders.refund_confirmation_retries
        .cleanupExhaustedRefundConfirmations,
      {cutoff: firstRunCutoff - 10_000},
    );
    expect(
      await t.run((ctx) => ctx.db.get('refundConfirmationRetries', keptId)),
    ).not.toBeNull();
    vi.useRealTimers();
  });
});
