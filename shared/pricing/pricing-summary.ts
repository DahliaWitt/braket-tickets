import type {EventVisibility} from '../domain/event-visibility';
import type {TicketTierPricing} from '../domain/ticket-tier';

export interface BuyerPricingInput {
  price: number;
  visibility?: EventVisibility;
  slidingScaleEnabled?: boolean;
  slidingScaleMin?: number;
  slidingScaleMax?: number;
  supporterDefaultPrice?: number;
  isResale?: boolean;
  quantity?: number;
  canSeePrice?: boolean;
}

export type BuyerPricingKind =
  'regular' | 'sliding_scale' | 'resale' | 'sign_in_required';

export interface BuyerPricingSummary {
  kind: BuyerPricingKind;
  primaryText: string;
  secondaryText?: string;
  ariaLabel: string;
  unitAmountCents: number | null;
  totalAmountCents: number | null;
}

const USD_FORMATTER = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  // Whole-dollar amounts render without cents ("$25"); any fractional amount
  // renders both decimal places ("$10.50", "$10.05"). `stripIfInteger` drops
  // the fraction only when the value is a whole number, so trailing zeros on
  // half-dollar prices are preserved instead of collapsing to "$10.5".
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  trailingZeroDisplay: 'stripIfInteger',
});

export function formatUsdCents(cents: number): string {
  return USD_FORMATTER.format(cents / 100);
}

/**
 * Price copy for one tier: "$25" for a fixed price, "$15-$40" for a bounded
 * range, and "From $25" for a range with no maximum.
 */
export function formatTicketTierPrice(pricing: TicketTierPricing): string {
  if (pricing.kind === 'fixed') {
    return formatUsdCents(pricing.priceCents);
  }
  if (pricing.maxCents === undefined) {
    return `From ${formatUsdCents(pricing.minCents)}`;
  }
  return `${formatUsdCents(pricing.minCents)}-${formatUsdCents(pricing.maxCents)}`;
}

const USD_CENTS_FORMATTER = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});

const FREE_PRICE_TEXT = 'Free';

export interface TicketTierPriceColumn {
  /** Main price text: "$25.00", "$60.00", "Free", or "Sliding Scale". */
  text: string;
  /** Small label under it: "min", "or more", the range ("$20-$100"), or `null`. */
  label: string | null;
}

/**
 * Price column of a tier option at checkout and in the organizer's buyer
 * preview: a fixed price, the minimum of an open-ended range marked "min", or
 * "Sliding Scale" with the range beneath it. $0 reads "Free" either way, with
 * "or more" under an open-ended range that starts there.
 */
export function getTicketTierPriceColumn(
  pricing: TicketTierPricing,
): TicketTierPriceColumn {
  if (pricing.kind === 'fixed') {
    return {
      text:
        pricing.priceCents === 0
          ? FREE_PRICE_TEXT
          : USD_CENTS_FORMATTER.format(pricing.priceCents / 100),
      label: null,
    };
  }
  if (pricing.maxCents === undefined) {
    return pricing.minCents === 0
      ? {text: FREE_PRICE_TEXT, label: 'or more'}
      : {
          text: USD_CENTS_FORMATTER.format(pricing.minCents / 100),
          label: 'min',
        };
  }
  return {text: 'Sliding Scale', label: formatTicketTierPrice(pricing)};
}

/**
 * Builds buyer-facing ticket price copy from a {@link BuyerPricingInput}.
 *
 * Pricing mode precedence is intentional:
 * 1. `canSeePrice === false` hides prices and returns sign-in-required copy.
 * 2. `isResale === true` returns resale unit/total copy.
 * 3. `slidingScaleEnabled === true` returns sliding-scale range copy.
 * 4. Otherwise, regular pricing is returned.
 *
 * @param input Event or ticket pricing fields plus display-context flags.
 * @returns A {@link BuyerPricingSummary} with display text, accessible label,
 * and canonical unit/total cents where visible.
 */
export function getBuyerPricingSummary(
  input: BuyerPricingInput,
): BuyerPricingSummary {
  if (input.canSeePrice === false) {
    return {
      kind: 'sign_in_required',
      primaryText: 'Sign in for pricing',
      ariaLabel: 'Sign in for ticket pricing',
      unitAmountCents: null,
      totalAmountCents: null,
    };
  }

  const quantity = Math.max(1, input.quantity ?? 1);
  const regularPrice = Math.max(0, input.price);

  if (input.isResale === true) {
    const totalAmountCents = regularPrice * quantity;
    return {
      kind: 'resale',
      primaryText:
        quantity > 1
          ? `${formatUsdCents(regularPrice)} each resale`
          : `${formatUsdCents(regularPrice)} resale`,
      secondaryText:
        quantity > 1 ? `${formatUsdCents(totalAmountCents)} total` : undefined,
      ariaLabel:
        quantity > 1
          ? `${formatUsdCents(regularPrice)} each resale ticket, ${formatUsdCents(totalAmountCents)} total`
          : `${formatUsdCents(regularPrice)} resale ticket`,
      unitAmountCents: regularPrice,
      totalAmountCents,
    };
  }

  const supporterPrice =
    input.supporterDefaultPrice !== undefined &&
    input.supporterDefaultPrice > regularPrice
      ? input.supporterDefaultPrice
      : null;

  if (input.slidingScaleEnabled === true) {
    const min = Math.max(0, input.slidingScaleMin ?? 0);
    const max = Math.max(min, input.slidingScaleMax ?? regularPrice);
    const primaryText =
      min === max
        ? formatUsdCents(min)
        : `${formatUsdCents(min)}-${formatUsdCents(max)} sliding scale`;
    const secondaryParts = [
      `Regular ${formatUsdCents(regularPrice)}`,
      supporterPrice
        ? `supporter from ${formatUsdCents(supporterPrice)}`
        : null,
    ].filter((part): part is string => part !== null);

    return {
      kind: 'sliding_scale',
      primaryText,
      secondaryText:
        secondaryParts.length > 0 ? secondaryParts.join(' / ') : undefined,
      ariaLabel:
        min === max
          ? `${formatUsdCents(min)} ticket price`
          : `${formatUsdCents(min)} to ${formatUsdCents(max)} sliding scale ticket price`,
      unitAmountCents: regularPrice,
      totalAmountCents: regularPrice * quantity,
    };
  }

  const totalAmountCents = regularPrice * quantity;
  return {
    kind: 'regular',
    primaryText: formatUsdCents(regularPrice),
    secondaryText: supporterPrice
      ? `Supporter from ${formatUsdCents(supporterPrice)}`
      : undefined,
    ariaLabel: `${formatUsdCents(regularPrice)} regular ticket price`,
    unitAmountCents: regularPrice,
    totalAmountCents,
  };
}
