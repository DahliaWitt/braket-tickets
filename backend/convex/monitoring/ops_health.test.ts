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
import {REFUND_CONFIRMATION_MAX_ATTEMPTS} from '../lib/orders/refund_confirmation';
import {OPS_INVARIANT_NAMES} from '../lib/validators/ops_health';
import {
  EMAIL_FAILURE_THRESHOLD,
  OPEN_ORDER_STUCK_GRACE_MS,
  RECENT_FAILURE_LOOKBACK_MS,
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
  await t.run(async (ctx) => {
    await ctx.db.patch('ticket_orders', orderId, {expiresAt});
  });
}

async function insertWebhookClaim(
  t: T,
  stripeEventId: string,
  claim:
    | {status: 'pending'; claimedAt: number}
    | {status: 'completed'; claimedAt: number}
    | {status: 'failed'; claimedAt: number; failedAt: number},
): Promise<void> {
  await t.run(async (ctx) => {
    await ctx.db.insert('stripe_webhook_events', {
      stripeEventId,
      stripeEventType: 'checkout.session.completed',
      attempts: 1,
      ...claim,
      ...(claim.status === 'failed'
        ? {failureReason: 'stale_timeout' as const}
        : {}),
      ...(claim.status === 'completed' ? {completedAt: claim.claimedAt} : {}),
    });
  });
}

async function insertRefundRetry(
  t: T,
  orderId: Id<'ticket_orders'>,
  attempts: number,
): Promise<void> {
  await t.run(async (ctx) => {
    await ctx.db.insert('refundConfirmationRetries', {
      orderId,
      dedupKey: `refund-confirmation-${orderId}-${attempts}`,
      sourceId: `${orderId}:re_test-tickets-1`,
      recipient: 'ops-buyer@example.com',
      subject: 'Your refund',
      html: '<p>refund</p>',
      attempts,
      lastError: 'scheduler unavailable',
      lastFailedAt: Date.now(),
    });
  });
}

async function insertEmailFailures(
  t: T,
  count: number,
  source: 'ticket' | 'broadcast',
  failedAt: number,
): Promise<void> {
  await t.run(async (ctx) => {
    for (let i = 0; i < count; i++) {
      await ctx.db.insert('emailDeliveryFailures', {
        source,
        sourceId: `${source}-${i}`,
        recipient: `r${i}@example.com`,
        error: 'bounced',
        failedAt,
      });
    }
  });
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
    expect(opsHealthLogs(errorSpy)).toEqual({});
  });

  it('logs for a webhook claim that failed since the last sweep', async () => {
    const t = convexTest();
    const now = Date.now();
    await insertWebhookClaim(t, 'evt_failed', {
      status: 'failed',
      claimedAt: now - 5 * 24 * 60 * MINUTE_MS,
      failedAt: now - MINUTE_MS,
    });

    expect(await runSweep(t)).toEqual([
      '[ERROR][ops-health] invariant breach: stripe_webhook_failed',
    ]);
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
    await t.run(async (ctx) => {
      await ctx.db.patch('ticket_orders', flagged, {
        stripeCheckoutSessionId: 'cs_ops_needs_review',
        stripeCheckoutSessionState: 'needs_review',
      });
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

  it('logs for refund confirmations that exhausted their retries', async () => {
    const t = convexTest();
    const orderId = await seedOpenOrder(t);
    await insertRefundRetry(t, orderId, REFUND_CONFIRMATION_MAX_ATTEMPTS);

    expect(await runSweep(t)).toEqual([
      '[ERROR][ops-health] invariant breach: refund_confirmation_exhausted',
    ]);
  });

  it('logs for email delivery failures at the threshold', async () => {
    const t = convexTest();
    await insertEmailFailures(t, EMAIL_FAILURE_THRESHOLD, 'ticket', Date.now());

    expect(await runSweep(t)).toEqual([
      '[ERROR][ops-health] invariant breach: email_delivery_failures',
    ]);
    expect(opsHealthLogs(errorSpy)).toMatchObject({
      '[ERROR][ops-health] invariant breach: email_delivery_failures': {
        count: EMAIL_FAILURE_THRESHOLD,
      },
    });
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

  it('logs one line per invariant when two are broken at once', async () => {
    const t = convexTest();
    const now = Date.now();
    await insertWebhookClaim(t, 'evt_failed', {
      status: 'failed',
      claimedAt: now - 5 * 24 * 60 * MINUTE_MS,
      failedAt: now - MINUTE_MS,
    });
    await insertEmailFailures(t, EMAIL_FAILURE_THRESHOLD, 'ticket', now);

    expect(await runSweep(t)).toEqual([
      '[ERROR][ops-health] invariant breach: stripe_webhook_failed',
      '[ERROR][ops-health] invariant breach: email_delivery_failures',
    ]);
  });
});
