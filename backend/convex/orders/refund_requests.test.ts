import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {api, internal} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import {sumPaidRefundCents} from '../lib/orders/financial_reporting';
import {insertRefundRequest} from '../lib/payments/refund_requests';
import {convexTest, finishAllScheduledFunctions} from '../setup.testing';
import {insertSeedOrderRow} from '../testing/orders';

const {refundsCreate, refundsList} = vi.hoisted(() => ({
  refundsCreate: vi.fn(),
  refundsList: vi.fn(),
}));

vi.mock('stripe', () => ({
  default: vi.fn(function StripeMock() {
    return {
      refunds: {create: refundsCreate, list: refundsList},
      webhooks: {
        constructEvent: (payload: string) => JSON.parse(payload),
      },
    };
  }),
}));

const ACCOUNT_ID = 'acct_refund_requests';
const PAYMENT_INTENT_ID = 'pi_refund_requests';
const CHARGE_ID = 'ch_refund_requests';

type RefundStatus = 'pending' | 'succeeded' | 'failed';
interface FakeRefund {
  id: string;
  created: number;
  payment_intent: string;
  amount: number;
  status: RefundStatus;
  metadata: Record<string, string>;
  /** Stripe has not attached the fee details yet. */
  lacksFees?: boolean;
}
interface CreateParams {
  payment_intent: string;
  amount: number;
  metadata: Record<string, string>;
}
interface RequestOptions {
  idempotencyKey?: string;
  stripeAccount?: string;
}

/**
 * Stripe in memory. Like the real one it lists refunds newest first, makes one
 * refund per idempotency key, repeats a refusal for the key it refused and only
 * finds a payment on the account it was taken on.
 */
function createFakeStripe() {
  const refunds: FakeRefund[] = [];
  const refundByKey = new Map<string, {params: string; refund: FakeRefund}>();
  const refusedKeys = new Set<string>();
  const behaviour = {
    /** What Stripe says about a new refund. */
    newRefundStatus: 'succeeded' as RefundStatus,
    connection: 'up' as 'up' | 'request lost' | 'answer lost',
    /** The payment is disputed, so new refunds are turned down. */
    refusesRefunds: false,
  };

  const requireAccount = (options?: RequestOptions) => {
    if (options?.stripeAccount !== ACCOUNT_ID) {
      throw Object.assign(new Error('No such payment_intent'), {
        type: 'StripeInvalidRequestError',
        statusCode: 404,
      });
    }
  };
  const describeRefund = (refund: FakeRefund) => ({
    ...refund,
    metadata: {...refund.metadata},
    balance_transaction:
      refund.status === 'pending' || refund.lacksFees
        ? null
        : {amount: -refund.amount, net: -refund.amount, fee_details: []},
    ...(refund.status === 'failed'
      ? {
          failure_reason: 'expired_or_canceled_card',
          failure_balance_transaction: {
            amount: refund.amount,
            net: refund.amount,
            fee_details: [],
          },
        }
      : {}),
  });
  const addRefund = (
    refund: Pick<FakeRefund, 'amount' | 'status'> & Partial<FakeRefund>,
  ) => {
    const added: FakeRefund = {
      id: `re_${refunds.length + 1}`,
      created: Math.floor(Date.now() / 1000),
      payment_intent: PAYMENT_INTENT_ID,
      metadata: {},
      ...refund,
    };
    refunds.unshift(added);
    return added;
  };

  refundsList.mockImplementation(
    async (params: {payment_intent: string}, options?: RequestOptions) => {
      requireAccount(options);
      return {
        data: refunds
          .filter((refund) => refund.payment_intent === params.payment_intent)
          .map(describeRefund),
        has_more: false,
      };
    },
  );
  refundsCreate.mockImplementation(
    async (params: CreateParams, options: RequestOptions) => {
      requireAccount(options);
      const connectionError = Object.assign(new Error('socket hang up'), {
        type: 'StripeConnectionError',
      });
      if (behaviour.connection === 'request lost') throw connectionError;
      const key = options.idempotencyKey!;
      if (behaviour.refusesRefunds) refusedKeys.add(key);
      if (refusedKeys.has(key)) {
        throw Object.assign(new Error('The charge is disputed'), {
          type: 'StripeInvalidRequestError',
          statusCode: 400,
          code: 'charge_disputed',
        });
      }
      let known = refundByKey.get(key);
      if (known && known.params !== JSON.stringify(params)) {
        throw Object.assign(new Error('Key reused with other parameters'), {
          type: 'StripeIdempotencyError',
          statusCode: 400,
        });
      }
      if (!known) {
        known = {
          params: JSON.stringify(params),
          refund: addRefund({
            payment_intent: params.payment_intent,
            amount: params.amount,
            metadata: params.metadata,
            status: behaviour.newRefundStatus,
          }),
        };
        refundByKey.set(key, known);
      }
      if (behaviour.connection === 'answer lost') throw connectionError;
      return describeRefund(known.refund);
    },
  );

  return {
    behaviour,
    /** Every refund Stripe holds, newest first. */
    refunds,
    addRefund,
    /** `[idempotency key, amount]` of every create call, in order. */
    createCalls: () =>
      refundsCreate.mock.calls.map(
        ([params, options]): [string | undefined, number] => [
          (options as RequestOptions).idempotencyKey,
          (params as CreateParams).amount,
        ],
      ),
  };
}

