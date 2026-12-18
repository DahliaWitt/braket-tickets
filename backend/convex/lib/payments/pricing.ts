import {
  MAX_ORDER_TOTAL_CENTS,
  getTicketTierAmountError,
  getTicketTierMaxCents,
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
    throwPricingError(
      'This ticket tier is not available for this event',
      args.errorCode,
    );
  }

  if (!Number.isInteger(args.totalAmount) || args.totalAmount < 0) {
    throwPricingError('Amount must be a whole number of cents', args.errorCode);
  }

  const quantity = args.quantity ?? 1;
  const unitPrice = args.totalAmount / quantity;
  const amountError = getTicketTierAmountError(tier.pricing, unitPrice);

  if (
    (amountError === 'mismatch' || amountError === 'invalid') &&
    tier.pricing.kind === 'fixed'
  ) {
    throwPricingError(
      `Invalid amount for the ${tier.name} tier. Expected ${tier.pricing.priceCents * quantity}, got ${args.totalAmount}`,
      args.errorCode,
    );
  }
  if (amountError === 'invalid' && tier.pricing.kind === 'range') {
    throwPricingError(
      'Amount must be a whole number of cents per ticket',
      args.errorCode,
    );
  }
  if (amountError === 'below_min' && tier.pricing.kind === 'range') {
    throwPricingError(
      `Amount below the ${tier.name} tier minimum (${tier.pricing.minCents})`,
      args.errorCode,
    );
  }
  if (amountError === 'above_max' && tier.pricing.kind === 'range') {
    throwPricingError(
      `Amount above the ${tier.name} tier maximum (${getTicketTierMaxCents(tier.pricing)})`,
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
