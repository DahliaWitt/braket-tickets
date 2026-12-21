import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import Stripe from 'stripe';
import {convexTest} from '../setup.testing';
import {api, internal} from '../_generated/api';

// Real Stripe SDK, so `parseEventNotification` checks real HMAC signatures.
// Only the two network reads behind `checkConnectedAccountStatus` are mocked.
const v2AccountsRetrieveMock = vi.hoisted(() => vi.fn());
const balanceSettingsRetrieveMock = vi.hoisted(() => vi.fn());

vi.mock('stripe', async (importOriginal) => {
  const {default: RealStripe} = await importOriginal<typeof import('stripe')>();
  class StripeWithMockedReads extends RealStripe {
    constructor(secretKey: string) {
      super(secretKey);
      this.v2.core.accounts.retrieve = v2AccountsRetrieveMock;
      this.balanceSettings.retrieve = balanceSettingsRetrieveMock;
    }
  }
  return {default: StripeWithMockedReads};
});

const SECRET = 'whsec_offline_v2_events';
const ACCOUNT_ID = 'acct_v2_events';

function notification(type: string): string {
  return JSON.stringify({
    id: 'evt_v2_offline',
    object: 'v2.core.event',
    type,
    created: new Date().toISOString(),
    related_object: {
      id: ACCOUNT_ID,
      type: 'v2.core.account',
      url: `/v2/core/accounts/${ACCOUNT_ID}`,
    },
  });
}

function sign(payload: string, secret = SECRET): string {
  return Stripe.webhooks.generateTestHeaderString({payload, secret});
}

describe('verifyAndProcessV2EventNotification', () => {
  const saved = {
    key: process.env['STRIPE_SECRET_KEY'],
    secret: process.env['STRIPE_WEBHOOK_SECRET_V2_EVENTS'],
  };

  beforeEach(() => {
    process.env['STRIPE_SECRET_KEY'] = 'sk_test_offline';
    process.env['STRIPE_WEBHOOK_SECRET_V2_EVENTS'] = SECRET;
    v2AccountsRetrieveMock.mockResolvedValue({
      id: ACCOUNT_ID,
      object: 'v2.core.account',
      configuration: {
        merchant: {capabilities: {card_payments: {status: 'active'}}},
      },
      requirements: {entries: []},
    });
    balanceSettingsRetrieveMock.mockResolvedValue({
      payments: {
        payouts: {schedule: {interval: 'manual'}, status: 'enabled'},
      },
    });
  });

  afterEach(() => {
    for (const [name, value] of [
      ['STRIPE_SECRET_KEY', saved.key],
      ['STRIPE_WEBHOOK_SECRET_V2_EVENTS', saved.secret],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    vi.clearAllMocks();
  });

  async function seedOrganizer(t: ReturnType<typeof convexTest>) {
    return t.mutation(api.testing.communities.seedOrganizer, {
      name: 'V2 Events Organizer',
      stripeConnectedAccountId: ACCOUNT_ID,
      stripeOnboardingStatus: 'not_started',
      stripeChargesEnabled: false,
      stripePayoutsEnabled: false,
    });
  }

  it('syncs the organizer row for a correctly signed account event', async () => {
    const t = convexTest();
    const organizerId = await seedOrganizer(t);
    const payload = notification('v2.core.account.updated');

    await t.action(
      internal.stripe.actions.verifyAndProcessV2EventNotification,
      {
        payload,
        signature: sign(payload),
      },
    );

    expect(v2AccountsRetrieveMock).toHaveBeenCalledWith(
      ACCOUNT_ID,
      expect.anything(),
    );
    const organizer = await t.run(async (ctx) =>
      ctx.db.get('organizers', organizerId),
    );
    expect(organizer?.stripeOnboardingStatus).toBe('complete');
    expect(organizer?.stripeChargesEnabled).toBe(true);
    expect(organizer?.stripePayoutsEnabled).toBe(true);
  });

  it('rejects a payload signed with a different secret', async () => {
    const t = convexTest();
    const organizerId = await seedOrganizer(t);
    const payload = notification('v2.core.account.updated');

    await expect(
      t.action(internal.stripe.actions.verifyAndProcessV2EventNotification, {
        payload,
        signature: sign(payload, 'whsec_someone_else'),
      }),
    ).rejects.toMatchObject({data: {code: 'WEBHOOK_SIGNATURE_INVALID'}});

    expect(v2AccountsRetrieveMock).not.toHaveBeenCalled();
    const organizer = await t.run(async (ctx) =>
      ctx.db.get('organizers', organizerId),
    );
    expect(organizer?.stripeOnboardingStatus).toBe('not_started');
  });

  it('ignores a correctly signed event that is not an account update', async () => {
    const t = convexTest();
    const organizerId = await seedOrganizer(t);
    const payload = notification('v2.core.account_person.created');

    await expect(
      t.action(internal.stripe.actions.verifyAndProcessV2EventNotification, {
        payload,
        signature: sign(payload),
      }),
    ).resolves.toBeNull();

    expect(v2AccountsRetrieveMock).not.toHaveBeenCalled();
    const organizer = await t.run(async (ctx) =>
      ctx.db.get('organizers', organizerId),
    );
    expect(organizer?.stripeOnboardingStatus).toBe('not_started');
  });
});
