import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import {api, internal} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import {convexTest} from '../setup.testing';
import {REFUND_CONFIRMATION_MAX_ATTEMPTS} from '../lib/orders/validators';
import {insertRefundRequest} from '../lib/payments/refund_requests';
import {OPS_INVARIANT_NAMES} from '../lib/validators/ops_health';
import {insertSeedEmailFailures} from '../testing/email';
import {
  insertSeedOrderRow,
  insertSeedRefundConfirmationRetry,
} from '../testing/orders';
import {insertSeedWebhookClaim} from '../testing/stripe';
import {
  EMAIL_FAILURE_THRESHOLD,
  OPEN_ORDER_STUCK_GRACE_MS,
  RECENT_FAILURE_LOOKBACK_MS,
  REFUND_PENDING_ALERT_AGE_MS,
  REFUND_QUEUED_ALERT_AGE_MS,
  WEBHOOK_PENDING_ALERT_AGE_MS,
} from './_impl/invariants';

const MINUTE_MS = 60 * 1000;

type T = ReturnType<typeof convexTest>;

async function seedOpenOrder(
  t: T,
  buyer = 'ops-buyer',
): Promise<Id<'ticket_orders'>> {
  const buyerId = await t.mutation(api.testing.users.createUserDirectly, {
    name: 'Ops Buyer',
    email: `${buyer}@example.com`,
  });
  const organizerId = await t.mutation(api.testing.communities.seedOrganizer, {
    name: 'Ops Organizer',
    isPlatformOrganizer: true,
  });
  const eventId = await t.mutation(api.testing.events.seedEvent, {
    title: 'Ops Event',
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
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    });
  return order.orderId;
}

async function setOrderExpiresAt(
  t: T,
  orderId: Id<'ticket_orders'>,
  expiresAt: number,
): Promise<void> {
  await t.mutation(api.testing.orders.overrideOrder, {orderId, expiresAt});
}

async function insertWebhookClaim(
  t: T,
  stripeEventId: string,
  claim:
    | {status: 'pending'; claimedAt: number}
    | {status: 'completed'; claimedAt: number}
    | {status: 'failed'; claimedAt: number; failedAt: number},
): Promise<void> {
  await t.run((ctx) =>
    insertSeedWebhookClaim(ctx, {
      stripeEventId,
      ...claim,
      ...(claim.status === 'failed'
        ? {failureReason: 'stale_timeout' as const}
        : {}),
      ...(claim.status === 'completed' ? {completedAt: claim.claimedAt} : {}),
    }),
  );
}

async function insertRefundRetry(
  t: T,
  orderId: Id<'ticket_orders'>,
  attempts: number,
): Promise<void> {
  await t.run((ctx) =>
    insertSeedRefundConfirmationRetry(ctx, {
      orderId,
      dedupKey: `refund-confirmation-${orderId}-${attempts}`,
      recipient: 'ops-buyer@example.com',
      attempts,
      lastFailedAt: Date.now(),
    }),
  );
}

async function insertEmailFailures(
  t: T,
  count: number,
  source: 'ticket' | 'broadcast',
  failedAt: number,
): Promise<void> {
  await t.run((ctx) => insertSeedEmailFailures(ctx, {count, source, failedAt}));
}

/**
 * Run the check for every invariant, as the crons do, and return the message
 * of each `[ERROR][ops-health]` line logged. A run that throws fails the test:
 * a throw would also reach Sentry.
 */
async function runSweep(t: T): Promise<string[]> {
  for (const invariant of OPS_INVARIANT_NAMES) {
    await t.mutation(internal.monitoring.ops_health.checkOpsInvariant, {
      invariant,
    });
  }
  return Object.keys(opsHealthLogs(errorSpy));
}

let errorSpy: MockInstance<typeof console.error>;

/** Arguments of each `[ERROR][ops-health]` log line, keyed by its message. */
function opsHealthLogs(
  spy: MockInstance<typeof console.error>,
): Record<string, unknown> {
  return Object.fromEntries(
    spy.mock.calls
      .filter((call) => String(call[0]).startsWith('[ERROR][ops-health]'))
      .map((call) => [String(call[0]), call[1]]),
  );
}

