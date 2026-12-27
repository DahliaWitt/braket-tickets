import {convexTest} from '../setup.testing';
import {describe, it, expect, beforeEach, afterEach, vi} from 'vitest';
import {getFunctionName} from 'convex/server';
import {ConvexError, type Value} from 'convex/values';
import {mock} from 'vitest-mock-extended';
import {api, internal} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import type {ActionCtx} from '../_generated/server';
import {logger} from '../lib/logger';
import {startTicketOrderCheckoutSessionImpl} from './_impl/actions';
import {
  SANDBOX_EXPIRED_CHECKOUT_SESSION_FIXTURE,
  SANDBOX_MISSING_SESSION_ERROR_FIXTURE,
  SANDBOX_OPEN_CHECKOUT_SESSION_FIXTURE,
  SANDBOX_PAID_CHECKOUT_FIELDS,
  SANDBOX_STALE_EXPIRES_AT_ERROR_FIXTURE,
} from './_impl/sandbox_checkout_fixtures';
import {
  ORDER_HOLD_EXPIRATION_MS,
  ORDER_RELEASE_GRACE_MS,
  STRIPE_CHECKOUT_EXPIRY_BUFFER_MS,
} from '../lib/constants';

const {
  MockStripeSignatureVerificationError,
  stripeCtorMock,
  checkoutSessionsCreateMock,
  checkoutSessionsExpireMock,
  checkoutSessionsRetrieveMock,
  chargesRetrieveMock,
  v2AccountsRetrieveMock,
  balanceSettingsRetrieveMock,
  webhooksConstructEventMock,
} = vi.hoisted(() => {
  class MockStripeSignatureVerificationError extends Error {}

  return {
    MockStripeSignatureVerificationError,
    stripeCtorMock: vi.fn(),
    checkoutSessionsCreateMock: vi.fn(),
    checkoutSessionsExpireMock: vi.fn(),
    checkoutSessionsRetrieveMock: vi.fn(),
    chargesRetrieveMock: vi.fn(),
    v2AccountsRetrieveMock: vi.fn(),
    balanceSettingsRetrieveMock: vi.fn(),
    webhooksConstructEventMock: vi.fn(),
  };
});

vi.mock('stripe', () => ({
  default: class StripeMock {
    static errors = {
      StripeSignatureVerificationError:
        MockStripeSignatureVerificationError as typeof MockStripeSignatureVerificationError,
    };

    checkout = {
      sessions: {
        create: checkoutSessionsCreateMock,
        expire: checkoutSessionsExpireMock,
        retrieve: checkoutSessionsRetrieveMock,
      },
    };

    charges = {
      retrieve: chargesRetrieveMock,
    };

    v2 = {
      core: {
        accounts: {
          retrieve: v2AccountsRetrieveMock,
        },
      },
    };

    balanceSettings = {
      retrieve: balanceSettingsRetrieveMock,
    };

    webhooks = {
      constructEvent: webhooksConstructEventMock,
    };

    constructor(_secretKey: string) {
      stripeCtorMock(_secretKey);
    }
  },
}));

beforeEach(() => {
  webhooksConstructEventMock.mockImplementation(() => {
    throw new MockStripeSignatureVerificationError('invalid signature');
  });
});

// =============================================================================
// processScheduledPayouts — V2 account-level batching
// =============================================================================
// Comprehensive account-level coverage lives in `stripe_connect_actions.test.ts`
// and `lib/stripe/payouts.test.ts`. These are the scenarios exercised here:
// - Platform-organizer eligible events are retired locally (no Stripe call).

describe('processScheduledPayouts', () => {
  it('retires platform-organizer past events without a Stripe call', async () => {
    const t = convexTest();
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Platform Organizer',
        isPlatformOrganizer: true,
      },
    );

    const eventIds: Id<'events'>[] = [];
    for (let day = 1; day <= 3; day += 1) {
      eventIds.push(
        await t.mutation(api.testing.events.seedEvent, {
          title: `Platform Event ${day}`,
          price: 2500,
          totalTickets: 100,
          date: new Date(Date.UTC(2020, 0, day)).toISOString(),
          status: 'published',
          visibility: 'public',
          organizerId,
        }),
      );
    }

    stripeCtorMock.mockClear();
    await t.action(internal.stripe.actions.processScheduledPayouts, {});

    expect(stripeCtorMock).not.toHaveBeenCalled();
    for (const eventId of eventIds) {
      const event = await t.run(async (ctx) => ctx.db.get(eventId));
      expect(event?.paidOutAt).toBeTypeOf('number');
    }
  });

  it('does not retire a platform-organizer multi-day event that is still running', async () => {
    const t = convexTest();
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {name: 'Platform Organizer Running', isPlatformOrganizer: true},
    );
    const DAY_MS = 24 * 60 * 60 * 1000;

    // Started 5 days ago (well past the 3-day payout delay) but ends in 5
    // days — funds must stay held until PAYOUT_DELAY after the end.
    const runningId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Platform Running Festival',
      price: 2500,
      totalTickets: 100,
      date: new Date(Date.now() - 5 * DAY_MS).toISOString(),
      endDate: new Date(Date.now() + 5 * DAY_MS).toISOString(),
      status: 'published',
      visibility: 'public',
      organizerId,
    });
    // Control: a fully-past single-day event still retires.
    const pastId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Platform Past Event',
      price: 2500,
      totalTickets: 100,
      date: new Date(Date.now() - 30 * DAY_MS).toISOString(),
      status: 'published',
      visibility: 'public',
      organizerId,
    });

    await t.action(internal.stripe.actions.processScheduledPayouts, {});

    const running = await t.run(async (ctx) => ctx.db.get(runningId));
    const past = await t.run(async (ctx) => ctx.db.get(pastId));
    expect(running?.paidOutAt).toBeUndefined();
    expect(past?.paidOutAt).toBeTypeOf('number');
  });

  it('does not retire a platform-organizer event with a corrupt endDate', async () => {
    const t = convexTest();
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {name: 'Platform Organizer Corrupt', isPlatformOrganizer: true},
    );
    const DAY_MS = 24 * 60 * 60 * 1000;

    const corruptId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Platform Corrupt End Event',
      price: 2500,
      totalTickets: 100,
      date: new Date(Date.now() - 30 * DAY_MS).toISOString(),
      status: 'published',
      visibility: 'public',
      organizerId,
    });
    // Corrupt the stored endDate after creation (write validation forbids it).
    // A start-based fallback would wrongly retire this long-past event; the
    // end-aware, fail-closed path must skip it instead.
    await t.run(async (ctx) => {
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Corrupt endDate: intentionally-invalid state unreachable via production mutations.
      await ctx.db.patch(corruptId, {endDate: '2026-02-31T20:00:00.000Z'});
    });

    await t.action(internal.stripe.actions.processScheduledPayouts, {});

    const corrupt = await t.run(async (ctx) => ctx.db.get(corruptId));
    expect(corrupt?.paidOutAt).toBeUndefined();
  });
});

