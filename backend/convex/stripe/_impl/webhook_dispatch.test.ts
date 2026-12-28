import {afterEach, describe, expect, it, vi} from 'vitest';
import {mock, mockDeep} from 'vitest-mock-extended';
import Stripe from 'stripe';
import {dispatchStripeEvent} from './webhook_dispatch';
import {STRIPE_WEBHOOK_IN_FLIGHT_CODE} from '../../lib/stripe_webhook_errors';
import {logger} from '../../lib/logger';
import {api, internal} from '../../_generated/api';
import type {Id} from '../../_generated/dataModel';
import {convexTest} from '../../setup.testing';

type DispatchCtx = Parameters<typeof dispatchStripeEvent>[0];

/** Stripe instance with no methods wired — sufficient for handlers that never call Stripe directly. */
const NOOP_STRIPE = mockDeep<Stripe>();

function paymentIntentSucceededEvent(id: string): Stripe.Event {
  const paymentIntent: Stripe.PaymentIntent = mock<Stripe.PaymentIntent>({
    id: 'pi_test',
    metadata: {orderId: 'order_test'},
  });

  return {
    id,
    object: 'event',
    api_version: Stripe.API_VERSION,
    created: 1_700_000_000,
    livemode: false,
    pending_webhooks: 1,
    request: null,
    type: 'payment_intent.succeeded',
    data: {
      object: paymentIntent,
    },
  };
}

function paymentIntentFailedEvent(
  id: string,
  lastPaymentError?: {type: string; code?: string},
): Stripe.Event {
  const paymentIntent = {
    id: 'pi_failed',
    metadata: {orderId: 'order_failed'},
    ...(lastPaymentError
      ? {
          last_payment_error:
            lastPaymentError as Stripe.PaymentIntent.LastPaymentError,
        }
      : {}),
  } as unknown as Stripe.PaymentIntent;

  return {
    id,
    object: 'event',
    api_version: Stripe.API_VERSION,
    created: 1_700_000_000,
    livemode: false,
    pending_webhooks: 1,
    request: null,
    type: 'payment_intent.payment_failed',
    data: {
      object: paymentIntent,
    },
  };
}

function checkoutSessionCompletedEvent(id: string): Stripe.Event {
  return {
    id,
    object: 'event',
    api_version: Stripe.API_VERSION,
    created: 1_700_000_000,
    livemode: false,
    pending_webhooks: 1,
    request: null,
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_test',
        payment_status: 'paid',
        metadata: {orderId: 'order_checkout'},
        payment_intent: 'pi_checkout',
      },
    },
  } as unknown as Stripe.Event;
}

function checkoutSessionExpiredEvent(id: string): Stripe.Event {
  return {
    id,
    object: 'event',
    api_version: Stripe.API_VERSION,
    created: 1_700_000_000,
    livemode: false,
    pending_webhooks: 1,
    request: null,
    type: 'checkout.session.expired',
    data: {
      object: {
        id: 'cs_expired',
        metadata: {orderId: 'order_checkout'},
      },
    },
  } as unknown as Stripe.Event;
}

/**
 * Claim mutation returns `{disposition: 'proceed', mode: 'new', claimId: ...}`
 * when the event is fresh. Other mutations (order lookups, ledger
 * writes, finalize) return whatever the handler needs.
 */
/**
 * Identify a mutation call by inspecting its args. We can't rely on
 * function-reference identity because the test imports `internal.*`
 * through a different module graph than the dispatcher, and convex-test
 * isn't running here. Args are shape-stable so the shape check is
 * unambiguous.
 */
type MutationMatcher = (args: Record<string, unknown>) => boolean;
const isClaimMutation: MutationMatcher = (args) =>
  typeof args['stripeEventId'] === 'string' &&
  typeof args['stripeEventType'] === 'string';
const isFinalizeMutation: MutationMatcher = (args) =>
  typeof args['claimId'] === 'string' && 'outcome' in args;
const isRecordFinancialEvent: MutationMatcher = (args) =>
  args['kind'] !== undefined && 'orderId' in args;
// Match on distinctive args shapes, not key counts — additive args (an
// audit field, new optional flag) should NOT silently break the
// matcher and force a cryptic "expected 1, got 0" failure.
const isConfirmPayout: MutationMatcher = (args) =>
  'stripePayoutId' in args && !('failureReason' in args);
const isFailPayout: MutationMatcher = (args) =>
  'stripePayoutId' in args && 'failureReason' in args;

function makeClaimingCtx(
  claimResponse: Record<string, unknown> = {
    disposition: 'proceed',
    mode: 'new',
    claimId: 'claim_1',
  },
): {
  ctx: DispatchCtx;
  runMutation: ReturnType<typeof vi.fn>;
  runQuery: ReturnType<typeof vi.fn>;
  runAction: ReturnType<typeof vi.fn>;
} {
  const runMutation = vi.fn();
  const runQuery = vi.fn();
  const runAction = vi.fn();
  runMutation.mockImplementation(
    (_ref: unknown, args: Record<string, unknown>) => {
      if (isClaimMutation(args)) {
        return Promise.resolve(claimResponse);
      }
      return Promise.resolve(null);
    },
  );
  return {
    ctx: {
      runMutation,
      runQuery,
      runAction,
      scheduler: {runAfter: vi.fn().mockResolvedValue(undefined)},
    } as unknown as DispatchCtx,
    runMutation,
    runQuery,
    runAction,
  };
}