describe('checkOpsInvariant', () => {
  beforeEach(() => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    errorSpy.mockRestore();
    vi.useRealTimers();
  });

  it('logs nothing when every invariant holds near its threshold', async () => {
    const t = convexTest();
    const now = Date.now();
    const orderId = await seedOpenOrder(t);
    // Expired, but still inside the release grace window.
    await setOrderExpiresAt(
      t,
      orderId,
      now - OPEN_ORDER_STUCK_GRACE_MS + MINUTE_MS,
    );
    await insertWebhookClaim(t, 'evt_completed', {
      status: 'completed',
      claimedAt: now - 10 * WEBHOOK_PENDING_ALERT_AGE_MS,
    });
    await insertWebhookClaim(t, 'evt_pending_young', {
      status: 'pending',
      claimedAt: now - WEBHOOK_PENDING_ALERT_AGE_MS + MINUTE_MS,
    });
    await insertWebhookClaim(t, 'evt_failed_reported', {
      status: 'failed',
      claimedAt: now - 5 * 24 * 60 * MINUTE_MS,
      failedAt: now - RECENT_FAILURE_LOOKBACK_MS - MINUTE_MS,
    });
    await insertRefundRetry(t, orderId, REFUND_CONFIRMATION_MAX_ATTEMPTS - 1);
    await insertEmailFailures(t, EMAIL_FAILURE_THRESHOLD - 1, 'ticket', now);
    // Bulk-send bounces do not count toward the threshold.
    await insertEmailFailures(t, EMAIL_FAILURE_THRESHOLD * 3, 'broadcast', now);
    // Failures older than the window do not count either.
    await insertEmailFailures(
      t,
      EMAIL_FAILURE_THRESHOLD,
      'ticket',
      now - 2 * 60 * MINUTE_MS,
    );

    expect(await runSweep(t)).toEqual([]);
  });

  it('logs for a webhook claim that failed since the last sweep', async () => {
    const t = convexTest();
    const now = Date.now();
    await insertWebhookClaim(t, 'evt_failed', {
      status: 'failed',
      claimedAt: now - 5 * 24 * 60 * MINUTE_MS,
      failedAt: now - MINUTE_MS,
    });

    await runSweep(t);
    expect(opsHealthLogs(errorSpy)).toEqual({
      '[ERROR][ops-health] invariant breach: stripe_webhook_failed': {
        count: 1,
        capped: false,
        runbook: 'docs/runbooks/payments.md#repair-stripe-webhook-processing',
      },
    });
  });

  it('logs for a webhook claim pending past the alert age', async () => {
    const t = convexTest();
    await insertWebhookClaim(t, 'evt_stuck', {
      status: 'pending',
      claimedAt: Date.now() - WEBHOOK_PENDING_ALERT_AGE_MS - MINUTE_MS,
    });

    expect(await runSweep(t)).toEqual([
      '[ERROR][ops-health] invariant breach: stripe_webhook_stuck_pending',
    ]);
  });

  it('logs once for several open orders past expiry with the count', async () => {
    const t = convexTest();
    const first = await seedOpenOrder(t, 'ops-buyer-1');
    const second = await seedOpenOrder(t, 'ops-buyer-2');
    const flagged = await seedOpenOrder(t, 'ops-buyer-3');
    const stale = Date.now() - OPEN_ORDER_STUCK_GRACE_MS - MINUTE_MS;
    await setOrderExpiresAt(t, first, stale);
    await setOrderExpiresAt(t, second, stale);
    await setOrderExpiresAt(t, flagged, stale);
    await t.mutation(api.testing.orders.overrideOrder, {
      orderId: flagged,
      stripeCheckoutSessionId: 'cs_ops_needs_review',
      stripeCheckoutSessionState: 'needs_review',
    });

    expect(await runSweep(t)).toEqual([
      '[ERROR][ops-health] invariant breach: order_stuck_open',
      '[ERROR][ops-health] invariant breach: checkout_needs_review',
    ]);
    expect(opsHealthLogs(errorSpy)).toEqual({
      '[ERROR][ops-health] invariant breach: checkout_needs_review': {
        count: 1,
        capped: false,
        runbook: 'docs/runbooks/payments.md#review-an-unconfirmed-checkout',
      },
      '[ERROR][ops-health] invariant breach: order_stuck_open': {
        count: 2,
        capped: false,
        runbook: 'docs/runbooks/payments.md#release-a-stuck-open-order',
      },
    });
  });

  it('logs for refunds that failed or waited too long, until they are settled', async () => {
    const t = convexTest();
    const start = Date.now();
    const openOrderId = await seedOpenOrder(t);
    const orderId = await t.run(async (ctx) => {
      const {eventId} = (await ctx.db.get('ticket_orders', openOrderId))!;
      return await insertSeedOrderRow(ctx, {
        eventId,
        amountCents: 2500,
        state: 'completed',
        stripePaymentIntentId: 'pi_ops',
      });
    });
    const insertRefundAt = (
      time: number,
      status: 'queued' | 'pending' | 'failed',
    ) => {
      vi.setSystemTime(time);
      return t.run(async (ctx) => {
        const order = (await ctx.db.get('ticket_orders', orderId))!;
        const refund = {amountCents: 500, ticketIds: [], status};
        return insertRefundRequest(ctx.db, order, {kind: 'admin', ...refund});
      });
    };
    const alertAt = async (time: number) => {
      vi.setSystemTime(time);
      errorSpy.mockClear();
      await runSweep(t);
      return opsHealthLogs(errorSpy)[
        '[ERROR][ops-health] invariant breach: refund_unresolved'
      ];
    };

    // Both waiting refunds reach their own age limit at the same moment.
    const limit = start + REFUND_PENDING_ALERT_AGE_MS;
    const waitingIds = [
      await insertRefundAt(start, 'pending'),
      await insertRefundAt(limit - REFUND_QUEUED_ALERT_AGE_MS, 'queued'),
    ];
    expect(await alertAt(limit - MINUTE_MS)).toBeUndefined();
    const failedId = await insertRefundAt(limit - MINUTE_MS, 'failed');
    expect(await alertAt(limit - MINUTE_MS)).toEqual({
      count: 1,
      capped: false,
      runbook: 'docs/runbooks/payments.md#resolve-an-unpaid-refund',
    });
    expect(await alertAt(limit + MINUTE_MS)).toMatchObject({count: 3});

    await t.mutation(internal.orders.refund_requests.closeFailed, {
      requestId: failedId,
      note: 'paid by bank transfer',
    });
    await t.mutation(internal.orders.refund_requests.syncStripeRefunds, {
      orderId,
      refunds: waitingIds.map((requestId) => ({
        stripeRefundId: `re_${requestId}`,
        status: 'succeeded' as const,
        amountCents: 500,
        createdAtSeconds: Math.floor(limit / 1000),
        requestId,
      })),
    });
    expect(await alertAt(limit + MINUTE_MS)).toBeUndefined();
  });

  it('logs for refund confirmations that exhausted their retries', async () => {
    const t = convexTest();
    const orderId = await seedOpenOrder(t);
    await insertRefundRetry(t, orderId, REFUND_CONFIRMATION_MAX_ATTEMPTS);

    expect(await runSweep(t)).toEqual([
      '[ERROR][ops-health] invariant breach: refund_confirmation_exhausted',
    ]);
  });

  it('counts transactional email failures behind a burst of bulk failures', async () => {
    const t = convexTest();
    const now = Date.now();
    await insertEmailFailures(
      t,
      EMAIL_FAILURE_THRESHOLD,
      'ticket',
      now - 10 * MINUTE_MS,
    );
    // Newer than the ticket failures and more than any capped read of the
    // whole table would return.
    await insertEmailFailures(t, 600, 'broadcast', now - MINUTE_MS);

    expect(await runSweep(t)).toEqual([
      '[ERROR][ops-health] invariant breach: email_delivery_failures',
    ]);
    expect(opsHealthLogs(errorSpy)).toMatchObject({
      '[ERROR][ops-health] invariant breach: email_delivery_failures': {
        count: EMAIL_FAILURE_THRESHOLD,
        capped: false,
      },
    });
  });
});
