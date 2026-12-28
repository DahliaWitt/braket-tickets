import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {api, internal} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import {convexTest, finishAllScheduledFunctions} from '../setup.testing';

const {updateSettings, createSession} = vi.hoisted(() => ({
  updateSettings: vi.fn(),
  createSession: vi.fn(),
}));
/** What Stripe holds back per account, in cents. */
const heldBack = new Map<string, number>();

vi.mock('stripe', () => ({
  default: class StripeMock {
    static errors = {};
    balanceSettings = {
      update: updateSettings,
      retrieve: async () => ({
        payments: {payouts: {status: 'enabled', schedule: {interval: 'daily'}}},
      }),
    };
    checkout = {sessions: {create: createSession}};
    v2 = {
      core: {
        accounts: {
          retrieve: async () => ({
            configuration: {
              merchant: {capabilities: {card_payments: {status: 'active'}}},
            },
            requirements: {entries: []},
          }),
        },
      },
    };
  },
}));

const settings = (usd: number | '', interval?: 'daily') => ({
  payments: {
    payouts: {
      minimum_balance_by_currency: {usd},
      ...(interval ? {schedule: {interval}} : {}),
    },
  },
});

describe('daily payouts with a resale minimum', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv('IS_TEST', 'false');
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_fake');
    heldBack.clear();
    createSession.mockReset();
    createSession.mockImplementation(async () => ({
      id: `cs_${createSession.mock.calls.length}`,
      client_secret: 'cs_secret',
      status: 'open',
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    }));
    updateSettings.mockReset();
    updateSettings.mockImplementation(
      async (
        params: ReturnType<typeof settings>,
        {stripeAccount}: {stripeAccount: string},
      ) => {
        const {usd} = params.payments.payouts.minimum_balance_by_currency;
        heldBack.set(stripeAccount, Number(usd));
        return params;
      },
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  function setUp() {
    const t = convexTest();
    return {
      t,
      seedOrganizer: (stripeConnectedAccountId?: string) =>
        t.mutation(api.testing.communities.seedOrganizer, {
          name: `Organizer ${stripeConnectedAccountId}`,
          status: 'published',
          ...(stripeConnectedAccountId
            ? {
                stripeConnectedAccountId,
                stripeOnboardingStatus: 'complete',
                stripeChargesEnabled: true,
                stripePayoutsEnabled: true,
              }
            : {}),
        }),
      seedEvent: (
        organizerId: Id<'organizers'>,
        event: {resaleEnabled: boolean; status?: 'draft'},
      ) =>
        t.mutation(api.testing.events.seedEvent, {
          title: 'Payout Event',
          price: 2500,
          totalTickets: 10,
          date: '2030-12-15',
          status: 'published',
          visibility: 'public',
          organizerId,
          ...event,
        }),
      /** Opens an order as a new buyer and returns its "pay" button. */
      openCheckout: async (eventId: Id<'events'>) => {
        const userId = await t.mutation(api.testing.users.createUserDirectly, {
          name: 'Buyer',
          email: `${crypto.randomUUID()}@example.com`,
        });
        const asBuyer = t.withIdentity({subject: userId});
        const {orderId} = await asBuyer.mutation(api.orders.core.open, {
          eventId,
          quantity: 1,
          tier: 'regular',
          totalAmount: 2500,
        });
        return () => asBuyer.action(api.orders.core.startCheckout, {orderId});
      },
    };
  }

  it('holds $200 back before the first checkout that allows resale, and only then', async () => {
    const {seedOrganizer, seedEvent, openCheckout} = setUp();
    const organizerId = await seedOrganizer('acct_checkout');
    const pay = await openCheckout(
      await seedEvent(organizerId, {resaleEnabled: false}),
    );
    await pay();
    expect(updateSettings).not.toHaveBeenCalled();
    expect(createSession).toHaveBeenCalledTimes(1);

    const resaleEventId = await seedEvent(organizerId, {resaleEnabled: true});
    // Stripe refusing the setting must not stop the sale. The next one retries.
    updateSettings.mockRejectedValueOnce(
      Object.assign(new Error('Refused'), {statusCode: 400}),
    );
    await (
      await openCheckout(resaleEventId)
    )();
    expect(createSession).toHaveBeenCalledTimes(2);
    expect(heldBack.has('acct_checkout')).toBe(false);

    createSession.mockImplementationOnce(async () => {
      expect(heldBack.get('acct_checkout')).toBe(20_000);
      return {id: 'cs_resale', client_secret: 'cs_secret', status: 'open'};
    });
    await (
      await openCheckout(resaleEventId)
    )();
    updateSettings.mockClear();
    await (
      await openCheckout(resaleEventId)
    )();
    expect(createSession).toHaveBeenCalledTimes(4);
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it('gives the $200 back once the last published resale event has ended', async () => {
    const {t, seedOrganizer, seedEvent, openCheckout} = setUp();
    const organizerId = await seedOrganizer('acct_release');
    const firstEventId = await seedEvent(organizerId, {resaleEnabled: true});
    const lastEventId = await seedEvent(organizerId, {resaleEnabled: true});
    // Neither of these needs the money.
    await seedEvent(organizerId, {resaleEnabled: false});
    await seedEvent(organizerId, {resaleEnabled: true, status: 'draft'});
    await t.action(internal.stripe.actions.startDailyPayouts, {organizerId});
    const end = (eventId: Id<'events'>) =>
      t.mutation(api.testing.events.overrideEventDates, {
        eventId,
        date: '2020-01-01T00:00:00.000Z',
      });
    const release = async () => {
      await t.mutation(internal.stripe.payouts.releaseResaleMinimums, {});
      await finishAllScheduledFunctions(t);
      return heldBack.get('acct_release');
    };

    expect(await release()).toBe(20_000);
    await end(firstEventId);
    expect(await release()).toBe(20_000);
    await end(lastEventId);
    expect(await release()).toBe(0);
    expect(updateSettings).toHaveBeenLastCalledWith(settings(''), {
      stripeAccount: 'acct_release',
    });

    const nextEventId = await seedEvent(organizerId, {resaleEnabled: true});
    await (
      await openCheckout(nextEventId)
    )();
    expect(heldBack.get('acct_release')).toBe(20_000);
  });

  it('switches every connected organizer in one call each when the deploy migration runs', async () => {
    const {t, seedOrganizer, seedEvent} = setUp();
    await seedOrganizer('acct_no_resale');
    await seedEvent(await seedOrganizer('acct_resale'), {resaleEnabled: true});
    const notConnectedId = await seedOrganizer();
    await t.mutation(internal.migrations.startDailyPayouts, {
      cursor: null,
      dryRun: false,
      batchSize: 100,
      oneBatchOnly: true,
    });
    await finishAllScheduledFunctions(t);
    await t.action(internal.stripe.actions.startDailyPayouts, {
      organizerId: notConnectedId,
    });

    expect(updateSettings).toHaveBeenCalledTimes(2);
    expect(updateSettings).toHaveBeenCalledWith(settings('', 'daily'), {
      stripeAccount: 'acct_no_resale',
    });
    expect(updateSettings).toHaveBeenCalledWith(settings(20_000, 'daily'), {
      stripeAccount: 'acct_resale',
    });
  });
});