/** Ctx mock where the claim mutation returns a skip disposition. */
function makeSkipCtx(skipResponse: Record<string, unknown>): {
  ctx: DispatchCtx;
  runAction: ReturnType<typeof vi.fn>;
} {
  const runAction = vi.fn();
  return {
    ctx: {
      runMutation: vi.fn().mockResolvedValue(skipResponse),
      runQuery: vi.fn(),
      runAction,
      scheduler: {runAfter: vi.fn().mockResolvedValue(undefined)},
    } as unknown as DispatchCtx,
    runAction,
  };
}

function mutationCalls(
  runMutation: ReturnType<typeof vi.fn>,
  match: MutationMatcher,
): Array<Record<string, unknown>> {
  return runMutation.mock.calls
    .map((call) => call[1] as Record<string, unknown>)
    .filter((args) => args && match(args));
}

describe('dispatchStripeEvent claim skip behavior', () => {
  it('throws a retryable ConvexError when the claim is still in flight', async () => {
    const {ctx, runAction} = makeSkipCtx({
      disposition: 'skip',
      reason: 'in_flight',
      existingClaimId: 'claim_in_flight',
    });

    await expect(
      dispatchStripeEvent(
        ctx,
        paymentIntentSucceededEvent('evt_in_flight'),
        NOOP_STRIPE,
      ),
    ).rejects.toMatchObject({
      data: {code: STRIPE_WEBHOOK_IN_FLIGHT_CODE},
    });

    expect(runAction).not.toHaveBeenCalled();
  });

  it('acknowledges already completed webhook events without rerunning handlers', async () => {
    const {ctx, runAction} = makeSkipCtx({
      disposition: 'skip',
      reason: 'already_completed',
      existingClaimId: 'claim_completed',
    });

    await expect(
      dispatchStripeEvent(
        ctx,
        paymentIntentSucceededEvent('evt_completed'),
        NOOP_STRIPE,
      ),
    ).resolves.toBeUndefined();

    expect(runAction).not.toHaveBeenCalled();
  });
});

describe('dispatchStripeEvent — payment_intent.succeeded log-only behavior', () => {
  afterEach(() => vi.restoreAllMocks());

  it('does not settle the order on payment_intent.succeeded', async () => {
    const {ctx, runAction, runQuery} = makeClaimingCtx();
    runQuery.mockResolvedValueOnce('order_pi_log');

    await dispatchStripeEvent(
      ctx,
      paymentIntentSucceededEvent('evt_pi_log'),
      NOOP_STRIPE,
      'acct_connect',
    );

    // Post-V2 design: checkout.session.completed is canonical. Even with a
    // resolved orderId, no settle action should be dispatched from
    // payment_intent.succeeded.
    expect(runQuery).toHaveBeenCalledTimes(1);
    expect(runAction).not.toHaveBeenCalled();
  });
});

