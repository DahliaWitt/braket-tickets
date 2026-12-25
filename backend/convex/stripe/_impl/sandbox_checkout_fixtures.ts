/**
 * Sanitized Stripe Checkout Session payloads and error shapes captured from
 * `pnpm test:convex:sandbox` against the approved Stripe sandbox (API version
 * pinned by the installed `stripe` SDK; all real IDs, secrets, and personal
 * data replaced with synthetic placeholders).
 *
 * Reused by offline unit tests so mocked Stripe responses stay locked to real
 * sandbox behavior (`sandbox_contract.test.ts` verifies the shape live).
 */

export const SANDBOX_OPEN_CHECKOUT_SESSION_FIXTURE = {
  id: 'cs_test_fixture_open',
  object: 'checkout.session' as const,
  mode: 'payment' as const,
  ui_mode: 'embedded_page' as const,
  status: 'open' as const,
  payment_status: 'unpaid' as const,
  currency: 'usd',
  amount_total: 2500,
  amount_subtotal: 2500,
  client_secret: 'cs_test_fixture_open_secret_sanitized',
  expires_at: 1_900_000_000,
  livemode: false,
  branding_settings: {
    background_color: '#fafafa',
    border_style: 'rectangular',
    button_color: '#da0b62',
    display_name: 'braket.gay',
    font_family: 'inconsolata',
    icon: null,
    logo: null,
  },
  metadata: {
    checkoutBrandingVersion: 'embedded-pulp-v2:light',
    eventId: 'evt_fixture',
    kind: 'primary',
    orderId: 'order_fixture',
  },
} as const;

// Expanded fields from paid platform and Connect browser checkouts on
// 2026-12-25. The tests provide their own amounts and order metadata.
export const SANDBOX_PAID_CHECKOUT_FIELDS = {
  status: 'complete',
  payment_status: 'paid',
  client_secret: null,
  payment_intent: {
    id: 'pi_paid',
    status: 'succeeded',
    latest_charge: {id: 'ch_paid', status: 'succeeded'},
  },
} as const;

export const SANDBOX_EXPIRED_CHECKOUT_SESSION_FIXTURE = {
  ...SANDBOX_OPEN_CHECKOUT_SESSION_FIXTURE,
  id: 'cs_test_fixture_expired',
  status: 'expired' as const,
  client_secret: null,
} as const;

export const SANDBOX_EXPIRE_NON_OPEN_ERROR_FIXTURE = {
  type: 'StripeInvalidRequestError' as const,
  code: null,
  statusCode: 400,
  message:
    'Only Checkout Sessions with a status in ["open"] can be expired. This Checkout Session has a status of `expired`.',
} as const;

export const SANDBOX_MISSING_SESSION_ERROR_FIXTURE = {
  type: 'StripeInvalidRequestError' as const,
  code: 'resource_missing' as const,
  statusCode: 404,
  message: 'No such checkout.session: cs_test_fixture_sanitized',
} as const;

export const SANDBOX_STALE_EXPIRES_AT_ERROR_FIXTURE = {
  type: 'StripeInvalidRequestError' as const,
  statusCode: 400,
  message:
    'The `expires_at` timestamp must be at least 30 minutes from Checkout Session creation.',
} as const;