// =============================================================================
// verifyAndProcessWebhook — single-secret signature verification
// =============================================================================

describe('verifyAndProcessWebhook', () => {
  const originalSecret = process.env['STRIPE_WEBHOOK_SECRET'];
  const originalStripeKey = process.env['STRIPE_SECRET_KEY'];

  beforeEach(() => {
    process.env['STRIPE_SECRET_KEY'] = 'sk_test_fake';
    process.env['STRIPE_WEBHOOK_SECRET'] = 'whsec_platform_fake';
  });

  afterEach(() => {
    if (originalSecret === undefined) {
      delete process.env['STRIPE_WEBHOOK_SECRET'];
    } else {
      process.env['STRIPE_WEBHOOK_SECRET'] = originalSecret;
    }
    if (originalStripeKey === undefined) {
      delete process.env['STRIPE_SECRET_KEY'];
    } else {
      process.env['STRIPE_SECRET_KEY'] = originalStripeKey;
    }
  });

  it('rejects payloads when the signature does not verify', async () => {
    const t = convexTest();

    await expect(
      t.action(internal.stripe.actions.verifyAndProcessWebhook, {
        payload: '{"type":"account.updated","data":{"object":{}}}',
        signature: 't=0,v1=invalidsig',
      }),
    ).rejects.toThrow('Webhook signature verification failed');
  });

  it.each(['open', 'released'] as const)(
    'closes only the matching checkout session when the order is %s',
    async (initialState) => {
      const t = convexTest();
      const userId = await createUser(
        t,
        'Checkout Buyer',
        'expiry-webhook@example.com',
      );
      const {eventId} = await createEventForCheckout(t);
      const {orderId} = await t
        .withIdentity({subject: userId})
        .mutation(api.orders.core.open, {
          eventId,
          quantity: 1,
          tier: 'regular',
          totalAmount: 2500,
        });
      await t.mutation(internal.orders.core.bindCheckoutSession, {
        orderId,
        stripeCheckoutSessionId: 'cs_bound',
      });

      if (initialState === 'released') {
        await t.mutation(internal.orders.core.expire, {orderId, force: true});
      }
      for (const [sessionId, expectedState, sessionState] of [
        ['cs_unbound', initialState, 'active'],
        ['cs_bound', 'released', 'closed'],
      ]) {
        webhooksConstructEventMock.mockReturnValueOnce({
          id: `evt_expired_${sessionId}`,
          type: 'checkout.session.expired',
          data: {
            object: {
              ...SANDBOX_EXPIRED_CHECKOUT_SESSION_FIXTURE,
              id: sessionId,
              metadata: {orderId},
            },
          },
        });
        await t.action(internal.stripe.actions.verifyAndProcessWebhook, {
          payload: '{}',
          signature: 'test-signature',
        });
        const order = await t.run((ctx) =>
          ctx.db.get('ticket_orders', orderId),
        );
        expect(order).toMatchObject({
          state: expectedState,
          stripeCheckoutSessionId: 'cs_bound',
          stripeCheckoutSessionState: sessionState,
        });
      }
    },
  );
});

// =============================================================================
// startTicketOrderCheckoutSession — safe expiresAt (BRA-315)
// =============================================================================

/**
 * Helpers shared across BRA-315 tests.
 */
async function createEventForCheckout(
  t: ReturnType<typeof convexTest>,
): Promise<{eventId: Id<'events'>}> {
  const organizerId = await t.mutation(api.testing.communities.seedOrganizer, {
    name: 'Checkout Organizer',
    isPlatformOrganizer: true,
  });

  const eventId = await t.mutation(api.testing.events.seedEvent, {
    title: 'BRA-315 Test Event',
    price: 2500,
    totalTickets: 10,
    date: '2030-12-15',
    visibility: 'public',
    organizerId,
  });

  return {eventId};
}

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

async function openGuestOrderForCheckout(
  t: ReturnType<typeof convexTest>,
  sessionToken: string,
) {
  const {eventId} = await createEventForCheckout(t);
  const guestSessionId = await t.mutation(
    api.testing.guest_sessions.seedGuestSession,
    {email: 'checkout-rotation@example.com', sessionToken},
  );
  const {orderId} = await t.mutation(api.orders.core.openForGuest, {
    eventId,
    sessionToken,
    quantity: 1,
    tier: 'regular',
    totalAmount: 2500,
    termsAccepted: true,
  });
  return {orderId, guestSessionId, eventId};
}

describe('startTicketOrderCheckoutSession — safe expiresAt (BRA-315)', () => {
  const originalIsTest = process.env['IS_TEST'];

  beforeEach(() => {
    process.env['IS_TEST'] = 'true';
  });

  afterEach(() => {
    if (originalIsTest === undefined) {
      delete process.env['IS_TEST'];
    } else {
      process.env['IS_TEST'] = originalIsTest;
    }
  });

  it('clamps expiresAt to the safe minimum when the order was opened near the 30-minute boundary', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Boundary User',
      'bra315-boundary@example.com',
    );
    const {eventId} = await createEventForCheckout(t);

    const asUser = t.withIdentity({subject: userId});
    const order = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    });

    // Simulate the order having only ~25 minutes left — below Stripe's 30-min minimum.
    const simulatedExpiresAt = Date.now() + 25 * 60 * 1000;
    await t.run(async (ctx) => {
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Intentionally invalid state: stale expiresAt to test boundary clamping
      await ctx.db.patch('ticket_orders', order.orderId, {
        expiresAt: simulatedExpiresAt,
      });
    });

    const callTime = Date.now();
    const result = await asUser.action(api.orders.core.startCheckout, {
      orderId: order.orderId,
    });

    // The fix must override the stale order.expiresAt and return at least
    // Date.now() + ORDER_HOLD_EXPIRATION_MS + STRIPE_CHECKOUT_EXPIRY_BUFFER_MS.
    const expectedMinimum =
      callTime + ORDER_HOLD_EXPIRATION_MS + STRIPE_CHECKOUT_EXPIRY_BUFFER_MS;

    // Allow 5 s of test execution overhead.
    expect(result.expiresAt).toBeGreaterThanOrEqual(expectedMinimum - 5_000);
    // The returned value must be strictly greater than the stale order.expiresAt
    // (25 min), confirming the clamping logic fired.
    expect(result.expiresAt).toBeGreaterThan(simulatedExpiresAt);
  });
});

