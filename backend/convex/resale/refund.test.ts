import {describe, expect, it} from 'vitest';
import {api, internal} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import {convexTest} from '../setup.testing';
import {calculateResaleSellerSettlement} from '../lib/resale/helpers';
import {appendFinancialEvent} from '../lib/orders/financial_events';

type T = ReturnType<typeof convexTest>;

/** The refund a sold listing owes its seller, as Braket recorded it. */
async function readSellerRefund(t: T, listingId: Id<'resale_listings'>) {
  const request = await t.run((ctx) =>
    ctx.db
      .query('refund_requests')
      .withIndex('by_listingId', (q) => q.eq('listingId', listingId))
      .order('desc')
      .first(),
  );
  expect(request).not.toBeNull();
  return request!;
}

async function seedUser(
  t: ReturnType<typeof convexTest>,
  email: string,
): Promise<Id<'users'>> {
  return await t.mutation(api.testing.users.createUserDirectly, {
    name: 'Seller',
    email,
  });
}

async function seedEvent(
  t: ReturnType<typeof convexTest>,
): Promise<Id<'events'>> {
  const organizerId = await t.mutation(api.testing.communities.seedOrganizer, {
    name: 'Resale Refund Org',
    slug: `resale-refund-${Math.random().toString(36).slice(2, 8)}`,
  });

  return await t.mutation(api.testing.events.seedEvent, {
    title: 'Resale Refund Event',
    date: '2030-08-01',
    price: 2500,
    totalTickets: 20,
    status: 'published',
    visibility: 'public',
    resaleEnabled: true,
    organizerId,
  });
}

/** A paid order with one valid ticket per seat, on an event with a 10% resale fee. */
async function seedPaidOrder(
  t: ReturnType<typeof convexTest>,
  args: {amount: number; quantity: number},
) {
  const sellerId = await seedUser(t, 'order-owner@example.com');
  const organizerId = await t.mutation(api.testing.communities.seedOrganizer, {
    name: 'Ticket Share Org',
    isPlatformOrganizer: true,
  });
  const eventId = await t.mutation(api.testing.events.seedEvent, {
    title: 'Ticket Share Event',
    date: '2030-08-01',
    price: 2500,
    // Oversold, so resale checkout stays open after refunds free seats.
    totalTickets: 1,
    visibility: 'public',
    resaleEnabled: true,
    resaleFeePct: 10,
    organizerId,
  });
  const orderId = await t.mutation(api.testing.orders.seedPayment, {
    userId: sellerId,
    eventId,
    amount: args.amount,
    quantity: args.quantity,
    status: 'completed',
    stripePaymentIntentId: 'pi_ticket_share',
    trustSource: 'open_access',
  });
  const ticketIds: Id<'tickets'>[] = [];
  for (let i = 0; i < args.quantity; i += 1) {
    ticketIds.push(
      await t.mutation(api.testing.tickets.seedTicket, {
        userId: sellerId,
        eventId,
        orderId,
        status: 'valid',
        tier: 'regular',
      }),
    );
  }
  const adminId = await t.mutation(api.testing.users.createUserDirectly, {
    name: 'Admin',
    email: 'admin@example.com',
    isRootAdmin: true,
  });
  const buyerId = await seedUser(t, 'resale-buyer@example.com');

  /** Sells the ticket on resale. The seller's payout stays queued. */
  const resell = async (ticketId: Id<'tickets'>) => {
    const listingId = await t.mutation(api.testing.resale.seedResaleListing, {
      ticketId,
      eventId,
      sellerId,
      status: 'listed',
    });
    const {orderId: resaleOrderId} = await t
      .withIdentity({subject: buyerId})
      .mutation(api.orders.core.openResale, {
        eventId,
        tier: 'regular',
        totalAmount: 2500,
      });
    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: resaleOrderId,
      stripePaymentIntentId: 'pi_ticket_share_resale',
      stripeChargeId: 'ch_ticket_share_resale',
      note: 'resale_test',
    });
    return listingId;
  };

  /** Records the queued payout as paid and returns what the seller got. */
  const payOutSeller = async (listingId: Id<'resale_listings'>) => {
    const request = await readSellerRefund(t, listingId);
    await t.mutation(internal.orders.refund_requests.syncStripeRefunds, {
      orderId,
      refunds: [
        {
          stripeRefundId: 're_ticket_share_payout',
          status: 'succeeded',
          createdAtSeconds: Math.floor(Date.now() / 1000),
          amountCents: request.amountCents,
          requestId: request._id,
        },
      ],
    });
    const listing = await t.run((ctx) =>
      ctx.db.get('resale_listings', listingId),
    );
    expect(listing?.sellerRefundState).toBe('completed');
    return {paid: request.amountCents, feeKept: listing!.resaleFeeCents!};
  };

  return {
    orderId,
    ticketIds,
    asAdmin: t.withIdentity({subject: adminId}),
    resell,
    payOutSeller,
  };
}

