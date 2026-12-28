import {beforeAll, describe, expect, it} from 'vitest';
import Stripe from 'stripe';
import {checkConnectedAccountStatus} from './_impl/accounts';
import {
  closeCheckoutSession,
  createDirectChargeCheckoutSession,
  createPlatformCheckoutSession,
} from './_impl/checkout';
import {
  SANDBOX_EXPIRED_CHECKOUT_SESSION_FIXTURE,
  SANDBOX_EXPIRE_NON_OPEN_ERROR_FIXTURE,
  SANDBOX_MISSING_SESSION_ERROR_FIXTURE,
  SANDBOX_OPEN_CHECKOUT_SESSION_FIXTURE,
  SANDBOX_STALE_EXPIRES_AT_ERROR_FIXTURE,
} from './_impl/sandbox_checkout_fixtures';

/**
 * Live Stripe sandbox contract tests. Skipped unless
 * `STRIPE_SANDBOX_CONTRACT_TESTS=true` so the default test suite stays
 * offline.
 *
 * Tests use the configured sandbox account and the platform. They set
 * daily payouts and create and expire unpaid embedded Checkout Sessions.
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

  it('accepts daily payouts with a $200 minimum in one call, and clears it', async () => {
    const options = {stripeAccount: connectedAccountId};
    const setMinimum = (usd: number | '') =>
      stripe.balanceSettings.update(
        {
          payments: {
            payouts: {
              schedule: {interval: 'daily'},
              minimum_balance_by_currency: {usd},
            },
          },
        },
        options,
      );
    await setMinimum(20_000);
    const held = await stripe.balanceSettings.retrieve(undefined, options);
    expect(held.payments.payouts).toMatchObject({
      schedule: {interval: 'daily'},
      minimum_balance_by_currency: {usd: 20_000},
    });

    await setMinimum('');
    const released = await stripe.balanceSettings.retrieve(undefined, options);
    expect(released.payments.payouts?.minimum_balance_by_currency).toBeNull();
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
      holdsResaleMinimum: false,
    });
  });

  it('deduplicates direct-charge Checkout Session creation on frozen params, reuses open session, and enforces expire semantics', async () => {
    const uniqueOrderId = `sandbox_order_dc_${Date.now()}`;
    const expiresAtMs = Date.now() + 35 * 60 * 1000;
    const frozenArgs = {
      connectedAccountId,
      orderId: uniqueOrderId,
      amountCents: 2500,
      quantity: 1,
      checkoutTheme: 'light' as const,
      eventName: 'Sandbox Contract Event',
      ticketDescription: 'Regular ticket',
      expiresAtMs,
      metadata: {
        orderId: uniqueOrderId,
        kind: 'primary',
        eventId: 'sandbox_event_dc',
      },
    };

    // Identical frozen params reuse the exact same Stripe idempotency key and
    // return the exact same Checkout Session without creating a duplicate.
    let createdSessionId: string | null = null;
    let sessionExpired = false;
    try {
      const first = await createDirectChargeCheckoutSession(frozenArgs);
      createdSessionId = first.checkoutSessionId;
      const second = await createDirectChargeCheckoutSession(frozenArgs);
      expect(second.checkoutSessionId).toBe(first.checkoutSessionId);
      expect(second.clientSecret).toBe(first.clientSecret);

      // Retrieving the open session on the connected account returns an open
      // session with a reusable client_secret regardless of requested theme.
      const retrievedOpen = await stripe.checkout.sessions.retrieve(
        first.checkoutSessionId,
        {},
        {stripeAccount: connectedAccountId},
      );
      expect(retrievedOpen.status).toBe(
        SANDBOX_OPEN_CHECKOUT_SESSION_FIXTURE.status,
      );
      expect(retrievedOpen.payment_status).toBe(
        SANDBOX_OPEN_CHECKOUT_SESSION_FIXTURE.payment_status,
      );
      expect(retrievedOpen.client_secret).toBe(first.clientSecret);
      expect(retrievedOpen.ui_mode).toBe(
        SANDBOX_OPEN_CHECKOUT_SESSION_FIXTURE.ui_mode,
      );

      // Retrieving the connected-account session without {stripeAccount} fails
      // with 404 resource_missing (proving why order.connectedAccountId matters).
      let wrongAccountError: unknown;
      try {
        await stripe.checkout.sessions.retrieve(first.checkoutSessionId);
      } catch (err) {
        wrongAccountError = err;
      }
      expect(wrongAccountError).toMatchObject({
        type: SANDBOX_MISSING_SESSION_ERROR_FIXTURE.type,
        statusCode: SANDBOX_MISSING_SESSION_ERROR_FIXTURE.statusCode,
        code: SANDBOX_MISSING_SESSION_ERROR_FIXTURE.code,
      });

      // Expiring the open session transitions it to expired immediately.
      const expired = await closeCheckoutSession({
        checkoutSessionId: first.checkoutSessionId,
        connectedAccountId,
      });
      sessionExpired = true;
      const replay = await closeCheckoutSession({
        checkoutSessionId: first.checkoutSessionId,
        connectedAccountId,
      });
      expect(replay.id).toBe(first.checkoutSessionId);
      expect(replay.status).toBe('expired');
      expect(expired.status).toBe(
        SANDBOX_EXPIRED_CHECKOUT_SESSION_FIXTURE.status,
      );
      expect(expired.payment_status).toBe(
        SANDBOX_EXPIRED_CHECKOUT_SESSION_FIXTURE.payment_status,
      );
      expect(expired.client_secret).toBe(
        SANDBOX_EXPIRED_CHECKOUT_SESSION_FIXTURE.client_secret,
      );

      // Expiring an already-expired session returns StripeInvalidRequestError 400.
      let secondExpireError: unknown;
      try {
        await stripe.checkout.sessions.expire(
          first.checkoutSessionId,
          {},
          {stripeAccount: connectedAccountId},
        );
      } catch (err) {
        secondExpireError = err;
      }
      expect(secondExpireError).toMatchObject({
        type: SANDBOX_EXPIRE_NON_OPEN_ERROR_FIXTURE.type,
        statusCode: SANDBOX_EXPIRE_NON_OPEN_ERROR_FIXTURE.statusCode,
      });
    } finally {
      if (createdSessionId && !sessionExpired) {
        try {
          await stripe.checkout.sessions.expire(
            createdSessionId,
            {},
            {stripeAccount: connectedAccountId},
          );
        } catch {
          // Best-effort cleanup so failed runs do not leave open sessions.
        }
      }
    }
  });

  it('deduplicates platform Checkout Session creation and expires cleanly', async () => {
    const uniqueOrderId = `sandbox_order_plat_${Date.now()}`;
    const expiresAtMs = Date.now() + 35 * 60 * 1000;
    const frozenArgs = {
      orderId: uniqueOrderId,
      amountCents: 1500,
      quantity: 2,
      checkoutTheme: 'dark' as const,
      eventName: 'Sandbox Platform Event',
      ticketDescription: 'Supporter ticket',
      expiresAtMs,
      metadata: {
        orderId: uniqueOrderId,
        kind: 'primary',
        eventId: 'sandbox_event_plat',
      },
    };

    // An expires_at inside Stripe's 30-minute minimum is rejected with 400
    // without creating a session (relied on by stale-request recovery).
    let staleExpiryError: unknown;
    try {
      await createPlatformCheckoutSession({
        ...frozenArgs,
        orderId: `${uniqueOrderId}_stale`,
        expiresAtMs: Date.now() + 20 * 60 * 1000,
      });
    } catch (err) {
      staleExpiryError = err;
    }
    expect(staleExpiryError).toMatchObject({
      type: SANDBOX_STALE_EXPIRES_AT_ERROR_FIXTURE.type,
      statusCode: SANDBOX_STALE_EXPIRES_AT_ERROR_FIXTURE.statusCode,
    });
    expect(
      staleExpiryError instanceof Error ? staleExpiryError.message : '',
    ).toMatch(/expires_at.*30 minutes/i);

    let createdSessionId: string | null = null;
    let sessionExpired = false;
    try {
      const first = await createPlatformCheckoutSession(frozenArgs);
      createdSessionId = first.checkoutSessionId;
      const second = await createPlatformCheckoutSession(frozenArgs);
      expect(second.checkoutSessionId).toBe(first.checkoutSessionId);
      expect(second.clientSecret).toBe(first.clientSecret);

      const expired = await closeCheckoutSession({
        checkoutSessionId: first.checkoutSessionId,
        connectedAccountId: undefined,
      });
      sessionExpired = true;
      expect(expired.status).toBe('expired');
      expect(expired.payment_status).toBe('unpaid');
    } finally {
      if (createdSessionId && !sessionExpired) {
        try {
          await stripe.checkout.sessions.expire(createdSessionId);
        } catch {
          // Best-effort cleanup so failed runs do not leave open sessions.
        }
      }
    }
  });
});
