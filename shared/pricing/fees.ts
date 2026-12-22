/** Stripe processing fee: 2.9% + 30c for US card payments. */
export const STRIPE_RATE = 0.029;
export const STRIPE_FIXED_CENTS = 30;

/**
 * Platform application fee for Connect direct charges.
 *
 * Applied as `application_fee_amount` on the PaymentIntent. The connected
 * account is the Merchant of Record and pays Stripe processing fees directly
 * (`fees_collector: "stripe"` on the V2 account config).
 */
export const PLATFORM_FEE_PERCENT = 2;

/**
 * Calculate Stripe processing fee for a given amount in cents.
 * Returns 0 for free payments (amount <= 0).
 */
export function calculateStripeFee(amountCents: number): number {
  if (amountCents <= 0) return 0;
  return Math.round(amountCents * STRIPE_RATE + STRIPE_FIXED_CENTS);
}

/**
 * Calculate platform fee for Connect direct charges.
 * @param amountCents - Total charge amount in cents
 * @param feePct - Platform fee percentage (0-50)
 */
export function calculatePlatformFee(
  amountCents: number,
  feePct: number,
): number {
  if (feePct < 0 || feePct > 50) {
    throw new RangeError(`Platform fee percentage out of bounds: ${feePct}`);
  }
  return Math.round(amountCents * (feePct / 100));
}

/**
 * Estimated cents the organizer keeps from one order paid with a US card.
 * Settlement records Stripe's actual fee, which is higher for some cards.
 * Platform-owned events pay no platform fee.
 */
export function estimateOrganizerTakeCents(
  orderCents: number,
  {isPlatformOrganizer}: {isPlatformOrganizer: boolean},
): number {
  const platformFee = isPlatformOrganizer
    ? 0
    : calculatePlatformFee(orderCents, PLATFORM_FEE_PERCENT);
  return orderCents - calculateStripeFee(orderCents) - platformFee;
}