describe('refunds on an order with a resold ticket', () => {
  it.each(['ticket', 'order'] as const)(
    'keeps the resale fee when the rest is refunded by %s',
    async (refundBy) => {
      const t = convexTest();
      const {orderId, ticketIds, asAdmin, resell, payOutSeller} =
        await seedPaidOrder(t, {amount: 5_000, quantity: 2});
      const payout = await payOutSeller(await resell(ticketIds[0]!));
      expect(payout).toEqual({paid: 2_250, feeKept: 250});

      const refund =
        refundBy === 'ticket'
          ? await asAdmin.action(api.payments.refunds.refundTicket, {
              ticketId: ticketIds[1]!,
            })
          : await asAdmin.action(api.payments.refunds.refund, {orderId});
      expect(refund.refundedAmount).toBe(2_500);
    },
  );

  it('refunds one ticket, not the whole order, while the seller payout is pending', async () => {
    const t = convexTest();
    const {ticketIds, asAdmin, resell} = await seedPaidOrder(t, {
      amount: 5_000,
      quantity: 2,
    });
    await resell(ticketIds[0]!);

    const refund = await asAdmin.action(api.payments.refunds.refundTicket, {
      ticketId: ticketIds[1]!,
    });
    expect(refund.refundedAmount).toBe(2_500);
  });

  // The middle ticket's share of $100.00 is a cent more than the others, and
  // of $100.01 a cent less.
  it.each([
    {amount: 10_000, resold: 1},
    {amount: 10_001, resold: 0},
  ])(
    'returns exactly $amount cents, less the fee, when ticket $resold is resold',
    async ({amount, resold}) => {
      const t = convexTest();
      const {ticketIds, asAdmin, resell, payOutSeller} = await seedPaidOrder(
        t,
        {amount, quantity: 3},
      );
      let total = 0;
      for (const index of [1, 0, 2]) {
        const ticketId = ticketIds[index]!;
        if (index === resold) {
          const {paid, feeKept} = await payOutSeller(await resell(ticketId));
          total += paid + feeKept;
        } else {
          const refund = await asAdmin.action(
            api.payments.refunds.refundTicket,
            {ticketId},
          );
          total += refund.refundedAmount;
        }
      }
      expect(total).toBe(amount);
    },
  );

  it.each([
    {refundedInStripe: 0, lastRefund: 'order'},
    {refundedInStripe: 1_000, lastRefund: 'order'},
    {refundedInStripe: 1_000, lastRefund: 'ticket'},
  ] as const)(
    'refunds exactly the rest of an uneven order after $refundedInStripe cents from Stripe and a single refund, by $lastRefund',
    async ({refundedInStripe, lastRefund}) => {
      const t = convexTest();
      const {orderId, ticketIds, asAdmin} = await seedPaidOrder(t, {
        amount: 10_001,
        quantity: 2,
      });
      await t.mutation(internal.orders.core.applyExternalRefund, {
        orderId,
        refundedAmountCents: refundedInStripe,
      });
      const first = await asAdmin.action(api.payments.refunds.refundTicket, {
        ticketId: ticketIds[1]!,
      });
      const rest =
        lastRefund === 'order'
          ? await asAdmin.action(api.payments.refunds.refund, {orderId})
          : await asAdmin.action(api.payments.refunds.refundTicket, {
              ticketId: ticketIds[0]!,
            });
      expect(
        refundedInStripe + first.refundedAmount + rest.refundedAmount,
      ).toBe(10_001);
    },
  );
});