describe('dispatchStripeEvent — connected-account order ownership checks', () => {
  afterEach(() => vi.restoreAllMocks());

  it('does not settle checkout.session.completed when connected account does not match order', async () => {
    const {ctx, runAction, runQuery, runMutation} = makeClaimingCtx();
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    runQuery.mockResolvedValueOnce('order_checkout').mockResolvedValueOnce({
      _id: 'order_checkout',
      connectedAccountId: 'acct_expected',
      state: 'open',
    });
    const stripe = mockDeep<Stripe>();
    stripe.paymentIntents.retrieve.mockResolvedValue({
      latest_charge: 'ch_checkout',
    } as unknown as Awaited<ReturnType<Stripe['paymentIntents']['retrieve']>>);

    await dispatchStripeEvent(
      ctx,
      checkoutSessionCompletedEvent('evt_checkout_account_mismatch'),
      stripe,
      'acct_attacker',
    );

    expect(runAction).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(
      'stripe',
      'checkout.session.completed validation failed: account_mismatch',
      {orderId: 'order_checkout', connectedAccountId: 'acct_attacker'},
    );
    expect(mutationCalls(runMutation, isFinalizeMutation).at(-1)).toMatchObject(
      {outcome: 'failed', failureReason: 'order_not_found'},
    );
  });

  it('logs missing orders distinctly from connected account mismatches', async () => {
    const {ctx, runAction, runQuery, runMutation} = makeClaimingCtx();
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    runQuery
      .mockResolvedValueOnce('order_checkout')
      .mockResolvedValueOnce(null);

    await dispatchStripeEvent(
      ctx,
      checkoutSessionCompletedEvent('evt_checkout_missing_order'),
      NOOP_STRIPE,
      'acct_connect',
    );

    expect(runAction).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(
      'stripe',
      'checkout.session.completed validation failed: order_not_found',
      {orderId: 'order_checkout', connectedAccountId: 'acct_connect'},
    );
    expect(mutationCalls(runMutation, isFinalizeMutation).at(-1)).toMatchObject(
      {outcome: 'failed', failureReason: 'order_not_found'},
    );
  });

  it('does not expire checkout.session.expired when connected account does not match order', async () => {
    const {ctx, runMutation, runQuery} = makeClaimingCtx();
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    runQuery.mockResolvedValueOnce('order_checkout').mockResolvedValueOnce({
      _id: 'order_checkout',
      connectedAccountId: 'acct_expected',
      state: 'open',
    });

    await dispatchStripeEvent(
      ctx,
      checkoutSessionExpiredEvent('evt_checkout_expired_account_mismatch'),
      NOOP_STRIPE,
      'acct_attacker',
    );

    const expireCalls = runMutation.mock.calls.filter(([, args]) => {
      const mutationArgs = args as Record<string, unknown> | undefined;
      return (
        mutationArgs?.['orderId'] === 'order_checkout' &&
        'force' in mutationArgs
      );
    });
    expect(expireCalls).toHaveLength(0);
    expect(warnSpy).toHaveBeenCalledWith(
      'stripe',
      'checkout.session.expired validation failed: account_mismatch',
      {orderId: 'order_checkout', connectedAccountId: 'acct_attacker'},
    );
    expect(mutationCalls(runMutation, isFinalizeMutation).at(-1)).toMatchObject(
      {outcome: 'failed', failureReason: 'order_not_found'},
    );
  });

  it('does not release orders for payment_intent.payment_failed on account mismatch', async () => {
    const {ctx, runMutation, runQuery} = makeClaimingCtx();
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    runQuery.mockResolvedValueOnce('order_failed').mockResolvedValueOnce({
      _id: 'order_failed',
      connectedAccountId: 'acct_expected',
      state: 'open',
    });

    await dispatchStripeEvent(
      ctx,
      paymentIntentFailedEvent('evt_pi_failed_mismatch', {
        type: 'invalid_request_error',
        code: 'account_invalid',
      }),
      NOOP_STRIPE,
      'acct_attacker',
    );

    const releaseCalls = runMutation.mock.calls.filter(([, args]) => {
      const mutationArgs = args as Record<string, unknown> | undefined;
      return mutationArgs?.['failureStage'] === 'payment_intent';
    });
    expect(releaseCalls).toHaveLength(0);
    expect(warnSpy).toHaveBeenCalledWith(
      'stripe',
      'payment_intent.payment_failed validation failed: account_mismatch',
      {
        orderId: 'order_failed',
        paymentIntentId: 'pi_failed',
        connectedAccountId: 'acct_attacker',
      },
    );
    expect(mutationCalls(runMutation, isFinalizeMutation).at(-1)).toMatchObject(
      {outcome: 'failed', failureReason: 'order_not_found'},
    );
  });
});

describe('dispatchStripeEvent — payment_intent.payment_failed recovery behavior', () => {
  afterEach(() => vi.restoreAllMocks());

  it('does not release the order on a failed Checkout card attempt', async () => {
    const {ctx, runMutation, runQuery} = makeClaimingCtx();
    runQuery.mockResolvedValueOnce('order_failed').mockResolvedValueOnce({
      _id: 'order_failed',
      connectedAccountId: 'acct_connect',
      state: 'open',
    });

    await dispatchStripeEvent(
      ctx,
      paymentIntentFailedEvent('evt_pi_failed_log', {
        type: 'card_error',
        code: 'card_declined',
      }),
      NOOP_STRIPE,
      'acct_connect',
    );

    const releaseCalls = runMutation.mock.calls.filter(([, args]) => {
      const mutationArgs = args as Record<string, unknown> | undefined;
      return (
        mutationArgs?.['orderId'] === 'order_failed' &&
        mutationArgs?.['failureStage'] === 'payment_intent'
      );
    });
    expect(releaseCalls).toHaveLength(0);
  });

  it('releases the order on a non-card Checkout failure', async () => {
    const {ctx, runMutation, runQuery} = makeClaimingCtx();
    runQuery.mockResolvedValueOnce('order_failed').mockResolvedValueOnce({
      _id: 'order_failed',
      connectedAccountId: 'acct_connect',
      state: 'open',
    });

    await dispatchStripeEvent(
      ctx,
      paymentIntentFailedEvent('evt_pi_failed_config', {
        type: 'invalid_request_error',
        code: 'account_invalid',
      }),
      NOOP_STRIPE,
      'acct_connect',
    );

    const releaseCalls = runMutation.mock.calls.filter(([, args]) => {
      const mutationArgs = args as Record<string, unknown> | undefined;
      return (
        mutationArgs?.['orderId'] === 'order_failed' &&
        mutationArgs?.['errorCode'] === 'account_invalid' &&
        mutationArgs?.['failureStage'] === 'payment_intent'
      );
    });
    expect(releaseCalls).toHaveLength(1);
  });
});

