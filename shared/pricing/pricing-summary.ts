import type {EventVisibility} from '../domain/event-visibility';
import {
  areAllTicketTierSalesStopped,
  doesTicketTierNarrowEvent,
  getTicketTierStartingCents,
  type EventTicketTier,
  type TicketTierId,
  type TicketTierPricing,
} from '../domain/ticket-tier';

export interface BuyerPricingInput {
  /**
   * The event's ticket tiers in display order. The first tier a buyer can
   * pick (on sale and not sold out) is the headline price; the other on-sale
   * tiers are summarized as a count.
   */
  ticketTiers: ReadonlyArray<
    Pick<EventTicketTier, 'pricing' | 'salesStopped'> &
      Partial<Pick<EventTicketTier, 'id'>>
  >;
  /**
   * Tiers buyers cannot pick right now: sold out, or on a resale purchase,
   * without a listed ticket. Matched by tier id.
   */
  soldOutTierIds?: ReadonlyArray<TicketTierId>;
  /**
   * Tiers this viewer can see but not buy because they are for vetted members
   * only. They never set or count toward the advertised price. Use the
   * availability query's `lockedTierIds`, or
   * {@link getVettedOnlyTicketTierIds} for a viewer known not to be vetted.
   */
  lockedTierIds?: ReadonlyArray<TicketTierId>;
  visibility?: EventVisibility;
  isResale?: boolean;
  quantity?: number;
  canSeePrice?: boolean;
}

export type BuyerPricingKind =
  | 'fixed'
  | 'range'
  | 'resale'
  | 'sign_in_required'
  | 'vetted_only'
  | 'none_on_sale';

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
 * Tiers that keep part of the event's audience out (see
 * `doesTicketTierNarrowEvent`). For a viewer who is not vetted, such as
 * someone signed out, every one of them that they can see is locked.
 */
export function getVettedOnlyTicketTierIds(
  visibility: EventVisibility,
  tiers: ReadonlyArray<Pick<EventTicketTier, 'id' | 'visibility'>>,
): TicketTierId[] {
  return tiers
    .filter((tier) => doesTicketTierNarrowEvent(visibility, tier))
    .map((tier) => tier.id);
}

function describeTicketTierPrice(pricing: TicketTierPricing): string {
  if (pricing.kind === 'fixed') {
    return `${formatUsdCents(pricing.priceCents)} ticket price`;
  }
  if (pricing.maxCents === undefined) {
    return `ticket price from ${formatUsdCents(pricing.minCents)}`;
  }
  return `${formatUsdCents(pricing.minCents)} to ${formatUsdCents(pricing.maxCents)} ticket price`;
}

