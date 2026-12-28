import migrationsTest from '@convex-dev/migrations/test';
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
/** What Stripe held back each time a buyer could start to pay. */
const heldAtCheckout: number[] = [];
type RequestOptions = {stripeAccount: string};

vi.mock('stripe', () => ({
  default: class StripeMock {
    static errors = {};
    balanceSettings = {
      update: updateSettings,
      retrieve: async (_params: undefined, options: RequestOptions) => {
        const usd = heldBack.get(options.stripeAccount);
        return {
          payments: {
            payouts: {
              status: 'enabled',
              schedule: {interval: 'daily'},
              minimum_balance_by_currency: usd ? {usd} : null,
            },
          },
        };
      },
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
const forAccount = (stripeAccount: string) =>
  expect.objectContaining({stripeAccount});
const applySettings = async (
  params: ReturnType<typeof settings>,
  {stripeAccount}: RequestOptions,
) => {
  const {usd} = params.payments.payouts.minimum_balance_by_currency;
  heldBack.set(stripeAccount, Number(usd));
  return params;
};

describe('daily payouts with a resale minimum', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv('IS_TEST', 'false');
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_fake');
    heldBack.clear();
    heldAtCheckout.length = 0;
    createSession.mockReset();
    createSession.mockImplementation(
      async (_params: unknown, {stripeAccount}: RequestOptions) => {
        heldAtCheckout.push(heldBack.get(stripeAccount) ?? 0);
        return {
          id: `cs_${createSession.mock.calls.length}`,
          client_secret: 'cs_secret',
          status: 'open',
          expires_at: Math.floor(Date.now() / 1000) + 3600,
        };
      },
    );
    updateSettings.mockReset();
    updateSettings.mockImplementation(applySettings);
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
      end: (eventId: Id<'events'>) =>
        t.mutation(api.testing.events.overrideEventDates, {
          eventId,
          date: '2020-01-01T00:00:00.000Z',
        }),
      runHourlyRelease: async () => {
        await t.mutation(internal.stripe.payouts.releaseResaleMinimums, {});
        await finishAllScheduledFunctions(t);
      },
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

  it('has Stripe hold $200 before a buyer can pay for an event with resale, and asks only when it does not', async () => {
    const {seedOrganizer, seedEvent, openCheckout} = setUp();
    const organizerId = await seedOrganizer('acct_checkout');
    const plainEventId = await seedEvent(organizerId, {resaleEnabled: false});
    const resaleEventId = await seedEvent(organizerId, {resaleEnabled: true});
    const checkOut = async (eventId: Id<'events'>) => {
      const pay = await openCheckout(eventId);
      await pay();
    };

    await checkOut(plainEventId);
    expect(updateSettings).not.toHaveBeenCalled();

    // Stripe refusing the setting must not stop the sale. The next one retries.
    updateSettings.mockRejectedValueOnce(
      Object.assign(new Error('Refused'), {statusCode: 400}),
    );
    await checkOut(resaleEventId);
    await checkOut(resaleEventId);
    expect(updateSettings).toHaveBeenCalledTimes(2);

    // Stripe holds it now, so there is nothing to ask.
    await checkOut(resaleEventId);
    expect(updateSettings).toHaveBeenCalledTimes(2);

    // Someone changed it at Stripe, and our own record still says it is held.
    for (const changedCents of [0, 50_000]) {
      heldBack.set('acct_checkout', changedCents);
      await checkOut(resaleEventId);
    }
    expect(heldAtCheckout).toEqual([0, 0, 20_000, 20_000, 20_000, 20_000]);
  });

  it('gives the $200 back once the last published resale event has ended, even if Stripe drops a request', async () => {
    const {t, seedOrganizer, seedEvent, end, openCheckout, runHourlyRelease} =
      setUp();
    const organizerId = await seedOrganizer('acct_release');
    const firstEventId = await seedEvent(organizerId, {resaleEnabled: true});
    const lastEventId = await seedEvent(organizerId, {resaleEnabled: true});
    // Neither of these needs the money.
    await seedEvent(organizerId, {resaleEnabled: false});
    await seedEvent(organizerId, {resaleEnabled: true, status: 'draft'});
    // Stripe holds the money, but its answer is lost.
    updateSettings.mockImplementationOnce(async () => {
      heldBack.set('acct_release', 20_000);
      throw new Error('Request timed out');
    });
    await (
      await openCheckout(firstEventId)
    )();
    const release = async () => {
      await runHourlyRelease();
      return heldBack.get('acct_release');
    };

    expect(await release()).toBe(20_000);
    await end(firstEventId);
    expect(await release()).toBe(20_000);
    await end(lastEventId);
    // Stripe is down until this run has used up its retries.
    updateSettings.mockRejectedValue(new Error('Stripe is down'));
    expect(await release()).toBe(20_000);
    await vi.advanceTimersByTimeAsync(10_000);
    await finishAllScheduledFunctions(t);
    updateSettings.mockImplementation(applySettings);
    expect(await release()).toBe(0);
    expect(updateSettings).toHaveBeenLastCalledWith(
      settings(''),
      forAccount('acct_release'),
    );

    // Stripe holds it although our record says it was released.
    heldBack.set('acct_release', 20_000);
    const nextEventId = await seedEvent(organizerId, {resaleEnabled: true});
    await (
      await openCheckout(nextEventId)
    )();
    expect(await release()).toBe(20_000);
    await end(nextEventId);
    expect(await release()).toBe(0);
  });

  it('gives the $200 back after the next resale event if it was held again while Stripe was slow to confirm a release', async () => {
    const {seedOrganizer, seedEvent, end, openCheckout, runHourlyRelease} =
      setUp();
    const organizerId = await seedOrganizer('acct_overlap');
    const sellTicketForNewEvent = async () => {
      const eventId = await seedEvent(organizerId, {resaleEnabled: true});
      const pay = await openCheckout(eventId);
      await pay();
      return eventId;
    };
    await end(await sellTicketForNewEvent());

    let nextEventId: Id<'events'> | undefined;
    updateSettings.mockImplementationOnce(
      async (...request: Parameters<typeof applySettings>) => {
        const answer = await applySettings(...request);
        nextEventId = await sellTicketForNewEvent();
        return answer;
      },
    );
    await runHourlyRelease();
    expect(heldBack.get('acct_overlap')).toBe(20_000);

    await end(nextEventId!);
    await runHourlyRelease();
    expect(heldBack.get('acct_overlap')).toBe(0);
  });

  it('keeps a community until Stripe has given its $200 back', async () => {
    const {t, seedOrganizer, seedEvent, runHourlyRelease} = setUp();
    const organizerId = await seedOrganizer('acct_deleted');
    const eventId = await seedEvent(organizerId, {resaleEnabled: true});
    await t.action(internal.stripe.actions.startDailyPayouts, {organizerId});
    const adminId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Admin',
      email: 'admin@example.com',
      isRootAdmin: true,
    });
    const asAdmin = t.withIdentity({subject: adminId});
    await asAdmin.mutation(api.events.management.remove, {id: eventId});
    const removeCommunity = () =>
      asAdmin.mutation(api.communities.profile.remove, {id: organizerId});

    await expect(removeCommunity()).rejects.toThrow();
    await runHourlyRelease();
    expect(heldBack.get('acct_deleted')).toBe(0);
    await removeCommunity();
    expect(
      await t.run((ctx) => ctx.db.get('organizers', organizerId)),
    ).toBeNull();
  });

  it('switches every connected organizer in one call each, on the first deploy only', async () => {
    const {t, seedOrganizer, seedEvent} = setUp();
    migrationsTest.register(t);
    await seedOrganizer('acct_no_resale');
    await seedEvent(await seedOrganizer('acct_resale'), {resaleEnabled: true});
    await seedOrganizer();
    for (let deploy = 1; deploy <= 2; deploy++) {
      await t.mutation(internal.migrations.runPostDeployMigrations, {});
      await finishAllScheduledFunctions(t);
    }

    expect(updateSettings).toHaveBeenCalledTimes(2);
    expect(updateSettings).toHaveBeenCalledWith(
      settings('', 'daily'),
      forAccount('acct_no_resale'),
    );
    expect(updateSettings).toHaveBeenCalledWith(
      settings(20_000, 'daily'),
      forAccount('acct_resale'),
    );
  });
});