describe('resale seller refunds', () => {
  /** A sold listing whose seller is still owed $23.95 of a $50 order. */
  async function seedUnpaidSeller(t: T, state: 'pending' | 'failed') {
    const sellerId = await seedUser(t, 'unpaid-seller@example.com');
    const eventId = await seedEvent(t);
    const sellerOrderId = await t.mutation(api.testing.orders.seedPayment, {
      userId: sellerId,
      eventId,
      amount: 5000,
      quantity: 2,
      status: 'completed',
      tier: 'regular',
      stripePaymentIntentId: 'pi_unpaid_seller',
      trustSource: 'open_access',
    });
    await t.mutation(api.testing.orders.overrideOrder, {
      orderId: sellerOrderId,
      connectedAccountId: 'acct_resale_net',
    });
    const ticketId = await t.mutation(api.testing.tickets.seedTicket, {
      userId: sellerId,
      eventId,
      orderId: sellerOrderId,
      status: 'refunded',
      tier: 'regular',
    });
    const listingId = await t.mutation(api.testing.resale.seedResaleListing, {
      ticketId,
      eventId,
      sellerId,
      status: 'completed',
      sellerRefundAmountCents: 2_395,
      lostProcessingFeeCents: 88,
      sellerRefundState: state,
      sellerRefundAttempts: 1,
      sellerRefundLastError: state === 'failed' ? 'card network error' : null,
    });
    return {eventId, sellerOrderId, listingId};
  }

  const readRefundRows = (t: T, orderId: Id<'ticket_orders'>) =>
    t.run((ctx) =>
      ctx.db
        .query('order_financial_events')
        .withIndex('by_order_and_kind', (q) =>
          q.eq('orderId', orderId).eq('kind', 'payment_refunded'),
        )
        .collect(),
    );

  it('pays work queued before refunds were recorded, once, with its old key', async () => {
    const t = convexTest();
    const {eventId, sellerOrderId, listingId} = await seedUnpaidSeller(
      t,
      'pending',
    );
    const runOldJob = () =>
      t.action(internal.resale.listings.processSellerRefund, {
        sellerOrderId,
        sellerOrderStripePaymentIntentId: 'pi_unpaid_seller',
        listingId,
        eventId,
        refundAmountCents: 2_395,
        lostProcessingFeeCents: 88,
        idempotencyKey: `braket-rsrfd-${sellerOrderId}-${listingId}`,
      });
    await runOldJob();

    expect(await readSellerRefund(t, listingId)).toMatchObject({
      status: 'succeeded',
      idempotencyKey: `braket-rsrfd-${sellerOrderId}-${listingId}`,
      connectedAccountId: 'acct_resale_net',
    });
    expect(await readRefundRows(t, sellerOrderId)).toMatchObject([
      {
        amountCents: 2_395,
        connectedAccountId: 'acct_resale_net',
        note: 'resale_seller_refund_lost_fee:88',
      },
    ]);
  });

  it('adds the connected-account net to a refund row that was recorded without it', async () => {
    // Payout settlement only counts payment_refunded rows that carry
    // connectedAccountId + connectedAccountNetCents.
    const t = convexTest();
    const {eventId, sellerOrderId, listingId} = await seedUnpaidSeller(
      t,
      'pending',
    );
    await t.run((ctx) =>
      appendFinancialEvent(ctx.db, {
        orderId: sellerOrderId,
        eventId,
        kind: 'payment_refunded',
        amountCents: 2_395,
        stripeRefundId: 're_net_1',
      }),
    );
    await t.mutation(internal.resale.listings.ensureSellerRefundRequest, {
      sellerOrderId,
      listingId,
      refundAmountCents: 2_395,
      lostProcessingFeeCents: 88,
    });
    const request = await readSellerRefund(t, listingId);
    const report = () =>
      t.mutation(internal.orders.refund_requests.syncStripeRefunds, {
        orderId: sellerOrderId,
        refunds: [
          {
            stripeRefundId: 're_net_1',
            status: 'succeeded',
            createdAtSeconds: Math.floor(Date.now() / 1000),
            amountCents: 2_395,
            requestId: request._id,
            processorFeeCents: 30,
            connectedAccountNetCents: -2_365,
          },
        ],
      });
    await report();
    await report();

    const rows = await readRefundRows(t, sellerOrderId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      amountCents: 2_395,
      stripeRefundId: 're_net_1',
      connectedAccountId: 'acct_resale_net',
      connectedAccountNetCents: -2_365,
      processorFeeCents: 30,
    });
  });

  it('caps resale seller settlement by the remaining refundable amount', () => {
    // 3-for-$20 order ($6.67 per ticket rounded): 3rd resale only has 666 cents left.
    const roundingCapped = calculateResaleSellerSettlement(
      {amountCents: 2_000, quantity: 3, stripePaymentIntentId: 'pi_2'},
      undefined,
      0,
      {remainingRefundableCents: 666},
    );
    expect(roundingCapped.sellerPaidAmount).toBe(666);
    expect(roundingCapped.sellerRefundAmount).toBe(666);
  });

  it('lets an operator pay a seller whose refund failed, but only once', async () => {
    const t = convexTest();
    const {listingId} = await seedUnpaidSeller(t, 'failed');
    const retry = () =>
      t.mutation(internal.resale.listings.retryFailedSellerRefund, {listingId});
    await retry();

    const listing = await t.run((ctx) =>
      ctx.db.get('resale_listings', listingId),
    );
    expect(listing).toMatchObject({
      sellerRefundState: 'pending',
      sellerRefundLastError: null,
    });
    expect(await readSellerRefund(t, listingId)).toMatchObject({
      status: 'queued',
      amountCents: 2_395,
    });
    await expect(retry()).rejects.toThrow('not in failed state');
  });
});