describe('dispatchStripeEvent — dispute funds routing', () => {
  function disputeFundsEvent(
    id: string,
    type: 'charge.dispute.funds_withdrawn' | 'charge.dispute.funds_reinstated',
    amount: number,
  ): Stripe.Event {
    return {
      id,
      type,
      data: {
        object: {
          id: 'dp_1',
          amount,
          payment_intent: 'pi_dispute',
          status: type === 'charge.dispute.funds_withdrawn' ? 'lost' : 'won',
        },
      },
    } as unknown as Stripe.Event;
  }

  it('records a negative amountCents and connectedAccountNetCents on funds_withdrawn', async () => {
    const {ctx, runMutation, runQuery} = makeClaimingCtx();
    runQuery.mockResolvedValue({
      _id: 'order_dispute',
      eventId: 'event_dispute',
      stripeChargeId: 'ch_dispute',
    });

    await dispatchStripeEvent(
      ctx,
      disputeFundsEvent('evt_disp_w', 'charge.dispute.funds_withdrawn', 4000),
      NOOP_STRIPE,
      'acct_connect',
    );

    const ledgerCalls = mutationCalls(runMutation, isRecordFinancialEvent);
    expect(ledgerCalls).toHaveLength(1);
    expect(ledgerCalls[0]).toMatchObject({
      kind: 'dispute_funds_withdrawn',
      amountCents: -4000,
      connectedAccountNetCents: -4000,
      connectedAccountId: 'acct_connect',
    });
  });

  it('records a positive amountCents and connectedAccountNetCents on funds_reinstated', async () => {
    const {ctx, runMutation, runQuery} = makeClaimingCtx();
    runQuery.mockResolvedValue({
      _id: 'order_dispute',
      eventId: 'event_dispute',
      stripeChargeId: 'ch_dispute',
    });

    await dispatchStripeEvent(
      ctx,
      disputeFundsEvent('evt_disp_r', 'charge.dispute.funds_reinstated', 4000),
      NOOP_STRIPE,
      'acct_connect',
    );

    const ledgerCalls = mutationCalls(runMutation, isRecordFinancialEvent);
    expect(ledgerCalls).toHaveLength(1);
    expect(ledgerCalls[0]).toMatchObject({
      kind: 'dispute_funds_reinstated',
      amountCents: 4000,
      connectedAccountNetCents: 4000,
      connectedAccountId: 'acct_connect',
    });
  });
});