describe('refund requests', () => {
  let stripe: ReturnType<typeof createFakeStripe>;

  beforeEach(() => {
    // Holds background jobs back, so only the test submits refunds.
    vi.useFakeTimers();
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_123');
    vi.stubEnv('STRIPE_WEBHOOK_SECRET_CONNECT', 'whsec_test_123');
    refundsCreate.mockReset();
    refundsList.mockReset();
    stripe = createFakeStripe();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  /** Makes one attempt while the connection drops, skipping its retry waits. */
  async function whileConnectionDrops(
    connection: 'request lost' | 'answer lost',
    attempt: () => Promise<unknown>,
  ) {
    stripe.behaviour.connection = connection;
    let isDone = false;
    const result = Promise.allSettled([attempt()]).finally(
      () => (isDone = true),
    );
    while (!isDone) await vi.advanceTimersByTimeAsync(100);
    stripe.behaviour.connection = 'up';
    return (await result)[0];
  }

  /**
   * A paid order for $25.00 tickets on a connected account, with resale open to
   * its buyer. Everything after it talks to the fake Stripe above.
   */
  async function seedPaidOrder({quantity = 2} = {}) {
    vi.stubEnv('IS_TEST', 'true');
    const t = convexTest();
    const seedUser = async (name: string, isRootAdmin = false) => {
      const userId = await t.mutation(api.testing.users.createUserDirectly, {
        name,
        email: `${name.toLowerCase()}@example.com`,
        isRootAdmin,
      });
      return t.withIdentity({subject: userId});
    };
    const asAdmin = await seedUser('Admin', true);
    const asBuyer = await seedUser('Buyer');
    // Buys the seats this order leaves, or its resold ticket.
    const asOtherBuyer = await seedUser('Other');
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Refund Organizer',
        status: 'published',
        stripeConnectedAccountId: ACCOUNT_ID,
        stripeOnboardingStatus: 'complete',
        stripeChargesEnabled: true,
        stripePayoutsEnabled: true,
      },
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Refund Event',
      price: 2500,
      totalTickets: 4,
      maxTicketsPerUser: 4,
      date: '2030-12-15',
      visibility: 'public',
      ticketSalesStatus: 'active',
      resaleEnabled: true,
      resaleFeePct: 10,
      organizerId,
    });
    const {orderId} = await asBuyer.mutation(api.orders.core.open, {
      eventId,
      quantity,
      tier: 'regular',
      totalAmount: 2500 * quantity,
    });
    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId,
      stripePaymentIntentId: PAYMENT_INTENT_ID,
      stripeChargeId: CHARGE_ID,
    });

    const readTickets = (ofOrder: Id<'ticket_orders'>) =>
      t.run((ctx) =>
        ctx.db
          .query('tickets')
          .withIndex('by_order', (q) => q.eq('orderId', ofOrder))
          .take(10),
      );
    const ticketIds = (await readTickets(orderId)).map((ticket) => ticket._id);

    const readRequests = () =>
      t.run((ctx) =>
        ctx.db
          .query('refund_requests')
          .withIndex('by_orderId', (q) => q.eq('orderId', orderId))
          .take(10),
      );

    /** What the order's buyer, the box office and the books show. */
    const readState = async () => {
      const ledger = await t.run((ctx) =>
        ctx.db
          .query('order_financial_events')
          .withIndex('by_order', (q) => q.eq('orderId', orderId))
          .take(20),
      );
      const inventory = await t.run(async (ctx) => {
        const event = await ctx.db.get('events', eventId);
        return await ctx.db.get('event_inventory', event!.inventoryId!);
      });
      return {
        tickets: (await readTickets(orderId)).map((ticket) => ticket.status),
        soldCount: inventory!.soldCount,
        netRefundedCents: sumPaidRefundCents(ledger),
      };
    };

    /**
     * Moves a refund in Stripe and delivers the event for it, twice. Stripe sends
     * `refund.updated` with a failure too. It is left out, because each kind of
     * event has to work alone.
     */
    const stripeReports = async (refund: FakeRefund, status: RefundStatus) => {
      const type =
        status === 'failed'
          ? 'refund.failed'
          : status === refund.status
            ? 'charge.refunded'
            : 'refund.updated';
      refund.status = status;
      const object =
        type === 'charge.refunded'
          ? {id: CHARGE_ID, payment_intent: refund.payment_intent}
          : {...refund, charge: CHARGE_ID};
      for (let delivery = 0; delivery < 2; delivery += 1) {
        await t.action(internal.stripe.actions.verifyAndProcessConnectWebhook, {
          payload: JSON.stringify({
            // A new id each time, so a repeat is not dropped as already seen.
            id: `evt_${crypto.randomUUID()}`,
            type,
            account: ACCOUNT_ID,
            data: {object},
          }),
          signature: 'checked by the mock',
        });
      }
    };

    /**
     * Sells the first ticket on resale, which needs a sold-out event. Its
     * seller is owed $22.50, which is not sent yet.
     */
    const sellFirstTicketOnResale = async () => {
      const listingId = await asBuyer.mutation(
        api.resale.listings.listTicketForResale,
        {ticketId: ticketIds[0]!},
      );
      const {orderId: resaleOrderId} = await asOtherBuyer.mutation(
        api.orders.core.openResale,
        {eventId, tier: 'regular', totalAmount: 2500},
      );
      vi.stubEnv('IS_TEST', 'true');
      await t.action(internal.orders.core.settlePaidOrderFromStripe, {
        orderId: resaleOrderId,
        stripePaymentIntentId: 'pi_resale',
        stripeChargeId: 'ch_resale',
      });
      vi.stubEnv('IS_TEST', undefined);
      const [sellerRefund] = await readRequests();
      return {
        sellerRefundId: sellerRefund!._id,
        readSale: async () => ({
          sellerRefundState: (await t.run((ctx) =>
            ctx.db.get('resale_listings', listingId),
          ))!.sellerRefundState,
          buyerTickets: (await readTickets(resaleOrderId)).map(
            (ticket) => ticket.status,
          ),
        }),
      };
    };

    /** An order for the last seat, released before its payment arrives. */
    const releaseOrderForLastSeat = async () => {
      const openLastSeat = () =>
        asOtherBuyer.mutation(api.orders.core.open, {
          eventId,
          quantity: 1,
          tier: 'regular',
          totalAmount: 2500,
        });
      const {orderId: releasedOrderId} = await openLastSeat();
      await t.mutation(internal.orders.core.expire, {
        orderId: releasedOrderId,
        force: true,
      });
      // The seat is gone, so the late payment cannot be honoured.
      await openLastSeat();
      return {
        orderId: releasedOrderId,
        stripePaymentIntentId: 'pi_late',
        stripeChargeId: 'ch_late',
      };
    };

    // Outside test mode refunds reach the fake Stripe.
    vi.stubEnv('IS_TEST', undefined);
    return {
      t,
      asAdmin,
      asBuyer,
      orderId,
      ticketIds,
      readTickets,
      readState,
      readRequests,
      stripeReports,
      sellFirstTicketOnResale,
      releaseOrderForLastSeat,
      refundTicket: (ticketId: Id<'tickets'>) =>
        asAdmin.action(api.payments.refunds.refundTicket, {ticketId}),
      submit: (requestId: Id<'refund_requests'>) =>
        t.action(internal.stripe.actions.submitRefundRequest, {requestId}),
      /** Runs the sweep late enough to pick up every lost refund. */
      sweep: async () => {
        vi.setSystemTime(Date.now() + 10 * 60_000);
        await t.mutation(internal.orders.refund_requests.sweep, {});
        await finishAllScheduledFunctions(t);
      },
    };
  }

  it('changes nothing until Stripe pays a refund, then applies it once', async () => {
    const {
      asAdmin,
      asBuyer,
      ticketIds,
      readState,
      refundTicket,
      stripeReports,
    } = await seedPaidOrder({quantity: 3});
    const [refundedId, resoldId, checkedInId] = ticketIds;
    const checkIn = (ticketId: Id<'tickets'>) =>
      asAdmin.mutation(api.events.check_in.checkIn, {ticketId});
    const listForResale = (ticketId: Id<'tickets'>) =>
      asBuyer.mutation(api.resale.listings.listTicketForResale, {ticketId});

    stripe.behaviour.newRefundStatus = 'pending';
    expect(await refundTicket(refundedId!)).toMatchObject({
      status: 'pending',
    });
    await expect(refundTicket(refundedId!)).rejects.toThrow();

    expect(stripe.createCalls()).toHaveLength(1);
    expect(await readState()).toEqual({
      tickets: ['valid', 'valid', 'valid'],
      soldCount: 3,
      netRefundedCents: 0,
    });
    // The order's other tickets work, so only the refund stops this one.
    expect((await checkIn(refundedId!)).success).toBe(false);
    expect((await checkIn(checkedInId!)).success).toBe(true);
    await expect(listForResale(refundedId!)).rejects.toThrow();
    await listForResale(resoldId!);

    await stripeReports(stripe.refunds[0]!, 'succeeded');
    expect(await readState()).toEqual({
      tickets: ['refunded', 'valid', 'used'],
      soldCount: 2,
      netRefundedCents: 2500,
    });
    await expect(refundTicket(refundedId!)).rejects.toThrow();
    expect(stripe.createCalls()).toHaveLength(1);
  });

  it.each(['answer lost', 'request lost'] as const)(
    'pays once when the connection to Stripe drops with the %s',
    async (connection) => {
      const {ticketIds, readState, refundTicket, sweep} = await seedPaidOrder();
      // Not the oldest ticket, which is what a refund without a request cancels.
      const click = await whileConnectionDrops(connection, () =>
        refundTicket(ticketIds[1]!),
      );
      expect(click).toMatchObject({value: {status: 'pending'}});
      expect(await readState()).toEqual({
        tickets: ['valid', 'valid'],
        soldCount: 2,
        netRefundedCents: 0,
      });

      const callsBefore = stripe.createCalls().length;
      await sweep();

      // Only a refund Stripe never made is asked for again, with the same key.
      const calls = stripe.createCalls();
      expect(calls).toHaveLength(
        connection === 'answer lost' ? callsBefore : callsBefore + 1,
      );
      expect(calls[0]).toEqual([expect.any(String), 2500]);
      expect(calls).toEqual(calls.map(() => calls[0]));
      expect(stripe.refunds).toMatchObject([{amount: 2500}]);
      expect(await readState()).toEqual({
        tickets: ['valid', 'refunded'],
        soldCount: 1,
        netRefundedCents: 2500,
      });
    },
  );

  // The dashboard refund pays for another ticket if there is one. If not, it has
  // paid for the lost one.
  it.each([
    {
      ticketsAfterDashboard: ['refunded', 'valid'],
      ticketsAfterSweep: ['refunded', 'refunded'],
      refunds: [2500, 2500],
    },
    {
      ticketsAfterDashboard: ['valid'],
      ticketsAfterSweep: ['refunded'],
      refunds: [2500],
    },
  ])(
    'settles an admin refund that never reached Stripe when a dashboard refund follows, with $refunds.length paid in all',
    async ({ticketsAfterDashboard, ticketsAfterSweep, refunds}) => {
      const {
        ticketIds,
        readState,
        readRequests,
        refundTicket,
        stripeReports,
        sweep,
      } = await seedPaidOrder({quantity: refunds.length});
      await whileConnectionDrops('request lost', () =>
        refundTicket(ticketIds.at(-1)!),
      );
      await stripeReports(
        stripe.addRefund({amount: 2500, status: 'succeeded'}),
        'succeeded',
      );
      expect((await readState()).tickets).toEqual(ticketsAfterDashboard);

      await sweep();
      expect(stripe.refunds.map((refund) => refund.amount)).toEqual(refunds);
      expect(await readState()).toEqual({
        tickets: ticketsAfterSweep,
        soldCount: 0,
        netRefundedCents: 2500 * refunds.length,
      });
      const statuses = (await readRequests()).map(({status}) => status);
      expect(statuses).not.toContain('failed');
    },
  );

  it('does not pay again for a ticket whose refund only Stripe knows about', async () => {
    const {ticketIds, readState, refundTicket, stripeReports} =
      await seedPaidOrder();
    const paidOnce = {
      tickets: ['refunded', 'valid'],
      soldCount: 1,
      netRefundedCents: 2500,
    };
    const dashboardRefund = stripe.addRefund({
      amount: 2500,
      status: 'succeeded',
      lacksFees: true,
    });

    await Promise.allSettled([refundTicket(ticketIds[0]!)]);
    expect(stripe.createCalls()).toEqual([]);
    expect(await readState()).toEqual(paidOnce);

    dashboardRefund.lacksFees = false;
    await stripeReports(dashboardRefund, 'pending');
    await stripeReports(dashboardRefund, 'succeeded');
    expect(await readState()).toEqual(paidOnce);
  });

  it('owes the money again when a paid refund fails, and pays it under a new key', async () => {
    const {
      asAdmin,
      orderId,
      ticketIds,
      readState,
      readRequests,
      refundTicket,
      stripeReports,
    } = await seedPaidOrder({quantity: 3});
    expect(await refundTicket(ticketIds[0]!)).toMatchObject({
      status: 'succeeded',
      refundedAmount: 2500,
    });
    const refund = stripe.refunds[0]!;
    const [firstKey] = stripe.createCalls()[0]!;
    // Pays for the second ticket, and is in every later answer from Stripe.
    await stripeReports(
      stripe.addRefund({amount: 2500, status: 'succeeded'}),
      'succeeded',
    );
    const owedAgain = {
      tickets: ['refunded', 'refunded', 'valid'],
      soldCount: 1,
      netRefundedCents: 2500,
    };

    await stripeReports(refund, 'failed');
    expect(await readState()).toEqual(owedAgain);
    // An answer Stripe gave before the failure arrives after it.
    await stripeReports(refund, 'succeeded');
    expect(await readState()).toEqual(owedAgain);
    expect(await readRequests()).toMatchObject([{status: 'failed'}]);
    refund.status = 'failed';

    // Seen in the sandbox: once a refund to a card fails, Stripe refuses the
    // next one. The buyer is still owed the money.
    stripe.behaviour.refusesRefunds = true;
    await expect(
      asAdmin.action(api.payments.refunds.forceRefundAll, {orderId}),
    ).rejects.toThrow();
    expect(await readState()).toEqual(owedAgain);
    expect(
      (await readRequests()).filter(({status}) => status !== 'closed'),
    ).toMatchObject([{status: 'failed', amountCents: 2500}]);
    stripe.behaviour.refusesRefunds = false;

    const callsBefore = stripe.createCalls().length;
    expect(
      await asAdmin.action(api.payments.refunds.forceRefundAll, {orderId}),
    ).toMatchObject({status: 'succeeded', refundedAmount: 5000});
    const newCalls = stripe.createCalls().slice(callsBefore);
    expect(newCalls.map(([key]) => key)).not.toContain(firstKey);
    expect(newCalls.reduce((sum, [, amount]) => sum + amount, 0)).toBe(5000);
    expect(await readState()).toEqual({
      tickets: ['refunded', 'refunded', 'refunded'],
      soldCount: 0,
      netRefundedCents: 7500,
    });
  });

  it.each([
    {
      outcome: 'succeeded',
      expected: {
        tickets: ['refunded', 'refunded'],
        soldCount: 0,
        netRefundedCents: 5000,
      },
    },
    {
      outcome: 'failed',
      expected: {
        tickets: ['valid', 'refunded'],
        soldCount: 1,
        netRefundedCents: 2500,
      },
    },
  ] as const)(
    'uses a dashboard refund for the other ticket when a pending one later $outcome',
    async ({outcome, expected}) => {
      const {ticketIds, readState, refundTicket, stripeReports} =
        await seedPaidOrder();
      stripe.behaviour.newRefundStatus = 'pending';
      await refundTicket(ticketIds[0]!);
      const pendingRefund = stripe.refunds[0]!;

      const dashboardRefund = stripe.addRefund({
        amount: 2500,
        status: 'succeeded',
      });
      await stripeReports(dashboardRefund, 'succeeded');
      expect(await readState()).toEqual({
        tickets: ['valid', 'refunded'],
        soldCount: 1,
        netRefundedCents: 2500,
      });

      await stripeReports(pendingRefund, outcome);
      expect(await readState()).toEqual(expected);
    },
  );

  it.each([
    'dashboard refund',
    'operator retry',
    'operator retry after an unreported dashboard refund',
  ] as const)(
    'cancels no other ticket when a failed refund is made good by %s',
    async (replacement) => {
      const {
        t,
        ticketIds,
        readState,
        readRequests,
        refundTicket,
        stripeReports,
        submit,
      } = await seedPaidOrder();
      await refundTicket(ticketIds[0]!);
      await stripeReports(stripe.refunds[0]!, 'failed');

      if (replacement !== 'operator retry') {
        stripe.addRefund({amount: 2500, status: 'succeeded'});
      }
      if (replacement !== 'dashboard refund') {
        const [failed] = await readRequests();
        const requestId = await t.mutation(
          internal.orders.refund_requests.retryFailed,
          {requestId: failed!._id},
        );
        await submit(requestId);
      }
      await stripeReports(stripe.refunds[0]!, 'succeeded');
      expect(await readState()).toEqual({
        tickets: ['refunded', 'valid'],
        soldCount: 1,
        netRefundedCents: 2500,
      });
      // Operators pay `failed` requests again, so a settled one must not stay.
      const statuses = (await readRequests()).map((request) => request.status);
      expect(statuses).not.toContain('failed');

      // The first ticket is settled, so the next refund is for the second.
      await stripeReports(
        stripe.addRefund({amount: 2500, status: 'succeeded'}),
        'succeeded',
      );
      expect(await readState()).toEqual({
        tickets: ['refunded', 'refunded'],
        soldCount: 0,
        netRefundedCents: 5000,
      });
    },
  );

  it.each(['dashboard refund', 'operator retry', 'payment by hand'] as const)(
    'cancels what the money covers once when a dashboard refund fails unpaid and is made good by %s',
    async (replacement) => {
      const {t, readState, readRequests, stripeReports, submit} =
        await seedPaidOrder();

      let owed = {
        tickets: ['valid', 'valid'],
        soldCount: 2,
        netRefundedCents: 0,
      };
      for (const {amount, paid} of [
        {amount: 1000, paid: {...owed, netRefundedCents: 1000}},
        {
          // Only covers a ticket together with the $10.
          amount: 1500,
          paid: {
            tickets: ['refunded', 'valid'],
            soldCount: 1,
            netRefundedCents: 2500,
          },
        },
      ]) {
        const unpaidRefund = stripe.addRefund({amount, status: 'pending'});
        await stripeReports(unpaidRefund, 'pending');
        await stripeReports(unpaidRefund, 'failed');
        // An answer Stripe gave before the failure arrives after it.
        await stripeReports(unpaidRefund, 'succeeded');
        expect(await readState()).toEqual(owed);
        unpaidRefund.status = 'failed';

        const {_id: requestId} = (await readRequests()).find(
          ({status}) => status === 'failed',
        )!;
        if (replacement === 'dashboard refund') {
          stripe.addRefund({amount, status: 'succeeded'});
        } else if (replacement === 'operator retry') {
          await submit(
            await t.mutation(internal.orders.refund_requests.retryFailed, {
              requestId,
            }),
          );
        } else {
          await t.mutation(internal.orders.refund_requests.closeFailed, {
            requestId,
            note: 'paid by bank transfer',
          });
        }
        // Stripe reports its newest refund again, whichever that is.
        await stripeReports(stripe.refunds[0]!, stripe.refunds[0]!.status);
        expect(await readState()).toEqual(paid);
        // Operators pay `failed` requests again, so a settled one must not stay.
        const statuses = (await readRequests()).map(({status}) => status);
        expect(statuses).not.toContain('failed');
        owed = paid;
      }
    },
  );

  it.each(['pending', 'succeeded'] as const)(
    'counts a %s refund that later failed as paid once an operator pays it by hand',
    async (statusBeforeFailure) => {
      const {
        t,
        asAdmin,
        orderId,
        ticketIds,
        readState,
        readRequests,
        refundTicket,
        stripeReports,
      } = await seedPaidOrder();
      stripe.behaviour.newRefundStatus = statusBeforeFailure;
      await refundTicket(ticketIds[1]!);
      await stripeReports(stripe.refunds[0]!, 'failed');
      const [failed] = await readRequests();

      await t.mutation(internal.orders.refund_requests.closeFailed, {
        requestId: failed!._id,
        note: 'paid by bank transfer',
      });
      expect(await readState()).toEqual({
        tickets: ['valid', 'refunded'],
        soldCount: 1,
        netRefundedCents: 2500,
      });

      stripe.behaviour.newRefundStatus = 'succeeded';
      expect(
        await asAdmin.action(api.payments.refunds.forceRefundAll, {orderId}),
      ).toMatchObject({refundedAmount: 2500});
      expect(await readState()).toEqual({
        tickets: ['refunded', 'refunded'],
        soldCount: 0,
        netRefundedCents: 5000,
      });
    },
  );

  it('still owes a failed dashboard refund for the first ticket after the second ticket is refunded', async () => {
    const {ticketIds, readRequests, refundTicket, stripeReports} =
      await seedPaidOrder();
    const dashboardRefund = stripe.addRefund({amount: 2500, status: 'pending'});
    await stripeReports(dashboardRefund, 'pending');
    await stripeReports(dashboardRefund, 'succeeded');
    await stripeReports(dashboardRefund, 'failed');

    expect(await refundTicket(ticketIds[1]!)).toMatchObject({
      status: 'succeeded',
      refundedAmount: 2500,
    });
    expect(await readRequests()).toMatchObject([
      {status: 'failed', amountCents: 2500, ticketIds: [ticketIds[0]]},
      {status: 'succeeded'},
    ]);
  });

  it.each([
    {refunded: 'one ticket', amount: 5000, status: 'failed'},
    {refunded: 'all unused tickets', amount: 2500, status: 'pending'},
  ] as const)(
    'refuses to refund $refunded with money a $status dashboard refund has claimed',
    async ({refunded, amount, status}) => {
      const {
        asAdmin,
        orderId,
        ticketIds,
        readState,
        refundTicket,
        stripeReports,
      } = await seedPaidOrder();
      const dashboardRefund = stripe.addRefund({amount, status: 'pending'});
      await stripeReports(dashboardRefund, 'pending');
      await stripeReports(dashboardRefund, status);

      await expect(
        refunded === 'one ticket'
          ? refundTicket(ticketIds[0]!)
          : asAdmin.action(api.payments.refunds.refund, {orderId}),
      ).rejects.toThrow();
      expect(await readState()).toEqual({
        tickets: ['valid', 'valid'],
        soldCount: 2,
        netRefundedCents: 0,
      });
    },
  );

  it.each([{isPaidByHand: true}, {isPaidByHand: false}])(
    'cancels one more ticket per full price refunded after a paid refund failed (paid by hand: $isPaidByHand)',
    async ({isPaidByHand}) => {
      const {
        t,
        ticketIds,
        readState,
        readRequests,
        refundTicket,
        stripeReports,
      } = await seedPaidOrder({quantity: 3});
      await refundTicket(ticketIds[1]!);
      await stripeReports(stripe.refunds[0]!, 'failed');
      if (isPaidByHand) {
        const [failed] = await readRequests();
        await t.mutation(internal.orders.refund_requests.closeFailed, {
          requestId: failed!._id,
          note: 'paid by bank transfer',
        });
      }

      // Two dashboard refunds that only cover a ticket together.
      for (const [amount, tickets] of [
        [1000, ['valid', 'refunded', 'valid']],
        [1500, ['refunded', 'refunded', 'valid']],
      ] as const) {
        await stripeReports(
          stripe.addRefund({amount, status: 'succeeded'}),
          'succeeded',
        );
        expect((await readState()).tickets).toEqual(tickets);
      }
    },
  );

  it('cancels no other ticket for money owed beyond the ticket a failed refund cancelled', async () => {
    const {readState, stripeReports} = await seedPaidOrder();
    const large = stripe.addRefund({amount: 4000, status: 'succeeded'});
    await stripeReports(large, 'succeeded');
    await stripeReports(large, 'failed');

    // $10 covers no ticket. Paying the $40 again brings the total to $50.
    for (const [amount, tickets] of [
      [1000, ['refunded', 'valid']],
      [4000, ['refunded', 'refunded']],
    ] as const) {
      await stripeReports(
        stripe.addRefund({amount, status: 'succeeded'}),
        'succeeded',
      );
      expect((await readState()).tickets).toEqual(tickets);
    }
  });

  it('keeps the rest of a failed whole-order refund owed when one ticket is refunded', async () => {
    const {
      asAdmin,
      orderId,
      ticketIds,
      readRequests,
      refundTicket,
      stripeReports,
      sweep,
    } = await seedPaidOrder();
    const forceRefundAll = () =>
      asAdmin.action(api.payments.refunds.forceRefundAll, {orderId});
    await whileConnectionDrops('request lost', forceRefundAll);
    const dashboardRefund = stripe.addRefund({
      amount: 4000,
      status: 'succeeded',
    });
    await stripeReports(dashboardRefund, 'succeeded');
    // Cancels the first ticket, which the $40 has paid for.
    await sweep();
    await stripeReports(dashboardRefund, 'failed');
    stripe.behaviour.newRefundStatus = 'pending';
    await forceRefundAll();
    await stripeReports(stripe.refunds[0]!, 'failed');

    await expect(refundTicket(ticketIds[1]!)).rejects.toThrow();
    expect((await readRequests()).at(-1)).toMatchObject({
      status: 'failed',
      amountCents: 5000,
    });
  });

  it('cancels no other ticket when a small refund that completed a ticket price fails', async () => {
    const {readState, readRequests, stripeReports} = await seedPaidOrder();
    const [, small] = [2000, 500, 1000].map((amount) =>
      stripe.addRefund({amount, status: 'succeeded'}),
    );
    const oneCancelled = {tickets: ['refunded', 'valid'], soldCount: 1};
    await stripeReports(small!, 'succeeded');
    expect(await readState()).toEqual({
      ...oneCancelled,
      netRefundedCents: 3500,
    });

    await stripeReports(small!, 'failed');
    expect(await readState()).toEqual({
      ...oneCancelled,
      netRefundedCents: 3000,
    });
    expect(await readRequests()).toMatchObject([
      {status: 'failed', amountCents: 500},
    ]);
  });

  it.each([{paidSince: [1000, 1500]}, {paidSince: [1000]}])(
    'counts a failed refund closed by hand once when Stripe has paid back $paidSince since',
    async ({paidSince}) => {
      const {
        t,
        ticketIds,
        readState,
        readRequests,
        refundTicket,
        stripeReports,
      } = await seedPaidOrder({quantity: 1});
      stripe.behaviour.newRefundStatus = 'pending';
      await refundTicket(ticketIds[0]!);
      await stripeReports(stripe.refunds[0]!, 'failed');
      for (const amount of paidSince) {
        await stripeReports(
          stripe.addRefund({amount, status: 'succeeded'}),
          'succeeded',
        );
      }

      const [failed] = await readRequests();
      await t.mutation(internal.orders.refund_requests.closeFailed, {
        requestId: failed!._id,
        note: 'paid by bank transfer',
      });
      expect(await readState()).toEqual({
        tickets: ['refunded'],
        soldCount: 0,
        netRefundedCents: 2500,
      });
      expect(await readRequests()).toMatchObject([{status: 'closed'}]);
    },
  );

  it('cancels the ticket a dashboard refund paid for when the replacement of a failed refund is refused', async () => {
    const {
      asAdmin,
      orderId,
      ticketIds,
      readState,
      readRequests,
      refundTicket,
      stripeReports,
      sweep,
    } = await seedPaidOrder({quantity: 3});
    await refundTicket(ticketIds[0]!);
    await stripeReports(stripe.refunds[0]!, 'failed');
    await whileConnectionDrops('request lost', () =>
      asAdmin.action(api.payments.refunds.forceRefundAll, {orderId}),
    );
    await stripeReports(
      stripe.addRefund({amount: 2500, status: 'succeeded'}),
      'succeeded',
    );

    await sweep();
    expect(await readState()).toEqual({
      tickets: ['refunded', 'refunded', 'valid'],
      soldCount: 1,
      netRefundedCents: 2500,
    });
    expect(await readRequests()).toMatchObject([
      {status: 'failed', ticketIds: [ticketIds[0]]},
      {status: 'closed'},
    ]);
  });

  it('refunds a payment for a released order once, however often it is delivered', async () => {
    const {t, readTickets, stripeReports, releaseOrderForLastSeat} =
      await seedPaidOrder({quantity: 3});
    const latePayment = await releaseOrderForLastSeat();
    stripe.behaviour.newRefundStatus = 'pending';
    const settle = () =>
      t.action(internal.orders.core.settlePaidOrderFromStripe, latePayment);
    const readPaidBack = () =>
      t.run(async (ctx) => {
        const rows = await ctx.db
          .query('order_financial_events')
          .withIndex('by_order_and_kind', (q) =>
            q.eq('orderId', latePayment.orderId).eq('kind', 'payment_refunded'),
          )
          .take(10);
        return rows.map((row) => row.amountCents);
      });

    await settle();
    await settle();
    expect(stripe.refunds).toMatchObject([
      {payment_intent: 'pi_late', amount: 2500},
    ]);
    expect(stripe.createCalls()).toHaveLength(1);
    expect(await readPaidBack()).toEqual([]);

    await stripeReports(stripe.refunds[0]!, 'succeeded');
    await settle();
    expect(stripe.createCalls()).toHaveLength(1);
    expect(await readPaidBack()).toEqual([2500]);
    expect(await readTickets(latePayment.orderId)).toEqual([]);

    // The refund fails after all, so an operator pays the buyer by hand.
    await stripeReports(stripe.refunds[0]!, 'failed');
    const {refundRequestId} = await t.mutation(
      internal.orders.core.prepareStripeOrderSettlement,
      latePayment,
    );
    await t.mutation(internal.orders.refund_requests.closeFailed, {
      requestId: refundRequestId!,
      note: 'paid by bank transfer',
    });
    await settle();
    expect(stripe.createCalls()).toHaveLength(1);
  });

  it.each(['succeeded', 'pending'] as const)(
    'refunds only the rest of a late payment when part of it is already %s in Stripe',
    async (status) => {
      const {t, releaseOrderForLastSeat, submit, sweep} = await seedPaidOrder({
        quantity: 3,
      });
      const {refundRequestId} = await t.mutation(
        internal.orders.core.prepareStripeOrderSettlement,
        await releaseOrderForLastSeat(),
      );
      stripe.addRefund({
        payment_intent: 'pi_late',
        amount: 1250,
        status,
      });

      // The rest is the same amount, so the known refund must not pass for it.
      await whileConnectionDrops('request lost', () =>
        submit(refundRequestId!),
      );
      await sweep();
      expect(stripe.refunds.map((refund) => refund.amount)).toEqual([
        1250, 1250,
      ]);
    },
  );

  it('leaves the money a resale seller is waiting for out of a full refund', async () => {
    const {
      asAdmin,
      orderId,
      readState,
      stripeReports,
      sellFirstTicketOnResale,
      submit,
    } = await seedPaidOrder({quantity: 4});
    // Goodwill, so less is left than the other three tickets cost.
    await stripeReports(
      stripe.addRefund({amount: 1000, status: 'succeeded'}),
      'succeeded',
    );
    const {sellerRefundId} = await sellFirstTicketOnResale();

    // The order was $100.00.
    expect(
      await asAdmin.action(api.payments.refunds.forceRefundAll, {orderId}),
    ).toMatchObject({refundedAmount: 6750});
    await submit(sellerRefundId);
    expect(stripe.refunds.map((refund) => refund.amount)).toEqual([
      2250, 6750, 1000,
    ]);
    expect((await readState()).netRefundedCents).toBe(10000);
  });

  it.each([
    {
      older: 'Braket recorded before the sale',
      status: 'succeeded',
      msBefore: 1,
    },
    {
      older: 'Braket first sees after the sale',
      status: 'succeeded',
      msBefore: 60_000,
    },
    {
      older: 'Stripe failed just before the sale',
      status: 'failed',
      msBefore: 1,
    },
  ] as const)(
    'pays a resale seller despite an older refund of the same amount that $older',
    async ({older, status, msBefore}) => {
      const {stripeReports, sellFirstTicketOnResale, submit} =
        await seedPaidOrder({quantity: 4});
      // Stripe's clock only has seconds, so a refund made 1 ms before the sale
      // has the same time as the sale.
      vi.setSystemTime(Math.ceil(Date.now() / 1000) * 1000);
      // Less than a ticket, so nothing on record says what it was for.
      const olderRefund = stripe.addRefund({amount: 2250, status});
      if (older === 'Braket recorded before the sale')
        await stripeReports(olderRefund, status);
      vi.setSystemTime(Date.now() + msBefore);
      const {sellerRefundId, readSale} = await sellFirstTicketOnResale();

      await submit(sellerRefundId);
      expect(stripe.createCalls()).toEqual([[expect.any(String), 2250]]);
      expect(await readSale()).toMatchObject({sellerRefundState: 'completed'});
    },
  );

  it.each(['failed', 'paid the seller'] as const)(
    'pays a resale seller once when a job the old code started %s during the deploy',
    async (oldJob) => {
      const {t, orderId, ticketIds, readRequests, stripeReports, submit} =
        await seedPaidOrder();
      const order = (await t.run((ctx) =>
        ctx.db.get('ticket_orders', orderId),
      ))!;
      // The old code recorded no request and put no label on its refund.
      vi.stubEnv('IS_TEST', 'true');
      const listingId = await t.mutation(api.testing.resale.seedResaleListing, {
        ticketId: ticketIds[0]!,
        eventId: order.eventId,
        sellerId: order.userId!,
        status: 'completed',
        completedAt: Date.now(),
        sellerRefundState: 'pending',
      });
      vi.stubEnv('IS_TEST', undefined);
      if (oldJob === 'paid the seller') {
        await stripeReports(
          stripe.addRefund({amount: 2250, status: 'succeeded'}),
          'succeeded',
        );
      }

      const job = {
        sellerOrderId: orderId,
        listingId,
        eventId: order.eventId,
        refundAmountCents: 2250,
        lostProcessingFeeCents: 80,
        idempotencyKey: `braket-rsrfd-${orderId}-${listingId}`,
      };
      await t.mutation(internal.resale.listings.onSellerRefundComplete, {
        workId: 'old-job',
        context: {...job, retryCount: 0},
        result:
          oldJob === 'failed'
            ? {kind: 'failed', error: 'socket hang up'}
            : {kind: 'success', returnValue: {stripeRefundId: 're_1'}},
      });
      for (const request of await readRequests()) await submit(request._id);
      // The same job can run again after the seller was paid.
      await t.action(internal.resale.listings.processSellerRefund, job);

      expect(stripe.refunds.map((refund) => refund.amount)).toEqual([2250]);
      const listing = await t.run((ctx) =>
        ctx.db.get('resale_listings', listingId),
      );
      expect(listing).toMatchObject({sellerRefundState: 'completed'});
    },
  );

  it('keeps a refund Stripe refuses payable', async () => {
    const {
      asAdmin,
      ticketIds,
      readState,
      readRequests,
      refundTicket,
      sellFirstTicketOnResale,
      submit,
      sweep,
    } = await seedPaidOrder({quantity: 4});
    const {sellerRefundId, readSale} = await sellFirstTicketOnResale();
    const beforeRefusal = await readState();
    stripe.behaviour.refusesRefunds = true;

    await expect(refundTicket(ticketIds[1]!)).rejects.toThrow();
    // Whether the job itself fails does not matter, only what it leaves owed.
    await Promise.allSettled([submit(sellerRefundId)]);
    expect(await readState()).toEqual(beforeRefusal);
    // The admin saw their own refusal, so only the seller is still owed.
    expect(
      (await readRequests()).filter(({status}) => status !== 'closed'),
    ).toMatchObject([{_id: sellerRefundId, status: 'failed'}]);
    expect(await readSale()).toEqual({
      sellerRefundState: 'failed',
      buyerTickets: ['valid'],
    });

    stripe.behaviour.refusesRefunds = false;
    const refusedKeys = stripe.createCalls().map(([key]) => key);
    expect(await refundTicket(ticketIds[1]!)).toMatchObject({
      status: 'succeeded',
      refundedAmount: 2500,
    });
    expect(refusedKeys).not.toContain(stripe.createCalls().at(-1)![0]);

    // This admin was told the refund is pending, so a later refusal must show.
    const lateId = ticketIds[2]!;
    await whileConnectionDrops('request lost', () => refundTicket(lateId));
    stripe.behaviour.refusesRefunds = true;
    await sweep();
    expect(await readRequests()).toContainEqual(
      expect.objectContaining({status: 'failed', ticketIds: [lateId]}),
    );
    expect(
      await asAdmin.mutation(api.events.check_in.checkIn, {ticketId: lateId}),
    ).toMatchObject({success: false});
    expect((await readState()).tickets).toEqual([
      'refunded',
      'refunded',
      'valid',
      'valid',
    ]);
  });

  it('counts a refund Stripe paid after Braket had given up on it', async () => {
    const {ticketIds, readState, refundTicket, stripeReports} =
      await seedPaidOrder();
    stripe.behaviour.refusesRefunds = true;
    await expect(refundTicket(ticketIds[1]!)).rejects.toThrow();

    const {amount, metadata} = refundsCreate.mock.calls[0]![0] as CreateParams;
    await stripeReports(
      stripe.addRefund({amount, metadata, status: 'succeeded'}),
      'succeeded',
    );
    expect(await readState()).toEqual({
      tickets: ['valid', 'refunded'],
      soldCount: 1,
      netRefundedCents: 2500,
    });
  });

  it('notices a refund Stripe paid without telling, behind many that wait for weeks', async () => {
    const {t, orderId, ticketIds, readState, refundTicket, sweep} =
      await seedPaidOrder();
    await t.run(async (ctx) => {
      const {eventId} = (await ctx.db.get('ticket_orders', orderId))!;
      for (let i = 0; i < 55; i += 1) {
        const slowOrderId = await insertSeedOrderRow(ctx, {
          eventId,
          amountCents: 2500,
          state: 'completed',
          stripePaymentIntentId: `pi_slow_${i}`,
          connectedAccountId: ACCOUNT_ID,
        });
        const slowOrder = (await ctx.db.get('ticket_orders', slowOrderId))!;
        await insertRefundRequest(ctx.db, slowOrder, {
          kind: 'admin',
          amountCents: 2500,
          ticketIds: [],
          status: 'pending',
        });
      }
    });
    vi.setSystemTime(Date.now() + 60_000);
    stripe.behaviour.newRefundStatus = 'pending';
    await refundTicket(ticketIds[0]!);
    stripe.refunds[0]!.status = 'succeeded';

    vi.setSystemTime(Date.now() + 24 * 60 * 60_000);
    const isUnnoticed = async () => (await readState()).netRefundedCents === 0;
    for (let run = 0; run < 10 && (await isUnnoticed()); run += 1) {
      await sweep();
    }
    expect(await readState()).toMatchObject({
      tickets: ['refunded', 'valid'],
      netRefundedCents: 2500,
    });
  });

  it('keeps the resale buyer in when the seller refund fails after it was paid', async () => {
    const {readState, stripeReports, sellFirstTicketOnResale, submit} =
      await seedPaidOrder({quantity: 4});
    const {sellerRefundId, readSale} = await sellFirstTicketOnResale();

    await submit(sellerRefundId);
    expect(await readSale()).toEqual({
      sellerRefundState: 'completed',
      buyerTickets: ['valid'],
    });
    const soldState = await readState();

    await stripeReports(stripe.refunds[0]!, 'failed');
    expect(await readSale()).toEqual({
      sellerRefundState: 'failed',
      buyerTickets: ['valid'],
    });
    expect(await readState()).toEqual({...soldState, netRefundedCents: 0});
  });
});
