import {
  LEGACY_TICKET_TIER_IDS,
  MAX_ORDER_TOTAL_CENTS,
  MAX_TICKET_PRICE_CENTS,
  getTicketTierAmountError,
  getTicketTierMaxCents,
  getTicketTierMinCents,
  type EventTicketTier,
  type TicketTierId,
} from '@shared/domain/ticket-tier';
import type {PaymentErrorCode} from '@shared/contracts/payment-error-codes';
import {
  findEventTicketTier,
  type EventTicketTierSource,
} from '../events/ticket_tiers';
import {throwAppError, throwInvalidInput} from '../../lib/errors';
import {throwPaymentAppError} from '../payment_errors';

/** Stripe's minimum USD charge amount in cents ($0.50). */
export const MIN_STRIPE_CHARGE_CENTS = 50;

/**
 * Whether a tier can be purchased in a primary order of up to `maxQuantity`
 * tickets: free-capable tiers use the $0 claim flow, while paid-only tiers
 * must be able to reach Stripe's minimum charge within `maxQuantity`.
 */
export function canTierReachMinPaidOrder(
  tier: Pick<EventTicketTier, 'pricing'>,
  maxQuantity: number,
): boolean {
  if (maxQuantity <= 0) {
    return false;
  }
  if (getTicketTierMinCents(tier.pricing) === 0) {
    return true;
  }
  return (
    maxQuantity * getTicketTierMaxCents(tier.pricing) >= MIN_STRIPE_CHARGE_CENTS
  );
}

/**
 * Resale always buys exactly one paid ticket (never free-claimed), so a tier
 * is resale-eligible only when a single ticket can meet Stripe's minimum.
 */
export function isTierResalePayable(
  tier: Pick<EventTicketTier, 'pricing'>,
): boolean {
  return getTicketTierMaxCents(tier.pricing) >= MIN_STRIPE_CHARGE_CENTS;
}

export function assertPaidOrderMinAmount(totalAmount: number): void {
  if (!Number.isInteger(totalAmount) || totalAmount < MIN_STRIPE_CHARGE_CENTS) {
    throwPaymentAppError(
      'PRICE_MISMATCH',
      totalAmount === 0
        ? 'Free tickets must be claimed through the free-ticket flow'
        : `Paid orders must be at least $${(MIN_STRIPE_CHARGE_CENTS / 100).toFixed(2)}`,
    );
  }
}

function throwPricingError(
  message: string,
  errorCode?: PaymentErrorCode,
): never {
  if (errorCode) {
    throwAppError(errorCode, message);
  }
  throwInvalidInput(message);
}

/**
 * The failure for a tier id the event does not have. Checkout also throws it
 * for a tier the caller may not see, so the two cannot be told apart.
 */
export function throwUnknownTicketTier(errorCode?: PaymentErrorCode): never {
  throwPricingError(
    'This ticket tier is not available for this event',
    errorCode,
  );
}

/**
 * Checks that `totalAmount` for `quantity` tickets is an amount the event's
 * tier accepts: exactly the price for a fixed tier, within the range for a
 * pay-what-you-choose tier (open ranges stop at `MAX_TICKET_PRICE_CENTS`).
 * The total must also fit in one Stripe charge, which fails with
 * `ORDER_TOTAL_TOO_HIGH`. Returns the tier so callers need not look it up
 * again.
 */
export function validateTierPricing(
  event: EventTicketTierSource,
  args: {
    tier: TicketTierId;
    totalAmount: number;
    quantity?: number;
    errorCode?: PaymentErrorCode;
  },
): EventTicketTier {
  const tier = findEventTicketTier(event, args.tier);
  if (!tier) {
    throwUnknownTicketTier(args.errorCode);
  }

  if (!Number.isInteger(args.totalAmount) || args.totalAmount < 0) {
    throwPricingError('Amount must be a whole number of cents', args.errorCode);
  }

  const quantity = args.quantity ?? 1;
  const unitPrice = args.totalAmount / quantity;
  // Un-migrated legacy events created before MAX_TICKET_PRICE_CENTS existed
  // may carry a stored regular price above the new per-ticket cap. Preserve
  // that stored amount during checkout instead of silently lowering it.
  const preservedLegacyRegularPrice =
    event.ticketTiers === undefined &&
    tier.id === LEGACY_TICKET_TIER_IDS.regular &&
    event.price !== undefined &&
    Number.isFinite(event.price) &&
    Math.round(event.price) > MAX_TICKET_PRICE_CENTS
      ? Math.round(event.price)
      : null;
  const effectivePricing: EventTicketTier['pricing'] =
    preservedLegacyRegularPrice !== null
      ? {kind: 'fixed', priceCents: preservedLegacyRegularPrice}
      : tier.pricing;
  const amountError = getTicketTierAmountError(effectivePricing, unitPrice);

  if (
    (amountError === 'mismatch' || amountError === 'invalid') &&
    effectivePricing.kind === 'fixed'
  ) {
    throwPricingError(
      `Invalid amount for the ${tier.name} tier. Expected ${effectivePricing.priceCents * quantity}, got ${args.totalAmount}`,
      args.errorCode,
    );
  }
  if (amountError === 'invalid' && effectivePricing.kind === 'range') {
    throwPricingError(
      'Amount must be a whole number of cents per ticket',
      args.errorCode,
    );
  }
  if (amountError === 'below_min' && effectivePricing.kind === 'range') {
    throwPricingError(
      `Amount below the ${tier.name} tier minimum (${effectivePricing.minCents})`,
      args.errorCode,
    );
  }
  if (amountError === 'above_max' && effectivePricing.kind === 'range') {
    throwPricingError(
      `Amount above the ${tier.name} tier maximum (${getTicketTierMaxCents(effectivePricing)})`,
      args.errorCode,
    );
  }

  if (args.totalAmount > MAX_ORDER_TOTAL_CENTS) {
    throwPaymentAppError(
      'ORDER_TOTAL_TOO_HIGH',
      `Order total ${args.totalAmount} is above the ${MAX_ORDER_TOTAL_CENTS} cent limit for one payment`,
    );
  }

  return tier;
}
