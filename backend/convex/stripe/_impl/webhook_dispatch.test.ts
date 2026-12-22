import {afterEach, describe, expect, it, vi} from 'vitest';
import {mock, mockDeep} from 'vitest-mock-extended';
import Stripe from 'stripe';
import {dispatchStripeEvent} from './webhook_dispatch';
import {STRIPE_WEBHOOK_IN_FLIGHT_CODE} from '../../lib/stripe_webhook_errors';
import {logger} from '../../lib/logger';
import {
  generateStripeIdempotencyKey,
  TICKET_REFUND_OPERATION,
} from '../../lib/payments/refunds';
import {api, internal} from '../../_generated/api';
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
const isApplyExternalRefund: MutationMatcher = (args) =>
  'refundedAmountCents' in args && 'orderId' in args;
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
  // Shaped like a real delivery: the charge has no `refunds` field.
  function chargeRefundedEvent(
    id: string,
    overrides: {
      amountRefunded?: number;
      paymentIntentId?: string;
      idempotencyKey?: string;
    } = {},
  ): Stripe.Event {
    return {
      id,
      type: 'charge.refunded',
      request: {
        id: 'req_refunded',
        idempotency_key: overrides.idempotencyKey ?? null,
      },
      data: {
        object: {
          id: 'ch_refunded',
          amount: 5000,
          amount_refunded: overrides.amountRefunded ?? 2500,
          payment_intent: overrides.paymentIntentId ?? 'pi_refunded',
        },
        previous_attributes: {amount_refunded: 0},
      },
    } as unknown as Stripe.Event;
  }

  function stripeWithRefunds(
    ...refunds: Array<{
      id: string;
      status?: Stripe.Refund['status'];
      balance_transaction?: null;
    }>
  ) {
    const stripe = mockDeep<Stripe>();
    stripe.refunds.list.mockResolvedValue({
      data: refunds.map((refund) => ({
        amount: 2500,
        status: 'succeeded',
        balance_transaction: {
          amount: -2500,
          net: -2400,
          fee_details: [
            {type: 'stripe_fee', amount: 0},
            {type: 'application_fee', amount: -100},
          ],
        },
        ...refund,
      })),
    } as unknown as Awaited<ReturnType<Stripe['refunds']['list']>>);
    return stripe;
  }

  it('looks up the refund on the connected account and records it', async () => {
    const {ctx, runMutation, runQuery} = makeClaimingCtx();
    runQuery.mockResolvedValue({
      _id: 'order_refunded',
      eventId: 'event_refunded',
    });
    const stripe = stripeWithRefunds({id: 're_refunded_1'});

    await dispatchStripeEvent(
      ctx,
      chargeRefundedEvent('evt_charge_refunded'),
      stripe,
      'acct_connect',
    );

    expect(stripe.refunds.list).toHaveBeenCalledWith(
      expect.objectContaining({charge: 'ch_refunded'}),
      {stripeAccount: 'acct_connect'},
    );
    const refundCalls = mutationCalls(runMutation, isApplyExternalRefund);
    expect(refundCalls).toHaveLength(1);
    expect(refundCalls[0]).toMatchObject({
      orderId: 'order_refunded',
      refundedAmountCents: 2500,
      stripeRefundId: 're_refunded_1',
      ledgerRefundAmountCents: 2500,
      processorFeeCents: 0,
      platformFeeCents: -100,
      connectedAccountNetCents: -2400,
    });
  });

  it('releases the webhook claim for retry when refund balance transaction is missing', async () => {
    const {ctx, runMutation, runQuery} = makeClaimingCtx();
    runQuery.mockResolvedValue({
      _id: 'order_refunded',
      eventId: 'event_refunded',
    });

    await expect(
      dispatchStripeEvent(
        ctx,
        chargeRefundedEvent('evt_charge_refunded_missing_bt'),
        stripeWithRefunds({id: 're_refunded_1', balance_transaction: null}),
        'acct_connect',
      ),
    ).rejects.toThrow('Refund balance transaction is not available yet');

    expect(mutationCalls(runMutation, isApplyExternalRefund)).toHaveLength(0);
    expect(mutationCalls(runMutation, isFinalizeMutation)).toHaveLength(0);
    expect(
      runMutation.mock.calls.some(([, args]) => {
        const mutationArgs = args as Record<string, unknown> | undefined;
        return (
          mutationArgs?.['claimId'] === 'claim_1' &&
          !('outcome' in mutationArgs)
        );
      }),
    ).toBe(true);
  });

  describe('against the database', () => {
    async function setupTwoTicketOrder() {
      const t = convexTest();
      const userId = await t.mutation(api.testing.users.createUserDirectly, {
        name: 'Refund Buyer',
        email: 'refund-webhook-buyer@example.com',
      });
      const eventId = await t.mutation(api.testing.events.seedEvent, {
        title: 'Refund Webhook Event',
        price: 2500,
        totalTickets: 10,
        maxTicketsPerUser: 4,
        date: '2030-12-15',
        visibility: 'public',
        ticketSalesStatus: 'active',
        organizerId: await t.mutation(api.testing.communities.seedOrganizer, {
          name: 'Refund Webhook Organizer',
          isPlatformOrganizer: true,
        }),
      });
      const {orderId} = await t
        .withIdentity({subject: userId})
        .mutation(api.orders.core.open, {
          eventId,
          quantity: 2,
          tier: 'regular',
          totalAmount: 5000,
        });
      await t.action(internal.orders.core.settlePaidOrderFromStripe, {
        orderId,
        stripePaymentIntentId: 'pi_two_tickets',
        stripeChargeId: 'ch_refunded',
        note: 'initial_payment',
      });
      const ctx = {
        runMutation: t.mutation,
        runQuery: t.query,
      } as unknown as DispatchCtx;
      const loadTickets = () =>
        t.run((db) =>
          db.db
            .query('tickets')
            .withIndex('by_order', (q) => q.eq('orderId', orderId))
            .collect(),
        );
      const loadRefundRows = () =>
        t.run((db) =>
          db.db
            .query('order_financial_events')
            .withIndex('by_order_and_kind', (q) =>
              q.eq('orderId', orderId).eq('kind', 'payment_refunded'),
            )
            .collect(),
        );
      return {t, ctx, orderId, loadTickets, loadRefundRows};
    }

    it('records every live refund on the charge once, whichever event arrives', async () => {
      const {ctx, loadTickets, loadRefundRows} = await setupTwoTicketOrder();
      const stripe = stripeWithRefunds(
        {id: 're_second'},
        {id: 're_failed', status: 'failed'},
        {id: 're_first'},
      );

      await dispatchStripeEvent(
        ctx,
        chargeRefundedEvent('evt_second', {
          amountRefunded: 5000,
          paymentIntentId: 'pi_two_tickets',
        }),
        stripe,
      );
      await dispatchStripeEvent(
        ctx,
        chargeRefundedEvent('evt_first', {paymentIntentId: 'pi_two_tickets'}),
        stripe,
      );

      expect(
        (await loadRefundRows()).map((row) => [
          row.stripeRefundId,
          row.amountCents,
        ]),
      ).toEqual([
        ['re_second', 2500],
        ['re_first', 2500],
      ]);
      expect((await loadTickets()).map((ticket) => ticket.status)).toEqual([
        'refunded',
        'refunded',
      ]);
    });

    it('cancels only the refunded ticket when the webhook beats the app', async () => {
      const {t, ctx, orderId, loadTickets} = await setupTwoTicketOrder();
      const ticketId = (await loadTickets())[1]!._id;

      await dispatchStripeEvent(
        ctx,
        chargeRefundedEvent('evt_before_app', {
          paymentIntentId: 'pi_two_tickets',
          idempotencyKey: generateStripeIdempotencyKey(
            orderId,
            TICKET_REFUND_OPERATION,
            ticketId,
          ),
        }),
        stripeWithRefunds({id: 're_ticket'}),
      );
      // The app then records the refund it issued.
      await t.mutation(internal.orders.core.applyExternalRefund, {
        orderId,
        refundedAmountCents: 2500,
        ticketIdsToRefund: [ticketId],
        stripeRefundId: 're_ticket',
        ledgerRefundAmountCents: 2500,
      });

      expect((await loadTickets()).map((ticket) => ticket.status)).toEqual([
        'valid',
        'refunded',
      ]);
    });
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

  it('omits webhook context fields that the payout object lacks', async () => {
    const {ctx, runMutation} = makeClaimingCtx();

    await dispatchStripeEvent(
      ctx,
      payoutEvent('evt_payout_paid_bare', 'payout.paid', {id: 'po_paid_2'}),
      NOOP_STRIPE,
      undefined,
    );

    const confirmCalls = mutationCalls(runMutation, isConfirmPayout);
    expect(confirmCalls).toStrictEqual([{stripePayoutId: 'po_paid_2'}]);
  });

  it('routes payout.failed to failPayout with failure message', async () => {
    const {ctx, runMutation} = makeClaimingCtx();

    await dispatchStripeEvent(
      ctx,
      payoutEvent('evt_payout_fail', 'payout.failed', {
        id: 'po_fail_1',
        failure_message: 'insufficient_funds',
        failure_code: null,
      }),
      NOOP_STRIPE,
      'acct_x',
    );

    const failCalls = mutationCalls(runMutation, isFailPayout);
    expect(failCalls).toStrictEqual([
      {
        stripePayoutId: 'po_fail_1',
        failureReason: 'insufficient_funds',
        connectedAccountId: 'acct_x',
      },
    ]);
  });
});
