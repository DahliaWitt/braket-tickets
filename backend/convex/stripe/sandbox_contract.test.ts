import {beforeAll, describe, expect, it} from 'vitest';
import Stripe from 'stripe';
import {checkConnectedAccountStatus} from './_impl/accounts';

/**
 * Live Stripe sandbox contract tests. Skipped unless
 * `STRIPE_SANDBOX_CONTRACT_TESTS=true` so the default test suite stays
 * offline.
 *
 * The mocked-SDK unit tests in `connect_actions.test.ts` prove we call the
 * right methods with the right arguments. These tests cover the two Stripe
 * calls whose real behaviour mocks cannot prove: the manual payout schedule
 * write and the V2 account status read. Production does not pin a Stripe API
 * version, so an SDK upgrade changes it; these tests catch the drift.
 *
 * Both run against one pinned, fully onboarded sandbox account
 * (`STRIPE_SANDBOX_CONNECTED_ACCOUNT_ID`) and only read or idempotently
 * write it, so they create no Stripe objects and send no events to the
 * staging webhook endpoint.
 */

const runSandboxContracts =
  process.env['STRIPE_SANDBOX_CONTRACT_TESTS'] === 'true';
const describeSandbox = runSandboxContracts ? describe : describe.skip;

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return value;
}

describeSandbox('Stripe V2 sandbox contract tests', () => {
  let stripe: Stripe;
  let connectedAccountId: string;

  beforeAll(() => {
    const stripeSecretKey = requireEnv('STRIPE_SECRET_KEY');
    if (!stripeSecretKey.startsWith('sk_test_')) {
      throw new Error(
        'Sandbox contract tests require a test-mode key: STRIPE_SECRET_KEY must start with sk_test_.',
      );
    }
    stripe = new Stripe(stripeSecretKey);
    connectedAccountId = requireEnv('STRIPE_SANDBOX_CONNECTED_ACCOUNT_ID');
  });

  it('applies manual payout settings on the connected account', async () => {
    // Mirrors production `ensureManualPayoutSettings` — the settlement
    // ledger owns payout cadence, so a V2 account must accept the
    // manual interval. Idempotent: the assertion holds on reruns.
    await stripe.balanceSettings.update(
      {
        payments: {
          payouts: {schedule: {interval: 'manual'}},
        },
      },
      {stripeAccount: connectedAccountId},
    );

    const settings = await stripe.balanceSettings.retrieve(undefined, {
      stripeAccount: connectedAccountId,
    });
    expect(settings.payments?.payouts?.schedule?.interval).toBe('manual');
  });

  it('reads the onboarded account as complete through the V2 status read', async () => {
    // The production read behind `checkAccountStatus` and the V2 account
    // webhooks. The pinned account is fully onboarded, so a change in the
    // V2 response shape (for example `card_payments.status` moving) shows
    // up here as a wrong status instead of passing silently.
    const status = await checkConnectedAccountStatus(connectedAccountId);

    expect(status).toEqual({
      chargesEnabled: true,
      payoutsEnabled: true,
      userRequirementsClear: true,
      currentlyDue: [],
      onboardingStatus: 'complete',
    });
  });
});
