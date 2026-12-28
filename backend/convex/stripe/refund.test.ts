import {describe, expect, it, vi, beforeEach, afterEach} from 'vitest';
import {convexTest} from '../setup.testing';
import {api, internal} from '../_generated/api';

const {stripeCtor, refundsCreateMock, refundsListMock} = vi.hoisted(() => {
  const refundsCreateMock = vi.fn();
  const refundsListMock = vi.fn();
  return {
    refundsCreateMock,
    refundsListMock,
    stripeCtor: vi.fn(function StripeMock() {
      return {refunds: {create: refundsCreateMock, list: refundsListMock}};
    }),
  };
});

vi.mock('stripe', () => ({
  default: stripeCtor,
}));

describe('submitting a refund to Stripe', () => {
  beforeEach(() => {
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_123');
    refundsCreateMock.mockReset();
    refundsListMock.mockReset();
    refundsListMock.mockResolvedValue({data: [], has_more: false});
    refundsCreateMock.mockImplementation((params: {amount: number}) => ({
      id: 're_test_123',
      status: 'succeeded',
      amount: params.amount,
      metadata: {},
      balance_transaction: {
        amount: -params.amount,
        net: -2450,
        fee_details: [
          {type: 'stripe_fee', amount: 0},
          {type: 'application_fee', amount: -50},
        ],
      },
    }));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** A paid order for two $25.00 tickets, and an admin who can refund it. */
  async function seedPaidOrder(connectedAccountId?: string) {
    const t = convexTest();
    vi.stubEnv('IS_TEST', 'true');
    const adminId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Admin',
      email: 'admin@example.com',
      isRootAdmin: true,
    });
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      connectedAccountId
        ? {
            name: 'Refund Organizer',
            status: 'published',
            stripeConnectedAccountId: connectedAccountId,
          }
        : {
            name: 'Refund Organizer',
            status: 'published',
            isPlatformOrganizer: true,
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
    });
    const asAdmin = t.withIdentity({subject: adminId});
    const {orderId} = await asAdmin.mutation(api.orders.core.open, {
      eventId,
      quantity: 2,
      tier: 'regular',
      totalAmount: 5000,
    });
    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId,
      stripePaymentIntentId: 'pi_ticket_refund',
      stripeChargeId: 'ch_ticket_refund',
      note: 'initial_payment',
    });
    const tickets = await t.run((ctx) =>
      ctx.db
        .query('tickets')
        .withIndex('by_order', (q) => q.eq('orderId', orderId))
        .take(10),
    );
    // Outside test mode the refund reaches the (mocked) Stripe client.
    vi.stubEnv('IS_TEST', undefined);
    return {t, asAdmin, orderId, ticketIds: tickets.map((x) => x._id)};
  }

  it('sends a platform refund with its own key, request and ticket', async () => {
    const {t, asAdmin, orderId, ticketIds} = await seedPaidOrder();
    await asAdmin.action(api.payments.refunds.refundTicket, {
      ticketId: ticketIds[1]!,
    });

    const request = await t.run((ctx) =>
      ctx.db
        .query('refund_requests')
        .withIndex('by_orderId', (q) => q.eq('orderId', orderId))
        .unique(),
    );
    expect(refundsCreateMock).toHaveBeenCalledTimes(1);
    // Exact params: a platform refund must not send reverse_transfer or
    // refund_application_fee.
    expect(refundsCreateMock).toHaveBeenCalledWith(
      {
        payment_intent: 'pi_ticket_refund',
        amount: 2500,
        reason: 'requested_by_customer',
        expand: ['balance_transaction', 'failure_balance_transaction'],
        metadata: {
          braketRefundRequestId: request!._id,
          braketTicketIds: ticketIds[1],
        },
      },
      {idempotencyKey: `refund:${request!._id}`},
    );
  });

  it('refunds a direct charge on its own account, gives back the fee and records the net', async () => {
    const {t, asAdmin, orderId, ticketIds} =
      await seedPaidOrder('acct_connect_456');
    await asAdmin.action(api.payments.refunds.refundTicket, {
      ticketId: ticketIds[0]!,
    });

    const [params, options] = refundsCreateMock.mock.calls[0]!;
    expect(params).toMatchObject({refund_application_fee: true});
    // A direct charge has no transfer to reverse.
    expect(params).not.toHaveProperty('reverse_transfer');
    expect(options).toMatchObject({stripeAccount: 'acct_connect_456'});
    const ledgerRow = await t.run((ctx) =>
      ctx.db
        .query('order_financial_events')
        .withIndex('by_order_and_kind', (q) =>
          q.eq('orderId', orderId).eq('kind', 'payment_refunded'),
        )
        .unique(),
    );
    expect(ledgerRow).toMatchObject({
      stripeRefundId: 're_test_123',
      processorFeeCents: 0,
      platformFeeCents: -50,
      connectedAccountNetCents: -2450,
    });
  });
});
