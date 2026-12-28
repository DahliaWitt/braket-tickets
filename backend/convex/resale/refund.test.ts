import {describe, expect, it} from 'vitest';
import {api, internal} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import {convexTest} from '../setup.testing';
import {
  handleSellerRefundCompletionState,
  markSellerOrderRefundedState,
  reconcileCompletedSellerRefundState,
  retryFailedSellerRefundState,
} from '../lib/resale/settlement';
import {calculateResaleSellerSettlement} from '../lib/resale/helpers';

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
  const payOutSeller = async (listingId: Id<'resale_listings'>) =>
    await t.run(async (ctx) => {
      const listing = (await ctx.db.get('resale_listings', listingId))!;
      await handleSellerRefundCompletionState(ctx, {
        context: {
          sellerOrderId: orderId,
          listingId,
          eventId,
          refundAmountCents: listing.sellerRefundAmountCents!,
          lostProcessingFeeCents: listing.lostProcessingFeeCents!,
          idempotencyKey: 'ticket-share-payout',
          retryCount: 0,
        },
        result: {
          kind: 'success',
          returnValue: {stripeRefundId: 're_ticket_share_payout'},
        },
      });
      return {
        paid: listing.sellerRefundAmountCents!,
        feeKept: listing.resaleFeeCents!,
      };
    });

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
  it('returns the Stripe refund id from seller refund work', async () => {
    const t = convexTest();
    const originalIsTest = process.env['IS_TEST'];
    process.env['IS_TEST'] = 'true';

    try {
      const sellerId = await seedUser(t, 'seller-refund-id@example.com');
      const eventId = await seedEvent(t);
      const sellerOrderId = await t.mutation(api.testing.orders.seedPayment, {
        userId: sellerId,
        eventId,
        amount: 5000,
        quantity: 2,
        status: 'completed',
        tier: 'regular',
        stripePaymentIntentId: 'pi_seller_refund_id',
        trustSource: 'open_access',
      });
      const sellerTicketId = await t.mutation(api.testing.tickets.seedTicket, {
        userId: sellerId,
        eventId,
        orderId: sellerOrderId,
        status: 'valid',
        tier: 'regular',
      });
      const listingId = await t.mutation(api.testing.resale.seedResaleListing, {
        eventId,
        sellerId,
        ticketId: sellerTicketId,
        status: 'listed',
      });

      const result = await t.action(
        internal.resale.listings.processSellerRefund,
        {
          sellerOrderId,
          sellerOrderStripePaymentIntentId: 'pi_seller_refund_id',
          listingId,
          eventId,
          refundAmountCents: 2395,
          lostProcessingFeeCents: 88,
          idempotencyKey: 'seller-refund-id-test',
        },
      );

      expect(result).toMatchObject({
        stripeRefundId: expect.stringMatching(/^re_mock_/),
      });
    } finally {
      if (originalIsTest === undefined) {
        delete process.env['IS_TEST'];
      } else {
        process.env['IS_TEST'] = originalIsTest;
      }
    }
  });

  it('records the seller refund in the ledger with connected-account net', async () => {
    // The payout settlement only counts payment_refunded rows that carry
    // connectedAccountId + connectedAccountNetCents. The raw insert this
    // path used to make produced rows settlement could never see, which
    // overcounted the seller's payable and tripped the payout trust gate.
    const t = convexTest();
    const sellerId = await seedUser(t, 'seller-refund-net@example.com');
    const eventId = await seedEvent(t);
    const sellerOrderId = await t.mutation(api.testing.orders.seedPayment, {
      userId: sellerId,
      eventId,
      amount: 5000,
      quantity: 2,
      status: 'completed',
      tier: 'regular',
      stripePaymentIntentId: 'pi_seller_refund_net',
      trustSource: 'open_access',
    });
    await t.run(async (ctx) => {
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Test seed: snapshot the connected account onto the order as checkout does.
      await ctx.db.patch('ticket_orders', sellerOrderId, {
        connectedAccountId: 'acct_resale_net',
      });
    });

    const markRefunded = async () =>
      t.run(async (ctx) =>
        markSellerOrderRefundedState(ctx, {
          orderId: sellerOrderId,
          refundedAmountCents: 2_395,
          lostProcessingFeeCents: 88,
          stripeRefundId: 're_net_1',
          processorFeeCents: 30,
          connectedAccountNetCents: -2_365,
        }),
      );
    await markRefunded();

    const rows = await t.run(async (ctx) =>
      ctx.db
        .query('order_financial_events')
        .withIndex('by_order_and_kind', (q) =>
          q.eq('orderId', sellerOrderId).eq('kind', 'payment_refunded'),
        )
        .collect(),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      amountCents: 2_395,
      stripeRefundId: 're_net_1',
      connectedAccountId: 'acct_resale_net',
      connectedAccountNetCents: -2_365,
      processorFeeCents: 30,
      note: 'resale_seller_refund_lost_fee:88',
    });

    // Redelivery/retry is a no-op on the same stripeRefundId.
    await markRefunded();
    const after = await t.run(async (ctx) =>
      ctx.db
        .query('order_financial_events')
        .withIndex('by_order_and_kind', (q) =>
          q.eq('orderId', sellerOrderId).eq('kind', 'payment_refunded'),
        )
        .collect(),
    );
    expect(after).toHaveLength(1);
  });

  it('enriches an existing bare payment_refunded row in place', async () => {
    // Legacy raw-insert rows (and webhook-first orderings) can leave a
    // payment_refunded row without net/account fields. A later
    // markSellerOrderRefundedState for the same stripeRefundId must patch
    // that row in place — never insert a duplicate.
    const t = convexTest();
    const sellerId = await seedUser(t, 'seller-refund-enrich@example.com');
    const eventId = await seedEvent(t);
    const sellerOrderId = await t.mutation(api.testing.orders.seedPayment, {
      userId: sellerId,
      eventId,
      amount: 5000,
      quantity: 2,
      status: 'completed',
      tier: 'regular',
      stripePaymentIntentId: 'pi_seller_refund_enrich',
      trustSource: 'open_access',
    });
    await t.run(async (ctx) => {
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Test seed: snapshot the connected account onto the order as checkout does.
      await ctx.db.patch('ticket_orders', sellerOrderId, {
        connectedAccountId: 'acct_resale_enrich',
      });
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Test seed: legacy bare refund row written by the pre-fix raw insert.
      await ctx.db.insert('order_financial_events', {
        orderId: sellerOrderId,
        eventId,
        currency: 'USD',
        kind: 'payment_refunded',
        amountCents: 2_395,
        stripeRefundId: 're_enrich_1',
        occurredAt: Date.now(),
      });
    });

    await t.run(async (ctx) =>
      markSellerOrderRefundedState(ctx, {
        orderId: sellerOrderId,
        refundedAmountCents: 2_395,
        lostProcessingFeeCents: 88,
        stripeRefundId: 're_enrich_1',
        processorFeeCents: 30,
        connectedAccountNetCents: -2_365,
      }),
    );

    const rows = await t.run(async (ctx) =>
      ctx.db
        .query('order_financial_events')
        .withIndex('by_order_and_kind', (q) =>
          q.eq('orderId', sellerOrderId).eq('kind', 'payment_refunded'),
        )
        .collect(),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      amountCents: 2_395,
      stripeRefundId: 're_enrich_1',
      connectedAccountId: 'acct_resale_enrich',
      connectedAccountNetCents: -2_365,
      processorFeeCents: 30,
      note: 'resale_seller_refund_lost_fee:88',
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

  it('marks permanent Stripe refund errors as failed instead of retrying forever', async () => {
    const t = convexTest();
    const sellerId = await seedUser(t, 'seller-perm-err@example.com');
    const eventId = await seedEvent(t);
    const sellerOrderId = await t.mutation(api.testing.orders.seedPayment, {
      userId: sellerId,
      eventId,
      amount: 2500,
      quantity: 1,
      status: 'completed',
      tier: 'regular',
      stripePaymentIntentId: 'pi_perm_err',
      trustSource: 'open_access',
    });
    const ticketId = await t.mutation(api.testing.tickets.seedTicket, {
      userId: sellerId,
      eventId,
      orderId: sellerOrderId,
      status: 'refunded',
      tier: 'regular',
      trustSource: 'open_access',
    });
    const listingId = await t.mutation(api.testing.resale.seedResaleListing, {
      ticketId,
      eventId,
      sellerId,
      status: 'completed',
    });
    await t.run(async (ctx) => {
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Test seed: set listing into retrying refund state.
      await ctx.db.patch('resale_listings', listingId, {
        sellerRefundState: 'retrying',
        sellerRefundAttempts: 1,
      });
    });

    await t.run(async (ctx) =>
      handleSellerRefundCompletionState(ctx, {
        context: {
          listingId,
          sellerOrderId,
          eventId,
          idempotencyKey: `resale_seller_refund_${listingId}`,
          refundAmountCents: 2500,
          lostProcessingFeeCents: 0,
          retryCount: 1,
        },
        result: {
          kind: 'failed',
          error:
            'Refund amount exceeds remaining charge amount (amount_greater_than_remaining)',
        },
      }),
    );

    const updated = await t.run(async (ctx) =>
      ctx.db.get('resale_listings', listingId),
    );
    expect(updated?.sellerRefundState).toBe('failed');

    // Operator recovery mutation resets failed payout state and re-enqueues it.
    await t.run(async (ctx) => {
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Test seed: record seller refund amount on completed listing.
      await ctx.db.patch('resale_listings', listingId, {
        sellerRefundAmountCents: 2500,
      });
    });
    await t.run(async (ctx) => retryFailedSellerRefundState(ctx, {listingId}));
    const recovered = await t.run(async (ctx) =>
      ctx.db.get('resale_listings', listingId),
    );
    expect(recovered?.sellerRefundState).toBe('pending');
    expect(recovered?.sellerRefundAttempts).toBe(0);
    expect(recovered?.sellerRefundLastError).toBeNull();

    // Non-failed listings cannot be re-enqueued.
    await expect(
      t.run(async (ctx) => retryFailedSellerRefundState(ctx, {listingId})),
    ).rejects.toThrow('not in failed state');

    // Reconcile-only recovery completes both the ledger and listing state
    // when Stripe already issued the refund.
    await t.run(async (ctx) => {
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Test seed: move listing back to failed state to test reconciliation.
      await ctx.db.patch('resale_listings', listingId, {
        sellerRefundState: 'failed',
      });
    });
    await t.run(async (ctx) =>
      reconcileCompletedSellerRefundState(ctx, {
        listingId,
        stripeRefundId: 're_reconcile_1',
      }),
    );
    const reconciled = await t.run(async (ctx) =>
      ctx.db.get('resale_listings', listingId),
    );
    expect(reconciled?.sellerRefundState).toBe('completed');
    const ledgerRows = await t.run(async (ctx) =>
      ctx.db
        .query('order_financial_events')
        .withIndex('by_order', (q) => q.eq('orderId', sellerOrderId))
        .collect(),
    );
    expect(
      ledgerRows.some(
        (row) =>
          row.kind === 'payment_refunded' &&
          row.stripeRefundId === 're_reconcile_1',
      ),
    ).toBe(true);
  });
});
