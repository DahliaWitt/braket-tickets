export const PAYMENT_ERROR_CODES = [
  'SESSION_EXPIRED',
  // No longer thrown: email re-entry now mints a fresh session. Kept so a
  // frontend talking to a backend deployed before that change still maps it.
  'SESSION_RESUME_REQUIRED',
  'SOLD_OUT',
  'TIER_SOLD_OUT',
  'TIER_NOT_ON_SALE',
  /**
   * The caller can see the tier but only vetted community members may buy
   * it. `error.data.tierId` names the tier. A tier the caller may not see at
   * all fails like an unknown tier (`PRICE_MISMATCH`) instead.
   */
  'TIER_VETTED_ONLY',
  'ORDER_NOT_OPEN',
  'RESERVATION_EXPIRED',
  'EVENT_UNAVAILABLE',
  'LISTING_UNAVAILABLE',
  'INVALID_STATE',
  'PRICE_MISMATCH',
  /** The order total exceeds what one card charge can carry. */
  'ORDER_TOTAL_TOO_HIGH',
  'RATE_LIMITED',
  'ORGANIZER_STRIPE_NOT_CONNECTED',
  'ORGANIZER_STRIPE_CHARGES_DISABLED',
  'ORGANIZER_STRIPE_ONBOARDING_INCOMPLETE',
  'ORDER_CONNECTED_ACCOUNT_MISMATCH',
  'TERMS_NOT_ACCEPTED',
  'HELD_IN_OTHER_CHECKOUT',
] as const;

export type PaymentErrorCode = (typeof PAYMENT_ERROR_CODES)[number];

const PAYMENT_ERROR_CODE_SET = new Set<string>(PAYMENT_ERROR_CODES);

export function isPaymentErrorCode(code: string): code is PaymentErrorCode {
  return PAYMENT_ERROR_CODE_SET.has(code);
}
