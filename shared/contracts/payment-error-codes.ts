export const PAYMENT_ERROR_CODES = [
  'SESSION_EXPIRED',
  // No longer thrown: email re-entry now mints a fresh session. Kept so a
  // frontend talking to a backend deployed before that change still maps it.
  'SESSION_RESUME_REQUIRED',
  'SOLD_OUT',
  'TICKET_LIMIT_EXCEEDED',
  'TIER_SOLD_OUT',
  'TIER_NOT_ON_SALE',
  /** The tier is for vetted community members only, and the buyer is not one. */
  'TIER_VETTED_ONLY',
  /**
   * Resale on this event is for vetted community members only, on every tier,
   * because the event has a vetted-only tier; the buyer is not vetted.
   */
  'RESALE_VETTED_ONLY',
  'ORDER_NOT_OPEN',
  /** Buyer already has a completed paid order for this event that wasn't acknowledged. */
  'EXISTING_PAID_ORDER',
  /** Bound Stripe Checkout Session is already complete and settling in Convex. */
  'ORDER_PAYMENT_CONFIRMING',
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