describe('dispatchStripeEvent — refunded charge settlement', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const ACCOUNT_ID = 'acct_refunds';
  const CHARGE_ID = 'ch_refunds';
  const PAYMENT_INTENT_ID = 'pi_refunds';

  // Trimmed from Stripe sandbox payloads (API 2026-03-25.dahlia). The charge
  // in the event has no `refunds` field.
  function chargeRefundedEvent(
    id: string,
    amountRefunded: number,
  ): Stripe.Event {
    return {
      id,
      object: 'event',
      type: 'charge.refunded',
      account: ACCOUNT_ID,
      data: {
        object: {
          id: CHARGE_ID,
          object: 'charge',
          amount: 7500,
          amount_refunded: amountRefunded,
          currency: 'usd',
          payment_intent: PAYMENT_INTENT_ID,
          refunded: amountRefunded === 7500,
        },
      },
    } as unknown as Stripe.Event;
  }

  function stripeRefund(
    id: string,
    amount: number,
    overrides: Record<string, unknown> = {},
  ) {
    return {
      id,
      object: 'refund',
      amount,
      charge: CHARGE_ID,
      status: 'succeeded',
      metadata: {},
      balance_transaction: {amount: -amount, net: -amount, fee_details: []},
      ...overrides,
    };
  }

  function stripeWithRefunds() {
    const stripe = mockDeep<Stripe>();
    return {
      stripe,
      /** Refunds on the charge, newest first like Stripe's list endpoint. */
      setRefunds: (...refunds: Array<ReturnType<typeof stripeRefund>>) =>
        stripe.refunds.list.mockResolvedValue({
          object: 'list',
          has_more: false,
          data: refunds,
        } as never),
    };
  }

  /** A paid order for three $25.00 tickets on a connected account. */
  async function seedPaidOrder(
    eventOverrides: {
      totalTickets?: number;
      resaleEnabled?: boolean;
      resaleFeePct?: number;
    } = {},
  ) {
    const t = convexTest();
    const buyerId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Refund Buyer',
      email: 'refund-buyer@example.com',
    });
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Refund Organizer',
        stripeConnectedAccountId: ACCOUNT_ID,
        stripeOnboardingStatus: 'complete',
        stripeChargesEnabled: true,
        stripePayoutsEnabled: true,
      },
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Refund Event',
      price: 2500,
      totalTickets: 10,
      maxTicketsPerUser: 4,
      date: '2030-12-15',
      visibility: 'public',
      ticketSalesStatus: 'active',
      organizerId,
      ...eventOverrides,
    });
    const {orderId} = await t
      .withIdentity({subject: buyerId})
      .mutation(api.orders.core.open, {
        eventId,
        quantity: 3,
        tier: 'regular',
        totalAmount: 7500,
      });
    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId,
      stripePaymentIntentId: PAYMENT_INTENT_ID,
      stripeChargeId: CHARGE_ID,
      note: 'initial_payment',
    });

    const readTickets = () =>
      t.run(async (ctx) =>
        ctx.db
          .query('tickets')
          .withIndex('by_order', (q) => q.eq('orderId', orderId))
          .take(10),
      );
    const readRefundEvents = () =>
      t.run(async (ctx) =>
        ctx.db
          .query('order_financial_events')
          .withIndex('by_order_and_kind', (q) =>
            q.eq('orderId', orderId).eq('kind', 'payment_refunded'),
          )
          .take(20),
      );
    return {
      t,
      buyerId,
      eventId,
      orderId,
      ctx: {
        runMutation: t.mutation,
        runQuery: t.query,
        runAction: t.action,
        scheduler: {runAfter: vi.fn().mockResolvedValue(undefined)},
      } as unknown as DispatchCtx,
      ticketIds: (await readTickets()).map((ticket) => ticket._id),
      ticketStatuses: async () =>
        (await readTickets()).map((ticket) => ticket.status),
      checkIn: async (ticketId: Id<'tickets'>) => {
        const scannerId = await t.mutation(
          api.testing.users.createUserDirectly,
          {
            name: 'Door Admin',
            email: 'door-admin@example.com',
            isRootAdmin: true,
          },
        );
        const result = await t
          .withIdentity({subject: scannerId})
          .mutation(api.events.check_in.checkIn, {ticketId});
        expect(result.success).toBe(true);
      },
      /** `[refund id, amount, connected account net]` per ledger row. */
      refundRows: async () =>
        (await readRefundEvents())
          .map((row) => [
            row.stripeRefundId,
            row.amountCents,
            row.connectedAccountNetCents,
          ])
          .sort(),
      readRefundEvents,
    };
  }

  it('records every refund on the charge once and cancels only fully covered tickets', async () => {
    const {ctx, ticketStatuses, refundRows, readRefundEvents} =
      await seedPaidOrder();
    const {stripe, setRefunds} = stripeWithRefunds();
    const goodwill = stripeRefund('re_1_goodwill', 1000);

    setRefunds(goodwill);
    await dispatchStripeEvent(
      ctx,
      chargeRefundedEvent('evt_goodwill', 1000),
      stripe,
      ACCOUNT_ID,
    );

    expect(stripe.refunds.list).toHaveBeenCalledWith(
      expect.objectContaining({payment_intent: PAYMENT_INTENT_ID}),
      {stripeAccount: ACCOUNT_ID},
    );
    expect(await refundRows()).toEqual([['re_1_goodwill', 1000, -1000]]);
    expect(await ticketStatuses()).toEqual(['valid', 'valid', 'valid']);

    // $10 + $15 covers one $25 ticket. The failed and canceled refunds returned
    // no money, and the pending one has not yet.
    const slowRefund = {
      balance_transaction: {
        amount: -2500,
        net: -2380,
        fee_details: [
          {type: 'stripe_fee', amount: -20},
          {type: 'application_fee', amount: -100},
        ],
      },
    };
    const olderRefunds = [
      stripeRefund('re_3_failed', 2500, {status: 'failed'}),
      stripeRefund('re_3_canceled', 2500, {status: 'canceled'}),
      stripeRefund('re_2_partial', 1500),
      goodwill,
    ];
    setRefunds(
      stripeRefund('re_4_slow', 2500, {...slowRefund, status: 'pending'}),
      ...olderRefunds,
    );
    await dispatchStripeEvent(
      ctx,
      chargeRefundedEvent('evt_pending', 5000),
      stripe,
      ACCOUNT_ID,
    );
    expect(await refundRows()).toEqual([
      ['re_1_goodwill', 1000, -1000],
      ['re_2_partial', 1500, -1500],
    ]);
    expect((await ticketStatuses()).sort()).toEqual([
      'refunded',
      'valid',
      'valid',
    ]);

    // Once it is paid, the total covers a second ticket. The last two deliveries
    // are a redelivery and a second event.
    setRefunds(stripeRefund('re_4_slow', 2500, slowRefund), ...olderRefunds);
    for (const eventId of ['evt_later', 'evt_later', 'evt_overlapping']) {
      await dispatchStripeEvent(
        ctx,
        chargeRefundedEvent(eventId, 5000),
        stripe,
        ACCOUNT_ID,
      );

      expect(await refundRows()).toEqual([
        ['re_1_goodwill', 1000, -1000],
        ['re_2_partial', 1500, -1500],
        ['re_4_slow', 2500, -2380],
      ]);
      expect((await ticketStatuses()).sort()).toEqual([
        'refunded',
        'refunded',
        'valid',
      ]);
    }
    expect(await readRefundEvents()).toContainEqual(
      expect.objectContaining({
        stripeRefundId: 're_4_slow',
        processorFeeCents: -20,
        platformFeeCents: -100,
      }),
    );

    // That refund fails after it was paid, and is issued again. The buyer gets
    // two tickets' money back, not three, and the third ticket stays valid.
    setRefunds(
      stripeRefund('re_5_again', 2500),
      stripeRefund('re_4_slow', 2500, {status: 'failed'}),
      stripeRefund('re_2_partial', 1500),
      goodwill,
    );
    await dispatchStripeEvent(
      ctx,
      chargeRefundedEvent('evt_again', 5000),
      stripe,
      ACCOUNT_ID,
    );
    expect(await refundRows()).toContainEqual(['re_5_again', 2500, -2500]);
    expect((await ticketStatuses()).sort()).toEqual([
      'refunded',
      'refunded',
      'valid',
    ]);
  });

  it('cancels the tickets named by an app refund the app has not recorded yet', async () => {
    const {t, ctx, orderId, ticketIds, ticketStatuses, refundRows} =
      await seedPaidOrder();
    const {stripe, setRefunds} = stripeWithRefunds();
    const [, secondTicketId, thirdTicketId] = ticketIds;
    setRefunds(
      stripeRefund('re_app', 5000, {
        metadata: {braketTicketIds: `${secondTicketId},${thirdTicketId}`},
      }),
    );
    const expectedStatuses = ['valid', 'refunded', 'refunded'];

    await dispatchStripeEvent(
      ctx,
      chargeRefundedEvent('evt_before_app', 5000),
      stripe,
      ACCOUNT_ID,
    );
    expect(await ticketStatuses()).toEqual(expectedStatuses);
    expect(await refundRows()).toEqual([['re_app', 5000, -5000]]);

    await t.mutation(internal.orders.core.applyExternalRefund, {
      orderId,
      refundedAmountCents: 5000,
      stripeRefundId: 're_app',
      ledgerRefundAmountCents: 5000,
      ticketIdsToRefund: [secondTicketId!, thirdTicketId!],
    });
    expect(await ticketStatuses()).toEqual(expectedStatuses);
    expect(await refundRows()).toEqual([['re_app', 5000, -5000]]);
  });

  it('emails the buyer once per refund, with the ticket that refund cancelled', async () => {
    vi.stubEnv('IS_TEST', 'true');
    const {t, ctx, orderId, ticketIds, ticketStatuses} = await seedPaidOrder();
    const {stripe, setRefunds} = stripeWithRefunds();
    // The app recorded its own refund, but missed the older dashboard one.
    await t.mutation(internal.orders.core.applyExternalRefund, {
      orderId,
      refundedAmountCents: 2500,
      stripeRefundId: 're_2_app',
      ledgerRefundAmountCents: 2500,
      ticketIdsToRefund: [ticketIds[1]!],
    });
    // $35 then $15 cancels one ticket each only if the older one counts first.
    setRefunds(
      stripeRefund('re_3_dashboard', 1500),
      stripeRefund('re_2_app', 2500, {
        metadata: {braketTicketIds: ticketIds[1]!},
      }),
      stripeRefund('re_1_dashboard', 3500),
    );

    await dispatchStripeEvent(
      ctx,
      chargeRefundedEvent('evt_catch_up', 7500),
      stripe,
      ACCOUNT_ID,
    );

    expect(await ticketStatuses()).toEqual([
      'refunded',
      'refunded',
      'refunded',
    ]);
    const emails = await t.query(api.testing.email.getSentEmails, {
      to: 'refund-buyer@example.com',
    });
    const matching = (text: string) =>
      emails.filter(({html}) => html.includes(text));
    expect(matching('Refund confirmed')).toHaveLength(3);
    expect(matching('No tickets were cancelled')).toEqual([]);
    expect(matching('any additional money')).toEqual([]);
  });

  it('records the other refunds when one has no balance transaction, then settles it on retry', async () => {
    const {t, ctx, orderId, ticketIds, ticketStatuses, refundRows} =
      await seedPaidOrder();
    const {stripe, setRefunds} = stripeWithRefunds();
    // An app refund of the first ticket, which the oldest refund takes first.
    const metadata = {braketTicketIds: ticketIds[0]!};
    const newest = stripeRefund('re_3_newest', 1000);
    const oldest = stripeRefund('re_1_oldest', 2500);
    const event = chargeRefundedEvent('evt_missing_balance', 6000);

    setRefunds(
      newest,
      stripeRefund('re_2_unsettled', 2500, {
        metadata,
        balance_transaction: null,
      }),
      oldest,
    );
    await expect(
      dispatchStripeEvent(ctx, event, stripe, ACCOUNT_ID),
    ).rejects.toThrow('Refund balance transaction is not available yet');
    expect(await refundRows()).toEqual([
      ['re_1_oldest', 2500, -2500],
      ['re_3_newest', 1000, -1000],
    ]);
    // The skipped refund must not count yet, or its $25 cancels a second ticket.
    expect(await ticketStatuses()).toEqual(['refunded', 'valid', 'valid']);

    // The app records its own refund, so the ledger already holds the full
    // total when Stripe redelivers. The event id is the same, so the failed
    // delivery must have released its claim.
    await t.mutation(internal.orders.core.applyExternalRefund, {
      orderId,
      refundedAmountCents: 6000,
      stripeRefundId: 're_2_unsettled',
      ledgerRefundAmountCents: 2500,
      ticketIdsToRefund: [ticketIds[0]!],
    });
    setRefunds(
      newest,
      stripeRefund('re_2_unsettled', 2500, {metadata}),
      oldest,
    );
    await dispatchStripeEvent(ctx, event, stripe, ACCOUNT_ID);
    expect(await refundRows()).toEqual([
      ['re_1_oldest', 2500, -2500],
      ['re_2_unsettled', 2500, -2500],
      ['re_3_newest', 1000, -1000],
    ]);
    // Two paid-back tickets must be cancelled, though both refunds were for the
    // first one.
    expect(await ticketStatuses()).toEqual(['refunded', 'refunded', 'valid']);
  });

  it('cancels no other ticket when the refunded one was checked in before the webhook', async () => {
    const {ctx, checkIn, ticketIds, ticketStatuses, refundRows} =
      await seedPaidOrder();
    const {stripe, setRefunds} = stripeWithRefunds();
    const thirdTicketId = ticketIds[2]!;
    await checkIn(thirdTicketId);
    setRefunds(
      stripeRefund('re_app', 2500, {
        metadata: {braketTicketIds: thirdTicketId},
      }),
    );

    await dispatchStripeEvent(
      ctx,
      chargeRefundedEvent('evt_checked_in', 2500),
      stripe,
      ACCOUNT_ID,
    );

    expect(await refundRows()).toEqual([['re_app', 2500, -2500]]);
    expect(await ticketStatuses()).toEqual(['valid', 'valid', 'used']);
  });

  // Anyone who can open the refund in Stripe can edit its metadata.
  it('never cancels more than the refunded money covers, whatever ticket the metadata names', async () => {
    const {ctx, checkIn, ticketIds, ticketStatuses, refundRows} =
      await seedPaidOrder();
    const {stripe, setRefunds} = stripeWithRefunds();
    const [checkedInId, secondTicketId, thirdTicketId] = ticketIds;
    await checkIn(checkedInId!);

    const small = stripeRefund('re_1_small', 100, {
      metadata: {braketTicketIds: thirdTicketId},
    });

    setRefunds(small);
    await dispatchStripeEvent(
      ctx,
      chargeRefundedEvent('evt_small', 100),
      stripe,
      ACCOUNT_ID,
    );
    expect(await ticketStatuses()).toEqual(['used', 'valid', 'valid']);

    // The first event covers one ticket. The second only renames it.
    for (const [eventId, braketTicketIds] of [
      ['evt_full', 'not-a-ticket'],
      ['evt_renamed', secondTicketId],
    ]) {
      setRefunds(
        stripeRefund('re_2_full', 2500, {metadata: {braketTicketIds}}),
        small,
      );
      await dispatchStripeEvent(
        ctx,
        chargeRefundedEvent(eventId!, 2600),
        stripe,
        ACCOUNT_ID,
      );
      expect(await refundRows()).toEqual([
        ['re_1_small', 100, -100],
        ['re_2_full', 2500, -2500],
      ]);
      expect(await ticketStatuses()).toEqual(['used', 'valid', 'refunded']);
    }
  });

  it('counts the kept resale fees of sold tickets toward later dashboard refunds', async () => {
    // Resale needs a sold-out event. Each resale keeps $12.50 of the $25.00.
    const {
      t,
      buyerId: sellerId,
      eventId,
      orderId,
      ctx,
      ticketIds,
      ticketStatuses,
    } = await seedPaidOrder({
      totalTickets: 3,
      resaleEnabled: true,
      resaleFeePct: 50,
    });
    const {stripe, setRefunds} = stripeWithRefunds();
    /** Sells the ticket on resale. The seller's payout stays queued. */
    const resell = async (ticketId: Id<'tickets'>, suffix: string) => {
      const listingId = await t.mutation(api.testing.resale.seedResaleListing, {
        ticketId,
        eventId,
        sellerId,
        status: 'listed',
      });
      const resaleBuyerId = await t.mutation(
        api.testing.users.createUserDirectly,
        {name: 'Resale Buyer', email: `resale-${suffix}@example.com`},
      );
      const {orderId: resaleOrderId} = await t
        .withIdentity({subject: resaleBuyerId})
        .mutation(api.orders.core.openResale, {
          eventId,
          tier: 'regular',
          totalAmount: 2500,
        });
      await t.action(internal.orders.core.settlePaidOrderFromStripe, {
        orderId: resaleOrderId,
        stripePaymentIntentId: `pi_resale_${suffix}`,
        stripeChargeId: `ch_resale_${suffix}`,
        note: 'resale_test',
      });
      return listingId;
    };
    /** The app records the queued payout as paid. */
    const settlePayout = async (
      listingId: Id<'resale_listings'>,
      stripeRefundId: string,
    ) =>
      t.run(async (testCtx) => {
        const request = await testCtx.db
          .query('refund_requests')
          .withIndex('by_listingId', (q) => q.eq('listingId', listingId))
          .unique();
        await testCtx.runMutation(
          internal.orders.refund_requests.syncStripeRefunds,
          {
            orderId,
            refunds: [
              {
                stripeRefundId,
                status: 'succeeded',
                amountCents: 1250,
                requestId: request!._id,
                metadataTicketIds: [],
              },
            ],
          },
        );
      });
    const deliver = async (stripeEventId: string, amountRefunded: number) =>
      dispatchStripeEvent(
        ctx,
        chargeRefundedEvent(stripeEventId, amountRefunded),
        stripe,
        ACCOUNT_ID,
      );

    // The first ticket was withdrawn from resale once before it sold.
    await t.mutation(api.testing.resale.seedResaleListing, {
      ticketId: ticketIds[0]!,
      eventId,
      sellerId,
      status: 'cancelled',
    });
    const firstListingId = await resell(ticketIds[0]!, 'first');
    const secondListingId = await resell(ticketIds[1]!, 'second');

    // One payout's webhook arrives after the app settles it, the other before.
    // The two kept fees add up to a full ticket, but must not cancel one.
    const firstPayout = stripeRefund('re_1_payout', 1250);
    const secondPayout = stripeRefund('re_2_payout', 1250);
    await settlePayout(firstListingId, 're_1_payout');
    setRefunds(firstPayout);
    await deliver('evt_settled_payout', 1250);
    expect(await ticketStatuses()).toEqual(['refunded', 'refunded', 'valid']);

    setRefunds(secondPayout, firstPayout);
    await deliver('evt_early_payout', 2500);
    expect(await ticketStatuses()).toEqual(['refunded', 'refunded', 'valid']);
    await settlePayout(secondListingId, 're_2_payout');

    // $24 is $1 short of the last ticket.
    const almostTicket = stripeRefund('re_3_dashboard', 2400);
    setRefunds(almostTicket, secondPayout, firstPayout);
    await deliver('evt_almost', 4900);
    expect(await ticketStatuses()).toEqual(['refunded', 'refunded', 'valid']);

    setRefunds(
      stripeRefund('re_4_dashboard', 100),
      almostTicket,
      secondPayout,
      firstPayout,
    );
    await deliver('evt_rest', 5000);
    expect(await ticketStatuses()).toEqual([
      'refunded',
      'refunded',
      'refunded',
    ]);
  });
});

