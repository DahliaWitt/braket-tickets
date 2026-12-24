import {convexTest} from '../setup.testing';
import {describe, it, expect, beforeEach, afterEach, vi} from 'vitest';
import {getFunctionName} from 'convex/server';
import type {Value} from 'convex/values';
import type Stripe from 'stripe';
import {mock} from 'vitest-mock-extended';
import {api, internal} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import type {ActionCtx} from '../_generated/server';
import {startTicketOrderCheckoutSessionImpl} from './_impl/actions';
import {
  ORDER_HOLD_EXPIRATION_MS,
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

  it('releases an order only when the expiry webhook matches its bound checkout session', async () => {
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

    for (const [sessionId, expectedState] of [
      ['cs_unbound', 'open'],
      ['cs_bound', 'released'],
    ]) {
      webhooksConstructEventMock.mockReturnValueOnce({
        id: `evt_expired_${sessionId}`,
        type: 'checkout.session.expired',
        data: {object: {id: sessionId, metadata: {orderId}}},
      });
      await t.action(internal.stripe.actions.verifyAndProcessWebhook, {
        payload: '{}',
        signature: 'test-signature',
      });
      const order = await t.run((ctx) => ctx.db.get('ticket_orders', orderId));
      expect(order?.state).toBe(expectedState);
    }
  });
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
  return {orderId, guestSessionId};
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

  it('keeps the order open when Stripe completed the session but not the payment', async () => {
    const t = convexTest();
    const sessionToken = 'sync-guest-still-paying';
    const {orderId} = await openGuestOrderForCheckout(t, sessionToken);
    checkoutSessionsRetrieveMock.mockResolvedValueOnce({
      id: 'cs_still_paying',
      metadata: {orderId},
      status: 'complete',
      payment_status: 'unpaid',
      payment_intent: {id: 'pi_still_paying', latest_charge: null},
    });

    const status = await t.action(api.orders.core.syncCheckoutSession, {
      checkoutSessionId: 'cs_still_paying',
      sessionToken,
    });

    expect(status.state).toBe('open');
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

  it('settles a paid checkout the webhook has not reported yet instead of opening another', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Buyer', 'paid-unsettled@example.com');
    const {eventId} = await createEventForCheckout(t);
    const asUser = t.withIdentity({subject: userId});
    const purchase = {
      eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    };
    const {orderId} = await asUser.mutation(api.orders.core.open, purchase);
    await asUser.action(api.orders.core.startCheckout, {orderId});
    checkoutSessionsRetrieveMock.mockResolvedValue({
      id: 'cs_test_checkout_123',
      client_reference_id: orderId,
      status: 'complete',
      payment_status: 'paid',
      payment_intent: {id: 'pi_unsettled', latest_charge: 'ch_unsettled'},
    });
    chargesRetrieveMock.mockResolvedValue({balance_transaction: null});

    const retry = await asUser.mutation(api.orders.core.open, purchase);
    const checkout = await asUser.action(api.orders.core.startCheckout, {
      orderId: retry.orderId,
    });

    expect(checkout).toMatchObject({orderId, clientSecret: null});
    expect(checkoutSessionsCreateMock).toHaveBeenCalledTimes(1);
    const order = await t.run((ctx) => ctx.db.get('ticket_orders', orderId));
    expect(order?.state).toBe('completed');
  });

  it('keeps the payment for a replaced order instead of charging for its replacement', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Buyer', 'paid-replaced@example.com');
    const {eventId} = await createEventForCheckout(t);
    const asUser = t.withIdentity({subject: userId});
    const open = (quantity: number) =>
      asUser.mutation(api.orders.core.open, {
        eventId,
        quantity,
        tier: 'regular',
        totalAmount: 2500 * quantity,
      });
    const {orderId} = await open(2);
    await asUser.action(api.orders.core.startCheckout, {orderId});
    checkoutSessionsRetrieveMock.mockResolvedValue({
      id: 'cs_test_checkout_123',
      client_reference_id: orderId,
      status: 'complete',
      payment_status: 'paid',
      payment_intent: {id: 'pi_replaced', latest_charge: 'ch_replaced'},
    });
    chargesRetrieveMock.mockResolvedValue({balance_transaction: null});

    const replacement = await open(1);
    const checkout = await asUser.action(api.orders.core.startCheckout, {
      orderId: replacement.orderId,
    });

    expect(checkout).toMatchObject({orderId, clientSecret: null});
    expect(checkoutSessionsCreateMock).toHaveBeenCalledTimes(1);
    const after = await t.run(async (ctx) => ({
      paid: await ctx.db.get('ticket_orders', orderId),
      replacement: await ctx.db.get('ticket_orders', replacement.orderId),
      inventory: await ctx.db
        .query('event_inventory')
        .filter((q) => q.eq(q.field('eventId'), eventId))
        .unique(),
    }));
    expect(after.paid?.state).toBe('completed');
    expect(after.replacement?.state).toBe('released');
    expect(after.inventory).toMatchObject({heldCount: 0, soldCount: 2});
  });

  it('never leaves two checkouts of one buyer payable', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Buyer', 'checkout-buyer@example.com');
    const {eventId} = await createEventForCheckout(t);
    const asUser = t.withIdentity({subject: userId});
    const open = (quantity: number) =>
      asUser.mutation(api.orders.core.open, {
        eventId,
        quantity,
        tier: 'regular',
        totalAmount: 2500 * quantity,
      });
    const first = await open(1);
    await asUser.action(api.orders.core.startCheckout, {
      orderId: first.orderId,
    });

    const second = await open(2);
    checkoutSessionsRetrieveMock.mockResolvedValue({
      id: 'cs_test_checkout_123',
      status: 'open',
      payment_status: 'unpaid',
    });
    checkoutSessionsRetrieveMock.mockResolvedValueOnce({
      id: 'cs_test_checkout_123',
      status: 'complete',
      payment_status: 'unpaid',
    });
    await expect(
      asUser.action(api.orders.core.startCheckout, {
        orderId: second.orderId,
      }),
    ).rejects.toThrow('still checking your earlier payment');
    expect(checkoutSessionsCreateMock).toHaveBeenCalledTimes(1);

    // This order is released while Stripe is creating its session.
    checkoutSessionsExpireMock.mockResolvedValue({status: 'expired'});
    checkoutSessionsCreateMock.mockImplementationOnce(async () => {
      await t.mutation(internal.orders.core.expire, {
        orderId: second.orderId,
        force: true,
      });
      return {id: 'cs_late', client_secret: 'cs_late_secret', status: 'open'};
    });
    await expect(
      asUser.action(api.orders.core.startCheckout, {
        orderId: second.orderId,
      }),
    ).rejects.toThrow('This reservation is no longer open');
    expect(checkoutSessionsExpireMock).toHaveBeenLastCalledWith(
      'cs_test_checkout_123',
      {},
      undefined,
    );
  });

  describe('earlier checkouts on an organizer account', () => {
    const ACCOUNT = 'acct_earlier_checkouts';
    type FakeSession = Pick<
      Stripe.Checkout.Session,
      'id' | 'status' | 'payment_status' | 'metadata' | 'client_secret'
    >;
    let sessions: Map<string, FakeSession>;

    function stripeError(statusCode: number, message: string, code?: string) {
      return Object.assign(new Error(message), {
        type: 'StripeInvalidRequestError',
        rawType: 'invalid_request_error',
        statusCode,
        code,
      });
    }

    function findSession(id: string, options?: Stripe.RequestOptions) {
      const session = sessions.get(id);
      if (!session || options?.stripeAccount !== ACCOUNT) {
        throw stripeError(
          404,
          `No such checkout.session: ${id}`,
          'resource_missing',
        );
      }
      return session;
    }

    // Statuses and error bodies match recorded Stripe sandbox responses.
    beforeEach(() => {
      sessions = new Map();
      checkoutSessionsCreateMock.mockImplementation(
        async (params: Stripe.Checkout.SessionCreateParams) => {
          const id = `cs_${sessions.size + 1}`;
          const session = {
            id,
            status: 'open',
            payment_status: 'unpaid',
            metadata: params.metadata as Stripe.Metadata,
            branding_settings: params.branding_settings,
            payment_intent: {id: `pi_${id}`, latest_charge: `ch_${id}`},
            client_secret: `${id}_secret`,
          } as const;
          sessions.set(id, session);
          return session;
        },
      );
      checkoutSessionsRetrieveMock.mockImplementation(
        async (id: string, _params: unknown, options?: Stripe.RequestOptions) =>
          findSession(id, options),
      );
      checkoutSessionsExpireMock.mockImplementation(
        async (
          id: string,
          _params: unknown,
          options?: Stripe.RequestOptions,
        ) => {
          const session = findSession(id, options);
          if (session.status !== 'open') {
            throw stripeError(
              400,
              `Only Checkout Sessions with a status in ["open"] can be expired. This Checkout Session has a status of \`${session.status}\`.`,
            );
          }
          session.status = 'expired';
          return session;
        },
      );
      chargesRetrieveMock.mockResolvedValue({balance_transaction: null});
    });

    async function createBuyer(buyer: 'user' | 'guest') {
      const t = convexTest();
      const organizerId = await t.mutation(
        api.testing.communities.seedOrganizer,
        {
          name: 'Connected Organizer',
          isPlatformOrganizer: false,
          stripeConnectedAccountId: ACCOUNT,
          stripeOnboardingStatus: 'complete',
          stripeChargesEnabled: true,
          stripePayoutsEnabled: true,
        },
      );
      const eventId = await t.mutation(api.testing.events.seedEvent, {
        title: 'Connected Event',
        price: 2500,
        totalTickets: 10,
        date: '2030-12-15',
        visibility: 'public',
        organizerId,
      });
      const purchase = (quantity: number) => ({
        eventId,
        quantity,
        tier: 'regular',
        totalAmount: 2500 * quantity,
      });
      const getOrder = (orderId: Id<'ticket_orders'>) =>
        t.run((ctx) => ctx.db.get('ticket_orders', orderId));
      type StartArgs = {
        orderId: Id<'ticket_orders'>;
        checkoutTheme?: 'light' | 'dark';
      };

      if (buyer === 'guest') {
        const sessionToken = 'earlier-checkouts-guest';
        await t.mutation(api.testing.guest_sessions.seedGuestSession, {
          email: 'earlier-guest@example.com',
          sessionToken,
        });
        return {
          t,
          getOrder,
          open: (quantity: number) =>
            t.mutation(api.orders.core.openForGuest, {
              ...purchase(quantity),
              sessionToken,
              termsAccepted: true,
            }),
          start: (args: StartArgs) =>
            t.action(api.orders.core.startCheckout, {...args, sessionToken}),
        };
      }
      const userId = await createUser(t, 'Buyer', 'earlier-user@example.com');
      const asUser = t.withIdentity({subject: userId});
      return {
        t,
        getOrder,
        open: (quantity: number) =>
          asUser.mutation(api.orders.core.open, purchase(quantity)),
        start: (args: StartArgs) =>
          asUser.action(api.orders.core.startCheckout, args),
      };
    }

    it.each(['user', 'guest'] as const)(
      'closes all of them before a %s gets a new one',
      async (buyer) => {
        const {t, open, start} = await createBuyer(buyer);
        for (const [quantity, id] of [
          [1, 'cs_earlier_a'],
          [2, 'cs_earlier_b'],
        ] as const) {
          const {orderId} = await open(quantity);
          sessions.set(id, {
            id,
            status: 'open',
            payment_status: 'unpaid',
            metadata: {orderId},
            client_secret: `${id}_secret`,
          });
          await t.mutation(internal.orders.core.bindCheckoutSession, {
            orderId,
            stripeCheckoutSessionId: id,
          });
        }

        // A minute later, so the rate limit allows a third order.
        vi.useFakeTimers({toFake: ['Date'], now: Date.now() + 60_000});
        const {orderId} = await open(3).finally(() => vi.useRealTimers());
        const checkout = await start({orderId});

        expect(
          [...sessions.values()].map(({id, status}) => [id, status]),
        ).toEqual([
          ['cs_earlier_a', 'expired'],
          ['cs_earlier_b', 'expired'],
          [checkout.stripeCheckoutSessionId, 'open'],
        ]);
      },
    );

    describe.each([
      {checkout: 'replaced', buyer: 'user'},
      {checkout: 'replaced', buyer: 'guest'},
      {checkout: 'restarted', buyer: 'guest'},
    ] as const)(
      'a $checkout $buyer checkout that Stripe refuses to expire',
      ({checkout, buyer}) => {
        async function startAgain(
          becomes: Pick<FakeSession, 'status' | 'payment_status'>,
        ) {
          const {getOrder, open, start} = await createBuyer(buyer);
          const {orderId} = await open(1);
          const {stripeCheckoutSessionId} = await start({orderId});
          const nextOrderId =
            checkout === 'restarted' ? orderId : (await open(2)).orderId;
          // Its state is no longer the one we read.
          const expire = checkoutSessionsExpireMock.getMockImplementation();
          checkoutSessionsExpireMock.mockImplementationOnce(
            async (id: string, ...rest: unknown[]) => {
              Object.assign(sessions.get(id) ?? {}, becomes);
              return expire?.(id, ...rest) as unknown;
            },
          );
          return {
            orderId,
            nextOrderId,
            stripeCheckoutSessionId,
            getOrder,
            result: start({orderId: nextOrderId, checkoutTheme: 'dark'}),
          };
        }

        it('keeps the order if it was paid', async () => {
          const {orderId, result, getOrder} = await startAgain({
            status: 'complete',
            payment_status: 'paid',
          });

          expect(await result).toMatchObject({orderId, clientSecret: null});
          expect((await getOrder(orderId))?.state).toBe('completed');
          expect(sessions.size).toBe(1);
        });

        it('opens a new session if it had expired', async () => {
          const {nextOrderId, stripeCheckoutSessionId, result} =
            await startAgain({status: 'expired', payment_status: 'unpaid'});

          const next = await result;
          expect(next.orderId).toBe(nextOrderId);
          expect(next.clientSecret).toBeTruthy();
          expect(next.stripeCheckoutSessionId).not.toBe(
            stripeCheckoutSessionId,
          );
        });

        it('reports a pending payment if it is complete but unpaid', async () => {
          const {result} = await startAgain({
            status: 'complete',
            payment_status: 'unpaid',
          });

          await expect(result).rejects.toMatchObject({
            data: {code: 'PAYMENT_PENDING'},
          });
          expect(sessions.size).toBe(1);
        });
      },
    );

    it('opens nothing while Stripe cannot say what state one is in', async () => {
      const {open, start} = await createBuyer('user');
      await start({orderId: (await open(1)).orderId});
      const {orderId} = await open(2);
      const unreadable = stripeError(403, 'The account cannot be read');

      checkoutSessionsRetrieveMock.mockRejectedValueOnce(unreadable);
      await expect(start({orderId})).rejects.toThrow();

      checkoutSessionsExpireMock.mockRejectedValueOnce(unreadable);
      checkoutSessionsRetrieveMock
        .mockImplementationOnce(async (id: string) => sessions.get(id))
        .mockRejectedValueOnce(unreadable);
      await expect(start({orderId})).rejects.toMatchObject({
        data: {code: 'PAYMENT_PENDING'},
      });
      expect(sessions.size).toBe(1);
    });
  });

  it('preserves the replacement binding when a stale checkout restart finishes last', async () => {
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
    checkoutSessionsRetrieveMock
      .mockImplementationOnce(async () => {
        await asUser.action(api.orders.core.startCheckout, {orderId});
        return expiredSession;
      })
      .mockResolvedValueOnce(expiredSession);

    await expect(
      asUser.action(api.orders.core.startCheckout, {orderId}),
    ).rejects.toThrow('Checkout changed while opening');
    expect(checkoutSessionsCreateMock).toHaveBeenCalledTimes(1);
    const order = await t.run((ctx) => ctx.db.get('ticket_orders', orderId));
    expect(order?.stripeCheckoutSessionId).toBe('cs_test_checkout_123');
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
});