/**
 * Builds buyer-facing ticket price copy from a {@link BuyerPricingInput}.
 *
 * Pricing mode precedence is intentional:
 * 1. `canSeePrice === false` hides prices and returns sign-in-required copy.
 * 2. Tiers in `lockedTierIds` are left out: a card never advertises a price
 *    the viewer cannot pay. When the only tiers left on sale are locked, the
 *    summary says "Vetted only" with no price. When the viewer can see no
 *    tier at all, it says "No tickets on sale", without hinting why.
 * 3. `isResale === true` returns resale unit/total copy.
 * 3. Otherwise the first tier a buyer can pick is the headline, with the
 *    number of other on-sale tiers as secondary text. Stopped and sold-out
 *    tiers are skipped so a tier buyers cannot pick never sets the advertised
 *    price; when every on-sale tier is sold out, the first on-sale tier stays
 *    the headline. When every tier is stopped, the first tier stays the
 *    headline and the secondary text says sales ended.
 *
 * Resale ignores stopping, since it sells tickets that already exist, and
 * headlines the first tier not in `soldOutTierIds` (there: tiers without a
 * listing).
 *
 * The unit amount is where checkout starts the buyer: a fixed price, or a
 * range's default (its minimum when none is set).
 *
 * @param input Event ticket tiers plus display-context flags.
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
  const soldOut = new Set(input.soldOutTierIds ?? []);
  const locked = new Set(input.lockedTierIds ?? []);
  const isLocked = (tier: BuyerPricingInput['ticketTiers'][number]) =>
    tier.id !== undefined && locked.has(tier.id);
  const isPickable = (tier: BuyerPricingInput['ticketTiers'][number]) =>
    tier.salesStopped !== true &&
    (tier.id === undefined || !soldOut.has(tier.id));

  // Every event has at least one tier, so an empty list means every tier is
  // hidden from this viewer. Say nothing about why.
  if (input.ticketTiers.length === 0) {
    return {
      kind: 'none_on_sale',
      primaryText: 'No tickets on sale',
      ariaLabel: 'No tickets on sale',
      unitAmountCents: null,
      totalAmountCents: null,
    };
  }

  const tiers = input.ticketTiers.filter((tier) => !isLocked(tier));
  const lockedOnSale = input.ticketTiers.some(
    (tier) => isLocked(tier) && isPickable(tier),
  );
  // Every tier is locked, or every one the viewer could pay for is gone while
  // a locked one is still on sale.
  if (
    tiers.length === 0 ||
    (lockedOnSale && input.isResale !== true && !tiers.some(isPickable))
  ) {
    return {
      kind: 'vetted_only',
      primaryText: 'Vetted only',
      ariaLabel: 'Tickets for vetted members only',
      unitAmountCents: null,
      totalAmountCents: null,
    };
  }
  const onSaleTiers = tiers.filter((tier) => tier.salesStopped !== true);
  const allStopped = areAllTicketTierSalesStopped(tiers);
  const firstPickable = (list: BuyerPricingInput['ticketTiers']) =>
    list.find((tier) => tier.id === undefined || !soldOut.has(tier.id)) ??
    list[0];
  const headlineTier =
    input.isResale === true || allStopped
      ? firstPickable(tiers)
      : firstPickable(onSaleTiers);
  const headlinePricing: TicketTierPricing = headlineTier.pricing;
  const unitAmountCents = Math.max(
    0,
    getTicketTierStartingCents(headlinePricing),
  );
  const totalAmountCents = unitAmountCents * quantity;

  if (input.isResale === true) {
    return {
      kind: 'resale',
      primaryText:
        quantity > 1
          ? `${formatUsdCents(unitAmountCents)} each resale`
          : `${formatUsdCents(unitAmountCents)} resale`,
      secondaryText:
        quantity > 1 ? `${formatUsdCents(totalAmountCents)} total` : undefined,
      ariaLabel:
        quantity > 1
          ? `${formatUsdCents(unitAmountCents)} each resale ticket, ${formatUsdCents(totalAmountCents)} total`
          : `${formatUsdCents(unitAmountCents)} resale ticket`,
      unitAmountCents,
      totalAmountCents,
    };
  }

  if (allStopped) {
    return {
      kind: headlinePricing.kind,
      primaryText: formatTicketTierPrice(headlinePricing),
      secondaryText: 'sales ended',
      ariaLabel: `${describeTicketTierPrice(headlinePricing)}, sales ended`,
      unitAmountCents,
      totalAmountCents,
    };
  }

  // Only tiers a buyer can still pick count as "more tiers available".
  const otherTierCount = onSaleTiers.filter(
    (tier) =>
      tier !== headlineTier && (tier.id === undefined || !soldOut.has(tier.id)),
  ).length;
  const secondaryText =
    otherTierCount === 0
      ? undefined
      : `+${otherTierCount} more ${otherTierCount === 1 ? 'tier' : 'tiers'}`;

  return {
    kind: headlinePricing.kind,
    primaryText: formatTicketTierPrice(headlinePricing),
    secondaryText,
    ariaLabel:
      otherTierCount === 0
        ? describeTicketTierPrice(headlinePricing)
        : `${describeTicketTierPrice(headlinePricing)}, ${otherTierCount} more ${otherTierCount === 1 ? 'tier' : 'tiers'} available`,
    unitAmountCents,
    totalAmountCents,
  };
}