describe('dispatchStripeEvent — payout routing', () => {
  function payoutEvent(
    id: string,
    type: 'payout.paid' | 'payout.failed',
    object: Record<string, unknown>,
  ): Stripe.Event {
    return {id, type, data: {object}} as unknown as Stripe.Event;
  }

  it('routes payout.paid to confirmPayout with the full webhook context', async () => {
    const {ctx, runMutation} = makeClaimingCtx();

    await dispatchStripeEvent(
      ctx,
      payoutEvent('evt_payout_paid', 'payout.paid', {
        id: 'po_paid_1',
        amount: 2_400,
        currency: 'usd',
        metadata: {braketBatchId: 'batch_meta_1'},
      }),
      NOOP_STRIPE,
      'acct_x',
    );

    const confirmCalls = mutationCalls(runMutation, isConfirmPayout);
    expect(confirmCalls).toStrictEqual([
      {
        stripePayoutId: 'po_paid_1',
        amountCents: 2_400,
        currency: 'usd',
        metadataBatchId: 'batch_meta_1',
        connectedAccountId: 'acct_x',
      },
    ]);

    const finalizeCalls = mutationCalls(runMutation, isFinalizeMutation);
    expect(finalizeCalls[0]).toMatchObject({outcome: 'completed'});
  });

  it("leaves Stripe's own payouts out of the per-event ledger", async () => {
    const {ctx, runMutation} = makeClaimingCtx();

    for (const type of ['payout.paid', 'payout.failed'] as const) {
      await dispatchStripeEvent(
        ctx,
        payoutEvent(`evt_${type}`, type, {
          id: 'po_stripe',
          amount: 2_400,
          currency: 'usd',
          automatic: true,
          metadata: {},
        }),
        NOOP_STRIPE,
        'acct_x',
      );
    }

    expect(mutationCalls(runMutation, isConfirmPayout)).toEqual([]);
    expect(mutationCalls(runMutation, isFailPayout)).toEqual([]);
  });

  it('routes payout.failed to failPayout with failure message', async () => {
    const {ctx, runMutation} = makeClaimingCtx();

    await dispatchStripeEvent(
      ctx,
      payoutEvent('evt_payout_fail', 'payout.failed', {
        id: 'po_fail_1',
        failure_message: 'insufficient_funds',
        failure_code: null,
        metadata: {braketBatchId: 'batch_meta_1'},
      }),
      NOOP_STRIPE,
      'acct_x',
    );

    const failCalls = mutationCalls(runMutation, isFailPayout);
    expect(failCalls).toStrictEqual([
      {
        stripePayoutId: 'po_fail_1',
        failureReason: 'insufficient_funds',
        metadataBatchId: 'batch_meta_1',
        connectedAccountId: 'acct_x',
      },
    ]);
  });
});