describe('syncTicketOrderCheckoutSession — webhook-first completion', () => {
  const originalIsTest = process.env['IS_TEST'];
  const originalStripeKey = process.env['STRIPE_SECRET_KEY'];

  afterEach(() => {
    if (originalIsTest === undefined) {
      delete process.env['IS_TEST'];
    } else {
      process.env['IS_TEST'] = originalIsTest;
    }
    if (originalStripeKey === undefined) {
      delete process.env['STRIPE_SECRET_KEY'];
    } else {
      process.env['STRIPE_SECRET_KEY'] = originalStripeKey;
    }
  });

  it('returns completed status without re-settling when the webhook already completed a Connect order', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Webhook First Connect Buyer',
      'webhook-first-connect@example.com',
    );
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Webhook First Connect Organizer',
        isPlatformOrganizer: false,
        stripeConnectedAccountId: 'acct_webhook_first',
      },
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Webhook First Connect Event',
      price: 2500,
      totalTickets: 10,
      date: '2030-12-15',
      visibility: 'public',
      organizerId,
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
      stripeCheckoutSessionId: 'cs_webhook_first_connect',
    });
    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: order.orderId,
      stripePaymentIntentId: 'pi_webhook_first_connect',
      stripeChargeId: 'ch_webhook_first_connect',
      note: 'webhook_first_connect',
    });

    process.env['IS_TEST'] = 'false';
    checkoutSessionsRetrieveMock.mockRejectedValue(
      new Error('should not retrieve an already completed order'),
    );

    const status = await asUser.action(api.orders.core.syncCheckoutSession, {
      checkoutSessionId: 'cs_webhook_first_connect',
    });

    expect(status.state).toBe('completed');
    expect(status.orderId).toBe(order.orderId);
    expect(checkoutSessionsRetrieveMock).not.toHaveBeenCalled();
  });

  it('rejects completed checkout sync for a different caller before the fast path returns', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Completed Checkout Owner',
      'completed-owner@example.com',
    );
    const otherUserId = await createUser(
      t,
      'Completed Checkout Stranger',
      'completed-stranger@example.com',
    );
    const {eventId} = await createEventForCheckout(t);
    const asUser = t.withIdentity({subject: userId});
    const asOtherUser = t.withIdentity({subject: otherUserId});

    const order = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    });
    await t.mutation(internal.orders.core.bindCheckoutSession, {
      orderId: order.orderId,
      stripeCheckoutSessionId: 'cs_completed_owner_only',
    });
    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: order.orderId,
      stripePaymentIntentId: 'pi_completed_owner_only',
      stripeChargeId: 'ch_completed_owner_only',
      note: 'webhook_first_owner_assertion',
    });

    process.env['IS_TEST'] = 'false';
    checkoutSessionsRetrieveMock.mockRejectedValue(
      new Error('should not retrieve an already completed order'),
    );

    await expect(
      asOtherUser.action(api.orders.core.syncCheckoutSession, {
        checkoutSessionId: 'cs_completed_owner_only',
      }),
    ).rejects.toThrow('Unauthorized');
    expect(checkoutSessionsRetrieveMock).not.toHaveBeenCalled();
  });

  it('returns completed status when buyer sync settles the order but Stripe has not exposed the charge balance transaction yet', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Pending Balance Transaction Buyer',
      'pending-bt@example.com',
    );
    const {eventId} = await createEventForCheckout(t);
    const asUser = t.withIdentity({subject: userId});

    const order = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    });
    await t.mutation(internal.orders.core.bindCheckoutSession, {
      orderId: order.orderId,
      stripeCheckoutSessionId: 'cs_pending_bt',
    });

    process.env['IS_TEST'] = 'false';
    process.env['STRIPE_SECRET_KEY'] = 'sk_test_fake';
    checkoutSessionsRetrieveMock.mockResolvedValue({
      id: 'cs_pending_bt',
      client_reference_id: order.orderId,
      metadata: {orderId: order.orderId},
      payment_status: 'paid',
      status: 'complete',
      payment_intent: {
        id: 'pi_pending_bt',
        latest_charge: 'ch_pending_bt',
      },
    });
    chargesRetrieveMock.mockResolvedValue({
      id: 'ch_pending_bt',
      balance_transaction: null,
    });

    const status = await asUser.action(api.orders.core.syncCheckoutSession, {
      checkoutSessionId: 'cs_pending_bt',
    });

    expect(status.state).toBe('completed');
    expect(status.orderId).toBe(order.orderId);
    expect(chargesRetrieveMock).toHaveBeenCalledWith(
      'ch_pending_bt',
      {expand: ['balance_transaction']},
      undefined,
    );

    await t.run(async (ctx) => {
      const tickets = await ctx.db
        .query('tickets')
        .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
        .collect();
      expect(tickets).toHaveLength(1);

      const financialEvent = await ctx.db
        .query('order_financial_events')
        .withIndex('by_order_and_kind', (q) =>
          q.eq('orderId', order.orderId).eq('kind', 'payment_captured'),
        )
        .unique();
      expect(financialEvent?.amountCents).toBe(2500);
      expect(financialEvent?.connectedAccountNetCents).toBeUndefined();
    });
  });

  it('still returns completed and logs an error when post-completion BalanceTransaction enrichment throws unexpectedly', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Enrichment Error Buyer',
      'enrichment-error@example.com',
    );
    const {eventId} = await createEventForCheckout(t);
    const asUser = t.withIdentity({subject: userId});

    const order = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    });
    await t.mutation(internal.orders.core.bindCheckoutSession, {
      orderId: order.orderId,
      stripeCheckoutSessionId: 'cs_enrichment_error',
    });

    process.env['IS_TEST'] = 'false';
    process.env['STRIPE_SECRET_KEY'] = 'sk_test_fake';
    checkoutSessionsRetrieveMock.mockResolvedValueOnce({
      id: 'cs_enrichment_error',
      client_reference_id: order.orderId,
      metadata: {orderId: order.orderId},
      payment_status: 'paid',
      status: 'complete',
      payment_intent: {
        id: 'pi_enrichment_error',
        latest_charge: 'ch_enrichment_error',
      },
    });
    chargesRetrieveMock.mockClear();
    chargesRetrieveMock.mockRejectedValueOnce(
      new Error('Stripe 503 upstream failure'),
    );

    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});
    try {
      const status = await asUser.action(api.orders.core.syncCheckoutSession, {
        checkoutSessionId: 'cs_enrichment_error',
      });

      expect(status.state).toBe('completed');
      expect(status.orderId).toBe(order.orderId);
      expect(chargesRetrieveMock).toHaveBeenCalledTimes(1);
      expect(errorSpy).toHaveBeenCalled();

      await t.run(async (ctx) => {
        const refreshed = await ctx.db.get('ticket_orders', order.orderId);
        expect(refreshed?.state).toBe('completed');
        const tickets = await ctx.db
          .query('tickets')
          .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
          .collect();
        expect(tickets).toHaveLength(1);
      });
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe('Stripe checkout creation and recovery', () => {
  const originalIsTest = process.env['IS_TEST'];
  const originalStripeKey = process.env['STRIPE_SECRET_KEY'];

  beforeEach(() => {
    process.env['IS_TEST'] = 'false';
    process.env['STRIPE_SECRET_KEY'] = 'sk_test_fake';
    v2AccountsRetrieveMock.mockResolvedValue({
      configuration: {
        merchant: {capabilities: {card_payments: {status: 'active'}}},
      },
      requirements: {entries: []},
    });
    balanceSettingsRetrieveMock.mockResolvedValue({
      payments: {payouts: {status: 'enabled', schedule: {interval: 'manual'}}},
    });
    checkoutSessionsCreateMock.mockResolvedValue({
      id: 'cs_test_checkout_123',
      client_secret: 'cs_secret_checkout_123',
      status: 'open',
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    });
    webhooksConstructEventMock.mockImplementation(() => {
      throw new MockStripeSignatureVerificationError('invalid signature');
    });
  });

  afterEach(() => {
    if (originalStripeKey === undefined) {
      delete process.env['STRIPE_SECRET_KEY'];
    } else {
      process.env['STRIPE_SECRET_KEY'] = originalStripeKey;
    }

    if (originalIsTest === undefined) {
      delete process.env['IS_TEST'];
    } else {
      process.env['IS_TEST'] = originalIsTest;
    }
  });

  it('retries a timed-out create with the same Stripe request and reuses the session across theme changes', async () => {
    const t = convexTest();
    const sessionToken = 'checkout-timeout';
    const {orderId} = await openGuestOrderForCheckout(t, sessionToken);
    const session = {
      ...SANDBOX_OPEN_CHECKOUT_SESSION_FIXTURE,
      metadata: {...SANDBOX_OPEN_CHECKOUT_SESSION_FIXTURE.metadata, orderId},
    };
    checkoutSessionsCreateMock.mockRejectedValue(
      new Error('Request timed out'),
    );
    const start = (checkoutTheme: 'light' | 'dark') =>
      t.action(api.orders.core.startCheckout, {
        orderId,
        sessionToken,
        checkoutTheme,
      });

    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      await expect(start('light')).rejects.toThrow();
      const firstRequest = structuredClone(
        checkoutSessionsCreateMock.mock.calls[0],
      );
      expect(firstRequest?.[1]?.idempotencyKey).toMatch(/\S/);

      checkoutSessionsCreateMock.mockResolvedValue(session);
      clock.mockReturnValue(now + 60_000);
      const retry = await start('dark');
      for (const request of checkoutSessionsCreateMock.mock.calls.slice(1)) {
        expect(request).toStrictEqual(firstRequest);
      }
      expect(retry).toMatchObject({
        stripeCheckoutSessionId: session.id,
        clientSecret: session.client_secret,
      });

      checkoutSessionsCreateMock.mockClear();
      checkoutSessionsRetrieveMock.mockResolvedValueOnce(session);
      expect(await start('dark')).toEqual(retry);
      expect(checkoutSessionsCreateMock).not.toHaveBeenCalled();
      expect(checkoutSessionsExpireMock).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  it('keeps an idempotent checkout session usable after a guest token rotates during creation', async () => {
    const t = convexTest();
    const oldToken = 'checkout-guest-before-rotation';
    const newToken = 'checkout-guest-after-rotation';
    const {orderId, guestSessionId} = await openGuestOrderForCheckout(
      t,
      oldToken,
    );

    const stripeSession = {
      id: 'cs_shared_guest_checkout',
      client_secret: 'cs_shared_guest_checkout_secret',
      status: 'open',
    };
    checkoutSessionsCreateMock
      .mockResolvedValue(stripeSession)
      .mockImplementationOnce(async () => {
        await t.mutation(internal.guest_sessions.core.rotateSessionToken, {
          sessionId: guestSessionId,
          sessionToken: newToken,
        });
        return stripeSession;
      });

    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    try {
      await expect(
        t.action(api.orders.core.startCheckout, {
          orderId,
          sessionToken: oldToken,
        }),
      ).rejects.toThrow('Guest session is invalid or expired');

      const result = await t.action(api.orders.core.startCheckout, {
        orderId,
        sessionToken: newToken,
      });

      expect(checkoutSessionsCreateMock).toHaveBeenCalledTimes(2);
      const firstKey =
        checkoutSessionsCreateMock.mock.calls[0]?.[1]?.idempotencyKey;
      expect(firstKey).toBeTypeOf('string');
      expect(
        checkoutSessionsCreateMock.mock.calls[1]?.[1]?.idempotencyKey,
      ).toBe(firstKey);
      expect(checkoutSessionsExpireMock).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        stripeCheckoutSessionId: stripeSession.id,
        clientSecret: stripeSession.client_secret,
      });
    } finally {
      clock.mockRestore();
    }
  });

  it('rejects checkout sync binding when the guest token rotates during Stripe retrieval', async () => {
    const t = convexTest();
    const oldToken = 'sync-guest-before-rotation';
    const newToken = 'sync-guest-after-rotation';
    const {orderId, guestSessionId} = await openGuestOrderForCheckout(
      t,
      oldToken,
    );
    const checkoutSessionId = 'cs_guest_sync_recovery';
    const session = {
      id: checkoutSessionId,
      metadata: {orderId},
      status: 'open',
      payment_status: 'unpaid',
    };
    checkoutSessionsRetrieveMock
      .mockImplementationOnce(async () => {
        await t.mutation(internal.guest_sessions.core.rotateSessionToken, {
          sessionId: guestSessionId,
          sessionToken: newToken,
        });
        return session;
      })
      .mockResolvedValueOnce(session);

    await expect(
      t.action(api.orders.core.syncCheckoutSession, {
        checkoutSessionId,
        sessionToken: oldToken,
      }),
    ).rejects.toThrow('Guest session is invalid or expired');
    const unbound = await t.run((ctx) => ctx.db.get('ticket_orders', orderId));
    expect(unbound?.stripeCheckoutSessionId).toBeUndefined();

    await t.action(api.orders.core.syncCheckoutSession, {
      checkoutSessionId,
      sessionToken: newToken,
    });
    const bound = await t.run((ctx) => ctx.db.get('ticket_orders', orderId));
    expect(bound?.stripeCheckoutSessionId).toBe(checkoutSessionId);
  });

  it('rejects reuse of a mock checkout secret when the guest token rotates during order lookup', async () => {
    process.env['IS_TEST'] = 'true';
    const t = convexTest();
    const oldToken = 'mock-guest-before-rotation';
    const newToken = 'mock-guest-after-rotation';
    const {orderId, guestSessionId} = await openGuestOrderForCheckout(
      t,
      oldToken,
    );
    const checkoutSessionId = 'cs_mock_checkout_reuse';
    await t.mutation(internal.orders.core.bindCheckoutSession, {
      orderId,
      stripeCheckoutSessionId: checkoutSessionId,
    });
    const runQuery = vi
      .fn()
      .mockImplementation(
        async (
          ref: Parameters<ActionCtx['runQuery']>[0],
          args: Record<string, Value>,
        ) => {
          const result: unknown = await t.query(ref, args);
          if (
            getFunctionName(ref) ===
            getFunctionName(internal.orders.core.getInternal)
          ) {
            await t.mutation(internal.guest_sessions.core.rotateSessionToken, {
              sessionId: guestSessionId,
              sessionToken: newToken,
            });
          }
          return result;
        },
      );
    const runMutation = vi
      .fn()
      .mockImplementation(
        (
          ref: Parameters<ActionCtx['runMutation']>[0],
          args: Record<string, Value>,
        ) => t.mutation(ref, args),
      );
    const ctx = mock<ActionCtx>({runQuery, runMutation});

    await expect(
      startTicketOrderCheckoutSessionImpl(ctx, {
        orderId,
        sessionToken: oldToken,
      }),
    ).rejects.toThrow('Guest session is invalid or expired');
    await expect(
      t.action(api.orders.core.startCheckout, {
        orderId,
        sessionToken: newToken,
      }),
    ).resolves.toMatchObject({
      clientSecret: `${checkoutSessionId}_secret_mock`,
    });
  });

  it('marks an expired bound session closed and releases the order instead of creating a second session', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Checkout Buyer',
      'restart-race@example.com',
    );
    const {eventId} = await createEventForCheckout(t);
    const asUser = t.withIdentity({subject: userId});
    const {orderId} = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    });
    const expiredSession = {id: 'cs_expired_before_restart', status: 'expired'};
    await t.mutation(internal.orders.core.bindCheckoutSession, {
      orderId,
      stripeCheckoutSessionId: expiredSession.id,
    });
    checkoutSessionsRetrieveMock.mockResolvedValueOnce(expiredSession);

    await expect(
      asUser.action(api.orders.core.startCheckout, {orderId}),
    ).rejects.toThrow('This reservation has expired');
    expect(checkoutSessionsCreateMock).not.toHaveBeenCalled();
    const order = await t.run((ctx) => ctx.db.get('ticket_orders', orderId));
    expect(order?.state).toBe('released');
    expect(order?.releaseReason).toBe('expired');
    expect(order?.stripeCheckoutSessionId).toBe(expiredSession.id);
    expect(order?.stripeCheckoutSessionState).toBe('closed');
  });

  describe('beginCheckout with a changed quantity', () => {
    beforeEach(() => {
      checkoutSessionsCreateMock.mockClear();
      checkoutSessionsRetrieveMock.mockReset();
      checkoutSessionsExpireMock.mockReset();
    });

    async function boundCheckout() {
      const t = convexTest();
      const userId = await createUser(t, 'Buyer', 'change@example.com');
      const buyer = t.withIdentity({subject: userId});
      const {eventId} = await createEventForCheckout(t);
      const {orderId} = await buyer.mutation(api.orders.core.open, {
        eventId,
        tier: 'regular',
        quantity: 1,
        totalAmount: 2500,
      });
      const session = {
        ...SANDBOX_OPEN_CHECKOUT_SESSION_FIXTURE,
        client_reference_id: orderId,
        metadata: {orderId, eventId, kind: 'primary'},
      };
      await t.mutation(internal.orders.core.bindCheckoutSession, {
        orderId,
        stripeCheckoutSessionId: session.id,
      });
      const buyTwo = () =>
        buyer.action(api.orders.core.beginCheckout, {
          purchase: {
            kind: 'primary',
            eventId,
            tier: 'regular',
            quantity: 2,
            totalAmount: 5000,
          },
          checkoutTheme: 'light',
        });
      return {t, eventId, orderId, session, buyTwo};
    }

    function checkoutState(
      t: ReturnType<typeof convexTest>,
      eventId: Id<'events'>,
    ) {
      return t.run(async (ctx) => {
        const event = await ctx.db.get('events', eventId);
        const inventory = await ctx.db.get(
          'event_inventory',
          event!.inventoryId!,
        );
        const orders = await ctx.db
          .query('ticket_orders')
          .withIndex('by_event_and_state', (q) => q.eq('eventId', eventId))
          .collect();
        return {inventory, orders};
      });
    }

    it('settles a paid session without opening a second order', async () => {
      const {t, eventId, orderId, session, buyTwo} = await boundCheckout();
      checkoutSessionsRetrieveMock.mockResolvedValueOnce({
        ...session,
        ...SANDBOX_PAID_CHECKOUT_FIELDS,
      });
      chargesRetrieveMock.mockResolvedValueOnce({
        id: 'ch_paid',
        balance_transaction: null,
      });

      expect(await buyTwo()).toMatchObject({kind: 'already_paid'});
      expect(await checkoutState(t, eventId)).toMatchObject({
        inventory: {heldCount: 0, soldCount: 1},
        orders: [
          {_id: orderId, state: 'completed', stripePaymentIntentId: 'pi_paid'},
        ],
      });
      expect(checkoutSessionsCreateMock).not.toHaveBeenCalled();
    });

    it('keeps the guest hold when Stripe cannot find the bound session', async () => {
      const t = convexTest();
      const sessionToken = 'guest-change';
      const {eventId, orderId} = await openGuestOrderForCheckout(
        t,
        sessionToken,
      );
      await t.mutation(internal.orders.core.bindCheckoutSession, {
        orderId,
        stripeCheckoutSessionId: SANDBOX_OPEN_CHECKOUT_SESSION_FIXTURE.id,
      });
      checkoutSessionsRetrieveMock.mockRejectedValueOnce(
        SANDBOX_MISSING_SESSION_ERROR_FIXTURE,
      );

      const result = await t.action(api.orders.core.beginCheckout, {
        purchase: {
          kind: 'guest',
          eventId,
          sessionToken,
          termsAccepted: true,
          tier: 'regular',
          quantity: 2,
          totalAmount: 5000,
        },
        checkoutTheme: 'light',
      });
      expect(result).toMatchObject({kind: 'unconfirmed'});
      expect(await checkoutState(t, eventId)).toMatchObject({
        inventory: {heldCount: 1, soldCount: 0},
        orders: [{_id: orderId, state: 'open', quantity: 1}],
      });
      expect(checkoutSessionsCreateMock).not.toHaveBeenCalled();
    });

    it('replaces an unpaid checkout after Stripe confirms expiry', async () => {
      const {t, eventId, orderId, session, buyTwo} = await boundCheckout();
      checkoutSessionsRetrieveMock.mockResolvedValueOnce(session);
      let heldAtExpiry: number | undefined;
      checkoutSessionsExpireMock.mockImplementationOnce(async () => {
        heldAtExpiry = (await checkoutState(t, eventId)).inventory?.heldCount;
        return {
          ...SANDBOX_EXPIRED_CHECKOUT_SESSION_FIXTURE,
          id: session.id,
          metadata: session.metadata,
          client_reference_id: orderId,
        };
      });

      expect(await buyTwo()).toMatchObject({
        kind: 'checkout',
        session: {stripeCheckoutSessionId: 'cs_test_checkout_123'},
      });
      expect(heldAtExpiry).toBe(1);
      const {orders, inventory} = await checkoutState(t, eventId);
      expect(inventory).toMatchObject({heldCount: 2, soldCount: 0});
      expect(orders).toHaveLength(2);
      expect(orders.find((order) => order._id === orderId)?.state).toBe(
        'released',
      );
      expect(orders.find((order) => order._id !== orderId)).toMatchObject({
        state: 'open',
        quantity: 2,
        amountCents: 5000,
        stripeCheckoutSessionId: 'cs_test_checkout_123',
      });
    });
  });

  describe('reconcileCheckoutSession', () => {
    async function overdueCheckout() {
      vi.useFakeTimers();
      const t = convexTest();
      const {orderId, eventId} = await openGuestOrderForCheckout(t, 'overdue');
      await t.mutation(internal.orders.core.bindCheckoutSession, {
        orderId,
        stripeCheckoutSessionId: SANDBOX_OPEN_CHECKOUT_SESSION_FIXTURE.id,
      });
      vi.setSystemTime(
        Date.now() + ORDER_HOLD_EXPIRATION_MS + ORDER_RELEASE_GRACE_MS + 1,
      );
      return {t, orderId, eventId};
    }

    afterEach(() => {
      checkoutSessionsRetrieveMock.mockReset();
      checkoutSessionsExpireMock.mockReset();
      chargesRetrieveMock.mockReset();
      vi.useRealTimers();
    });

    it('keeps the hold until a payment that raced expiry settles', async () => {
      const {t, orderId, eventId} = await overdueCheckout();
      const inventory = () =>
        t.run(async (ctx) => {
          const event = await ctx.db.get('events', eventId);
          return ctx.db.get('event_inventory', event!.inventoryId!);
        });
      const session = {
        ...SANDBOX_OPEN_CHECKOUT_SESSION_FIXTURE,
        client_reference_id: orderId,
        metadata: {orderId, eventId, kind: 'primary'},
      };
      let paid = false;
      let heldAtConfirmation: number | undefined;
      checkoutSessionsRetrieveMock.mockImplementation(async () => {
        if (!paid) return session;
        heldAtConfirmation = (await inventory())?.heldCount;
        return {
          ...session,
          status: 'complete',
          payment_status: 'paid',
          client_secret: null,
          payment_intent: {id: 'pi_race', latest_charge: 'ch_race'},
        };
      });
      checkoutSessionsExpireMock.mockImplementationOnce(async () => {
        paid = true;
        throw new Error('Request timed out');
      });
      chargesRetrieveMock.mockResolvedValueOnce({
        id: 'ch_race',
        balance_transaction: null,
      });

      // Neither scheduled expiry nor a buyer retry may release an overdue
      // bound hold before Stripe confirms its outcome.
      await t.mutation(internal.orders.core.expire, {orderId});
      expect(await inventory()).toMatchObject({heldCount: 1, soldCount: 0});
      await expect(
        t.mutation(api.orders.core.openForGuest, {
          eventId,
          sessionToken: 'overdue',
          quantity: 1,
          tier: 'regular',
          totalAmount: 2500,
          termsAccepted: true,
        }),
      ).rejects.toMatchObject({
        data: expect.objectContaining({
          code: 'CHECKOUT_RECONCILIATION_REQUIRED',
        }),
      });
      expect(await inventory()).toMatchObject({heldCount: 1, soldCount: 0});

      await t.action(internal.stripe.actions.reconcileCheckoutSession, {
        orderId,
      });

      expect(heldAtConfirmation).toBe(1);
      const order = await t.run((ctx) => ctx.db.get('ticket_orders', orderId));
      expect(order).toMatchObject({
        state: 'completed',
        stripePaymentIntentId: 'pi_race',
      });
      expect(await inventory()).toMatchObject({heldCount: 0, soldCount: 1});
    });

    it('flags a missing session during expiry even if Stripe still reads it as open', async () => {
      const {t, orderId} = await overdueCheckout();
      checkoutSessionsRetrieveMock
        .mockResolvedValueOnce(SANDBOX_OPEN_CHECKOUT_SESSION_FIXTURE)
        .mockResolvedValueOnce(SANDBOX_OPEN_CHECKOUT_SESSION_FIXTURE);
      checkoutSessionsExpireMock.mockRejectedValueOnce(
        SANDBOX_MISSING_SESSION_ERROR_FIXTURE,
      );

      await t.action(internal.stripe.actions.reconcileCheckoutSession, {
        orderId,
      });

      const order = await t.run((ctx) => ctx.db.get('ticket_orders', orderId));
      expect(order?.stripeCheckoutSessionState).toBe('needs_review');
    });
  });

  it('expires the losing session and converges on the winner when a concurrent caller binds first', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Bind Race Buyer',
      'bind-race@example.com',
    );
    const {eventId} = await createEventForCheckout(t);
    const asUser = t.withIdentity({subject: userId});
    const {orderId} = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    });
    const winner = {
      ...SANDBOX_OPEN_CHECKOUT_SESSION_FIXTURE,
      id: 'cs_bind_winner',
      client_secret: 'cs_bind_winner_secret',
    };
    const loser = {
      ...SANDBOX_OPEN_CHECKOUT_SESSION_FIXTURE,
      id: 'cs_bind_loser',
      client_secret: 'cs_bind_loser_secret',
    };

    checkoutSessionsCreateMock.mockImplementationOnce(async () => {
      // Simulate a concurrent caller winning bindCheckoutSession while this
      // request was creating its session on Stripe.
      await t.mutation(internal.orders.core.bindCheckoutSession, {
        orderId,
        stripeCheckoutSessionId: winner.id,
      });
      return loser;
    });
    checkoutSessionsExpireMock.mockResolvedValueOnce({
      ...SANDBOX_EXPIRED_CHECKOUT_SESSION_FIXTURE,
      id: loser.id,
    });
    checkoutSessionsRetrieveMock.mockResolvedValueOnce(winner);

    const result = await asUser.action(api.orders.core.startCheckout, {
      orderId,
    });

    expect(result).toMatchObject({
      orderId,
      stripeCheckoutSessionId: winner.id,
      clientSecret: winner.client_secret,
    });
    expect(checkoutSessionsExpireMock).toHaveBeenCalledWith(
      loser.id,
      {},
      undefined,
    );
    const order = await t.run((ctx) => ctx.db.get('ticket_orders', orderId));
    expect(order?.stripeCheckoutSessionId).toBe(winner.id);
    expect(order?.stripeCheckoutSessionState).toBe('active');
  });

  it('refreshes a stale frozen expires_at after Stripe rejects it with 400 while preserving the frozen theme', async () => {
    const t = convexTest();
    const sessionToken = 'stale-expiry-recovery';
    const {orderId} = await openGuestOrderForCheckout(t, sessionToken);
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);

    try {
      // Initial create fails before reaching Stripe; frozen expiresAtMs is now + 31.5m.
      checkoutSessionsCreateMock.mockRejectedValue(
        new Error('Connection reset'),
      );
      await expect(
        t.action(api.orders.core.startCheckout, {
          orderId,
          sessionToken,
          checkoutTheme: 'light',
        }),
      ).rejects.toThrow('Connection reset');
      const originalRequest = structuredClone(
        checkoutSessionsCreateMock.mock.calls[0],
      );
      checkoutSessionsCreateMock.mockClear();

      // Advance past the 90s buffer so the frozen expires_at is < 30m ahead.
      // First call still sends the original frozen request + idempotency key;
      // Stripe returns 400 expires_at invalid, triggering one refresh.
      clock.mockReturnValue(now + STRIPE_CHECKOUT_EXPIRY_BUFFER_MS + 60_000);
      const staleError = Object.assign(
        new Error(SANDBOX_STALE_EXPIRES_AT_ERROR_FIXTURE.message),
        SANDBOX_STALE_EXPIRES_AT_ERROR_FIXTURE,
      );
      const created = {
        ...SANDBOX_OPEN_CHECKOUT_SESSION_FIXTURE,
        id: 'cs_refreshed_expiry',
        client_secret: 'cs_refreshed_expiry_secret',
      };
      checkoutSessionsCreateMock
        .mockRejectedValueOnce(staleError)
        .mockResolvedValueOnce(created);

      const result = await t.action(api.orders.core.startCheckout, {
        orderId,
        sessionToken,
        checkoutTheme: 'dark',
      });

      expect(checkoutSessionsCreateMock).toHaveBeenCalledTimes(2);
      // First attempt preserves the exact original frozen request + idempotency key.
      expect(checkoutSessionsCreateMock.mock.calls[0]).toStrictEqual(
        originalRequest,
      );
      // Second attempt bumps expires_at and keeps the frozen 'light' theme.
      const [secondParams, secondOpts] =
        checkoutSessionsCreateMock.mock.calls[1]!;
      expect(secondParams.expires_at).toBeGreaterThan(
        originalRequest![0].expires_at,
      );
      expect(secondParams.metadata.checkoutBrandingVersion).toBe(
        originalRequest![0].metadata.checkoutBrandingVersion,
      );
      expect(secondOpts.idempotencyKey).not.toBe(
        originalRequest![1].idempotencyKey,
      );
      expect(result).toMatchObject({
        orderId,
        stripeCheckoutSessionId: created.id,
        clientSecret: created.client_secret,
      });

      const order = await t.run((ctx) => ctx.db.get('ticket_orders', orderId));
      expect(order?.stripeCheckoutSessionId).toBe(created.id);
      expect(order?.stripeCheckoutSessionState).toBe('active');
      expect(order?.stripeCheckoutSessionRequest?.checkoutTheme).toBe('light');
      expect(order?.expiresAt).toBe(
        order?.stripeCheckoutSessionRequest?.expiresAtMs,
      );
    } finally {
      clock.mockRestore();
    }
  });

  it('itemizes checkout line item quantity while preserving the canonical order total', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Ticket Buyer',
      'checkout-lineitem@example.com',
    );
    const {eventId} = await createEventForCheckout(t);
    const asUser = t.withIdentity({subject: userId});

    const order = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 2,
      tier: 'regular',
      totalAmount: 5000,
    });

    await asUser.action(api.orders.core.startCheckout, {
      orderId: order.orderId,
    });

    expect(checkoutSessionsCreateMock).toHaveBeenCalledTimes(1);
    const [params] = checkoutSessionsCreateMock.mock.calls[0] ?? [];
    expect(params?.line_items?.[0]?.quantity).toBe(2);
    expect(params?.line_items?.[0]?.price_data?.unit_amount).toBe(2500);
    expect(params?.line_items?.[0]?.price_data?.product_data?.description).toBe(
      'Regular ticket',
    );
  });

  it('rejects stale direct-charge orders after an organizer becomes platform-backed', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Stale Account Buyer',
      'stale-account-buyer@example.com',
    );
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Organizer Route Changed',
        isPlatformOrganizer: false,
        stripeConnectedAccountId: 'acct_ROUTE_CHANGED',
      },
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Route Changed Event',
      price: 2500,
      totalTickets: 10,
      date: '2030-12-15',
      visibility: 'public',
      organizerId,
    });
    const asUser = t.withIdentity({subject: userId});

    const order = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    });

    await t.run(async (ctx) => {
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Simulates a root-admin payment-route toggle between order open and checkout session creation.
      await ctx.db.patch('organizers', organizerId, {
        isPlatformOrganizer: true,
      });
    });

    await expect(
      asUser.action(api.orders.core.startCheckout, {
        orderId: order.orderId,
      }),
    ).rejects.toThrow('Please restart checkout');
    expect(checkoutSessionsCreateMock).not.toHaveBeenCalled();
  });

  it('refreshes direct-charge readiness and releases stale holds before creating Checkout', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Disabled Charges Buyer',
      'disabled-charges-buyer@example.com',
    );
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Disabled Charges Organizer',
        isPlatformOrganizer: false,
        stripeConnectedAccountId: 'acct_DISABLED_CHARGES',
        stripeOnboardingStatus: 'complete',
        stripeChargesEnabled: true,
        stripePayoutsEnabled: true,
      },
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Disabled Charges Event',
      price: 2500,
      totalTickets: 10,
      date: '2030-12-15',
      visibility: 'public',
      organizerId,
    });
    const asUser = t.withIdentity({subject: userId});

    const order = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    });

    v2AccountsRetrieveMock.mockResolvedValueOnce({
      configuration: {
        merchant: {capabilities: {card_payments: {status: 'inactive'}}},
      },
      requirements: {entries: []},
    });
    balanceSettingsRetrieveMock.mockResolvedValueOnce({
      payments: {
        payouts: {status: 'disabled', schedule: {interval: 'manual'}},
      },
    });

    await expect(
      asUser.action(api.orders.core.startCheckout, {
        orderId: order.orderId,
      }),
    ).rejects.toThrow('not enabled for charges');

    expect(checkoutSessionsCreateMock).not.toHaveBeenCalled();

    await t.run(async (ctx) => {
      const releasedOrder = await ctx.db.get(order.orderId);
      expect(releasedOrder?.state).toBe('released');
      expect(releasedOrder?.releaseReason).toBe('payment_failed');

      const organizer = await ctx.db.get(organizerId);
      expect(organizer?.stripeChargesEnabled).toBe(false);
      expect(organizer?.stripeOnboardingStatus).toBe('in_progress');
    });
  });

  it('throws ORDER_PAYMENT_CONFIRMING without mutating the order when its bound Stripe session is already complete', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Already Complete Buyer',
      'already-complete-buyer@example.com',
    );
    const {eventId} = await createEventForCheckout(t);
    const asUser = t.withIdentity({subject: userId});

    const {orderId} = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    });
    await t.mutation(internal.orders.core.bindCheckoutSession, {
      orderId,
      stripeCheckoutSessionId: 'cs_already_complete',
    });

    checkoutSessionsCreateMock.mockClear();
    checkoutSessionsExpireMock.mockClear();
    checkoutSessionsRetrieveMock.mockResolvedValueOnce({
      id: 'cs_already_complete',
      status: 'complete',
      payment_status: 'paid',
      client_secret: null,
      payment_intent: 'pi_already_complete',
    });

    let thrown: unknown;
    try {
      await asUser.action(api.orders.core.startCheckout, {orderId});
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(ConvexError);
    if (!(thrown instanceof ConvexError)) {
      throw new Error('Expected ConvexError');
    }
    expect(thrown.data).toMatchObject({
      code: 'ORDER_PAYMENT_CONFIRMING',
      orderId,
      stripeCheckoutSessionId: 'cs_already_complete',
    });
    expect(checkoutSessionsCreateMock).not.toHaveBeenCalled();
    expect(checkoutSessionsExpireMock).not.toHaveBeenCalled();

    await t.run(async (ctx) => {
      const order = await ctx.db.get('ticket_orders', orderId);
      expect(order?.state).toBe('open');
      expect(order?.stripeCheckoutSessionId).toBe('cs_already_complete');

      const event = await ctx.db.get('events', eventId);
      const inventory = await ctx.db.get(
        'event_inventory',
        event!.inventoryId!,
      );
      expect(inventory?.heldCount).toBe(1);
      expect(inventory?.soldCount).toBe(0);

      const tickets = await ctx.db
        .query('tickets')
        .withIndex('by_order', (q) => q.eq('orderId', orderId))
        .collect();
      expect(tickets).toHaveLength(0);

      const financialEvents = await ctx.db
        .query('order_financial_events')
        .withIndex('by_order', (q) => q.eq('orderId', orderId))
        .collect();
      expect(financialEvents).toHaveLength(0);
    });
  });

  it('fails closed without disabling the organizer when checkout status refresh fails', async () => {
    const t = convexTest();
    const firstBuyerId = await createUser(
      t,
      'Transient Failure Buyer 1',
      'transient-buyer-1@example.com',
    );
    const secondBuyerId = await createUser(
      t,
      'Transient Failure Buyer 2',
      'transient-buyer-2@example.com',
    );
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Transient Failure Organizer',
        isPlatformOrganizer: false,
        stripeConnectedAccountId: 'acct_TRANSIENT_FAILURE',
        stripeOnboardingStatus: 'complete',
        stripeChargesEnabled: true,
        stripePayoutsEnabled: true,
      },
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Transient Failure Event',
      price: 2500,
      totalTickets: 10,
      date: '2030-12-15',
      visibility: 'public',
      organizerId,
    });
    const asFirstBuyer = t.withIdentity({subject: firstBuyerId});
    const asSecondBuyer = t.withIdentity({subject: secondBuyerId});

    const firstOrder = await asFirstBuyer.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    });

    checkoutSessionsCreateMock.mockClear();
    const stripeOutage = Object.assign(
      new Error('Stripe service unavailable'),
      {
        statusCode: 503,
      },
    );
    v2AccountsRetrieveMock
      .mockRejectedValueOnce(stripeOutage)
      .mockRejectedValueOnce(stripeOutage)
      .mockRejectedValueOnce(stripeOutage);

    await expect(
      asFirstBuyer.action(api.orders.core.startCheckout, {
        orderId: firstOrder.orderId,
      }),
    ).rejects.toThrow('Stripe service unavailable');

    expect(checkoutSessionsCreateMock).not.toHaveBeenCalled();

    await t.run(async (ctx) => {
      const organizer = await ctx.db.get(organizerId);
      expect(organizer?.stripeChargesEnabled).toBe(true);
      expect(organizer?.stripeOnboardingStatus).toBe('complete');
      expect(organizer?.stripePayoutsEnabled).toBe(true);
      expect(organizer?.stripeCurrentlyDue).not.toEqual([
        'Unable to verify Stripe account status',
      ]);

      const order = await ctx.db.get(firstOrder.orderId);
      expect(order?.state).toBe('open');
    });

    // Once Stripe recovers, subsequent buyers can still open orders and check out.
    const secondOrder = await asSecondBuyer.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    });
    const session = await asSecondBuyer.action(api.orders.core.startCheckout, {
      orderId: secondOrder.orderId,
    });
    expect(session.clientSecret).toBe('cs_secret_checkout_123');
    expect(checkoutSessionsCreateMock).toHaveBeenCalledTimes(1);
  });

  it('retries transient 429 rate-limit errors during checkout status refresh', async () => {
    const t = convexTest();
    const userId = await createUser(
      t,
      'Rate Limit Retry Buyer',
      'rate-limit-retry-buyer@example.com',
    );
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Rate Limit Retry Organizer',
        isPlatformOrganizer: false,
        stripeConnectedAccountId: 'acct_RATE_LIMIT_RETRY',
        stripeOnboardingStatus: 'complete',
        stripeChargesEnabled: true,
        stripePayoutsEnabled: true,
      },
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Rate Limit Retry Event',
      price: 2500,
      totalTickets: 10,
      date: '2030-12-15',
      visibility: 'public',
      organizerId,
    });
    const asUser = t.withIdentity({subject: userId});

    const order = await asUser.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    });

    v2AccountsRetrieveMock.mockClear();
    checkoutSessionsCreateMock.mockClear();
    v2AccountsRetrieveMock.mockRejectedValueOnce(
      Object.assign(new Error('Rate limit exceeded'), {statusCode: 429}),
    );

    const session = await asUser.action(api.orders.core.startCheckout, {
      orderId: order.orderId,
    });

    expect(session.clientSecret).toBe('cs_secret_checkout_123');
    expect(v2AccountsRetrieveMock).toHaveBeenCalledTimes(2);
    expect(checkoutSessionsCreateMock).toHaveBeenCalledTimes(1);
  });
});
