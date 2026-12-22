/**
 * Ticket tiers are defined per event by the organizer. Each tier is either a
 * single fixed price or a buyer-chosen amount inside a range, and can carry an
 * optional limit on how many tickets it sells.
 *
 * Orders and tickets store the tier's `id`. Names and prices are read from the
 * event, so a tier that has sold tickets can be renamed but never removed.
 */

import type {EventVisibility} from './event-visibility';

/** Stable key of a tier within its event, stored on orders and tickets. */
export type TicketTierId = string;

export type TicketTierPricing =
  | {kind: 'fixed'; priceCents: number}
  /**
   * Buyer picks any amount from `minCents` up to `maxCents` (open-ended when
   * absent). Checkout starts at `defaultCents`, or at `minCents` when absent.
   */
  | {kind: 'range'; minCents: number; maxCents?: number; defaultCents?: number};

/**
 * Who may buy a tier, in the event-visibility vocabulary. The only value is
 * `public_viewable`: everyone who can see the event sees the tier, but only
 * vetted buyers can buy it, the same people who can buy a private event.
 */
export type TicketTierVisibility = Extract<EventVisibility, 'public_viewable'>;

export interface EventTicketTier {
  id: TicketTierId;
  name: string;
  /** One-line subtext under the tier name at checkout. Absent hides the line. */
  description?: string;
  /** Longer note shown at checkout once the buyer selects the tier. */
  details?: string;
  pricing: TicketTierPricing;
  /** Max tickets this tier may sell. Absent means only event capacity applies. */
  limit?: number;
  /**
   * The organizer stopped sales of this tier. Buyers still see it, marked
   * unavailable, and tickets already sold stay valid. Absent means on sale.
   */
  salesStopped?: boolean;
  /**
   * Narrows who can buy this tier. A tier never widens its event, so this
   * only changes anything on a `public` event. Absent means the tier follows
   * its event.
   */
  visibility?: TicketTierVisibility;
}

/** Tier as submitted by the event editor. New tiers have no `id` yet. */
export type TicketTierInput = Omit<EventTicketTier, 'id'> & {
  id?: TicketTierId;
};

/** Tier definition without identity, as stored in a preset. */
export type TicketTierTemplate = Omit<EventTicketTier, 'id'>;

/**
 * A reusable set of tiers an organizer applies to an event. Applying a preset
 * copies its tiers into the event; the event keeps no link back to the preset.
 * The shape is plain data so presets can later be stored per community.
 */
export interface TicketTierPreset {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly tiers: ReadonlyArray<Readonly<TicketTierTemplate>>;
}

export const MAX_TICKET_TIERS_PER_EVENT = 10;
export const MAX_TICKET_TIER_NAME_LENGTH = 40;
export const MAX_TICKET_TIER_DESCRIPTION_LENGTH = 200;
export const MAX_TICKET_TIER_DETAILS_LENGTH = 500;

/**
 * Most one ticket can cost ($10,000): caps fixed prices, range bounds and
 * defaults, and buyer-chosen amounts in an open-ended range.
 */
export const MAX_TICKET_PRICE_CENTS = 1_000_000;

/**
 * Most one order can charge: Stripe's per-charge limit of $999,999.99 for
 * USD. The per-ticket cap alone does not bound it, since `maxTicketsPerUser`
 * has no upper limit.
 */
export const MAX_ORDER_TOTAL_CENTS = 99_999_999;

/**
 * Least a paid order can charge: Stripe's minimum USD charge ($0.50). A
 * positive total below it cannot be paid; a $0 total goes through the free
 * claim instead.
 */
export const MIN_STRIPE_CHARGE_CENTS = 50;

/**
 * Ids of the three tiers that were hardcoded before organizers could define
 * their own. Events, orders, and tickets created before that change keep
 * these ids.
 */
export const LEGACY_TICKET_TIER_IDS = {
  regular: 'regular',
  community: 'notaflof',
  supporter: 'supporter',
} as const;

export const LEGACY_TICKET_TIER_NAMES = {
  regular: 'Regular',
  community: 'Community',
  supporter: 'Supporter',
} as const;

/**
 * Checkout copy the three hardcoded tiers showed before organizers could
 * define their own. The classic preset and events not yet backfilled reuse it
 * verbatim, so buyers see the same text as before.
 */
export const REGULAR_TIER_DESCRIPTION = 'Standard admission';
export const SUPPORTER_TIER_DESCRIPTION = 'Help us make events sustainable';
export const SUPPORTER_TIER_DETAILS =
  "The Supporter tier is for those who want to financially contribute to making these events happen. It helps us cover costs and provide no-cost tickets to those who can't afford them. Completely optional, no perks. Just our eternal gratitude <3";
export const COMMUNITY_TIER_DESCRIPTION =
  'No one turned away for lack of funds';

function freezeTierTemplate<T extends TicketTierTemplate>(
  tier: T,
): Readonly<T> {
  Object.freeze(tier.pricing);
  return Object.freeze(tier);
}

/** The regular + supporter + community set every event used to have. */
export const CLASSIC_TICKET_TIER_PRESET: TicketTierPreset = Object.freeze({
  id: 'classic',
  name: 'Regular + Supporter + Community',
  description:
    'A standard price, a pay-more supporter tier, and a sliding-scale community tier.',
  tiers: Object.freeze([
    freezeTierTemplate({
      name: LEGACY_TICKET_TIER_NAMES.regular,
      description: REGULAR_TIER_DESCRIPTION,
      pricing: {kind: 'fixed', priceCents: 2000},
    }),
    freezeTierTemplate({
      name: LEGACY_TICKET_TIER_NAMES.supporter,
      description: SUPPORTER_TIER_DESCRIPTION,
      details: SUPPORTER_TIER_DETAILS,
      pricing: {kind: 'range', minCents: 2500},
    }),
    freezeTierTemplate({
      name: LEGACY_TICKET_TIER_NAMES.community,
      description: COMMUNITY_TIER_DESCRIPTION,
      pricing: {kind: 'range', minCents: 0, maxCents: 1000},
    }),
  ]),
});

export const TICKET_TIER_PRESETS: ReadonlyArray<TicketTierPreset> =
  Object.freeze([CLASSIC_TICKET_TIER_PRESET]);

/** Tier list a brand-new event starts with. */
export const DEFAULT_TICKET_TIERS: ReadonlyArray<Readonly<TicketTierTemplate>> =
  Object.freeze([
    freezeTierTemplate({
      name: LEGACY_TICKET_TIER_NAMES.regular,
      description: REGULAR_TIER_DESCRIPTION,
      pricing: {kind: 'fixed', priceCents: 0},
    }),
  ]);

const LEGACY_TIER_NAME_BY_ID = new Map<TicketTierId, string>([
  [LEGACY_TICKET_TIER_IDS.regular, LEGACY_TICKET_TIER_NAMES.regular],
  [LEGACY_TICKET_TIER_IDS.community, LEGACY_TICKET_TIER_NAMES.community],
  [LEGACY_TICKET_TIER_IDS.supporter, LEGACY_TICKET_TIER_NAMES.supporter],
]);

/**
 * True when the event has tiers and every one has sales stopped. The server
 * then counts the event as sold out (which opens resale), so screens use this
 * to say sales ended rather than sold out.
 */
export function areAllTicketTierSalesStopped(
  tiers: ReadonlyArray<{readonly salesStopped?: boolean}>,
): boolean {
  return tiers.length > 0 && tiers.every((tier) => tier.salesStopped === true);
}

/**
 * True when any tier is vetted only, stopped or not. On a `public` event
 * that makes resale vetted only on every tier.
 */
export function hasVettedOnlyTier(
  tiers: ReadonlyArray<Pick<EventTicketTier, 'visibility'>>,
): boolean {
  return tiers.some((tier) => tier.visibility !== undefined);
}

const UNKNOWN_TIER_NAME = 'Ticket';

/**
 * Display name for the tier id on a ticket or order, for buyer-facing copy.
 * Tiers with tickets cannot be removed, so the lookup normally hits. The
 * legacy fallback covers community-tier tickets on events that later turned
 * sliding scale off.
 */
export function getTicketTierName(
  tiers: ReadonlyArray<Pick<EventTicketTier, 'id' | 'name'>>,
  tierId: TicketTierId,
): string {
  return (
    tiers.find((tier) => tier.id === tierId)?.name ??
    LEGACY_TIER_NAME_BY_ID.get(tierId) ??
    UNKNOWN_TIER_NAME
  );
}

/**
 * Suffix organizer-facing lists add to a tier no longer on the event.
 * Organizer tier names may not end with it, so the two never look alike.
 */
const REMOVED_TIER_SUFFIX = '(removed)';

/**
 * Name for organizer-facing lists that put sales of tiers no longer on the
 * event next to the current tiers (breakdowns, buyer lists, exports, check-in).
 * A tier missing from the event is marked removed, so old community tickets
 * do not share a row name with a new tier the organizer also called
 * "Community".
 */
export function getTicketTierListName(
  tiers: ReadonlyArray<Pick<EventTicketTier, 'id' | 'name'>>,
  tierId: TicketTierId,
): string {
  const tier = tiers.find((candidate) => candidate.id === tierId);
  return tier
    ? tier.name
    : `${getTicketTierName(tiers, tierId)} ${REMOVED_TIER_SUFFIX}`;
}

/** Lowest amount a buyer can pay for one ticket in this tier. */
export function getTicketTierMinCents(pricing: TicketTierPricing): number {
  return pricing.kind === 'fixed' ? pricing.priceCents : pricing.minCents;
}

/**
 * Highest amount a buyer can pay for one ticket in this tier. An open-ended
 * range stops at `MAX_TICKET_PRICE_CENTS`.
 */
export function getTicketTierMaxCents(pricing: TicketTierPricing): number {
  if (pricing.kind === 'fixed') {
    return pricing.priceCents;
  }
  return Math.min(
    pricing.maxCents ?? MAX_TICKET_PRICE_CENTS,
    MAX_TICKET_PRICE_CENTS,
  );
}

/**
 * Amount checkout starts a buyer at: the fixed price, or a range's default
 * (its minimum when the organizer set none).
 */
export function getTicketTierStartingCents(pricing: TicketTierPricing): number {
  return pricing.kind === 'fixed'
    ? pricing.priceCents
    : (pricing.defaultCents ?? pricing.minCents);
}

export type TicketTierAmountError =
  'invalid' | 'mismatch' | 'below_min' | 'above_max';

/**
 * Checks a per-ticket amount against a tier's pricing. Shared by checkout
 * (to block submit) and the backend (which is the authority).
 */
export function getTicketTierAmountError(
  pricing: TicketTierPricing,
  unitAmountCents: number,
): TicketTierAmountError | null {
  if (!Number.isInteger(unitAmountCents) || unitAmountCents < 0) {
    return 'invalid';
  }
  if (pricing.kind === 'fixed') {
    return unitAmountCents === pricing.priceCents ? null : 'mismatch';
  }
  if (unitAmountCents < pricing.minCents) {
    return 'below_min';
  }
  if (unitAmountCents > getTicketTierMaxCents(pricing)) {
    return 'above_max';
  }
  return null;
}

/** Which pricing rule failed, prefixed with the amount that broke it. */
export type TicketTierPricingErrorCode =
  | `${'price' | 'min' | 'max' | 'default'}_${'invalid' | 'below_min_charge' | 'above_cap'}`
  | 'max_not_above_min'
  | 'default_below_min'
  | 'default_above_max';

/** Which tier rule failed. Branch on this, never on the message. */
export type TicketTierErrorCode =
  | 'no_tiers'
  | 'too_many_tiers'
  | 'duplicate_id'
  | 'name_required'
  | 'name_invisible_characters'
  | 'name_too_long'
  | 'name_reserved_suffix'
  | 'duplicate_name'
  | 'description_too_long'
  | 'details_too_long'
  | 'limit_invalid'
  | TicketTierPricingErrorCode;

export interface TicketTierPricingError {
  code: TicketTierPricingErrorCode;
  message: string;
}

export interface TicketTierValidationError {
  /** Index of the offending tier, or `null` for a list-level problem. */
  index: number | null;
  field: 'tiers' | 'name' | 'description' | 'details' | 'pricing' | 'limit';
  code: TicketTierErrorCode;
  message: string;
}

function isNonNegativeInteger(value: number): boolean {
  return Number.isInteger(value) && value >= 0;
}

const MAX_TICKET_PRICE_LABEL = `$${(MAX_TICKET_PRICE_CENTS / 100).toLocaleString('en-US')}`;

const MIN_PAID_PRICE_LABEL = `$0 or at least $${(MIN_STRIPE_CHARGE_CENTS / 100).toFixed(2)}`;

/** More than free, but less than a card can be charged for one ticket. */
function isBelowMinCharge(cents: number): boolean {
  return cents > 0 && cents < MIN_STRIPE_CHARGE_CENTS;
}

/** First problem with one tier's pricing, or `null`. */
export function validateTicketTierPricing(
  pricing: TicketTierPricing,
): TicketTierPricingError | null {
  if (pricing.kind === 'fixed') {
    if (!isNonNegativeInteger(pricing.priceCents)) {
      return {code: 'price_invalid', message: 'Price must be zero or more'};
    }
    if (isBelowMinCharge(pricing.priceCents)) {
      return {
        code: 'price_below_min_charge',
        message: `Price must be ${MIN_PAID_PRICE_LABEL}`,
      };
    }
    return pricing.priceCents > MAX_TICKET_PRICE_CENTS
      ? {
          code: 'price_above_cap',
          message: `Price must be ${MAX_TICKET_PRICE_LABEL} or less`,
        }
      : null;
  }
  if (!isNonNegativeInteger(pricing.minCents)) {
    return {code: 'min_invalid', message: 'Minimum must be zero or more'};
  }
  if (isBelowMinCharge(pricing.minCents)) {
    return {
      code: 'min_below_min_charge',
      message: `Minimum must be ${MIN_PAID_PRICE_LABEL}`,
    };
  }
  if (pricing.minCents > MAX_TICKET_PRICE_CENTS) {
    return {
      code: 'min_above_cap',
      message: `Minimum must be ${MAX_TICKET_PRICE_LABEL} or less`,
    };
  }
  if (pricing.maxCents !== undefined) {
    if (!isNonNegativeInteger(pricing.maxCents)) {
      return {code: 'max_invalid', message: 'Maximum must be zero or more'};
    }
    if (pricing.maxCents > MAX_TICKET_PRICE_CENTS) {
      return {
        code: 'max_above_cap',
        message: `Maximum must be ${MAX_TICKET_PRICE_LABEL} or less`,
      };
    }
    if (pricing.maxCents <= pricing.minCents) {
      return {
        code: 'max_not_above_min',
        message: 'Maximum must be greater than the minimum',
      };
    }
    if (isBelowMinCharge(pricing.maxCents)) {
      return {
        code: 'max_below_min_charge',
        message: `Maximum must be at least $${(MIN_STRIPE_CHARGE_CENTS / 100).toFixed(2)}`,
      };
    }
  }
  if (pricing.defaultCents === undefined) {
    return null;
  }
  if (!isNonNegativeInteger(pricing.defaultCents)) {
    return {code: 'default_invalid', message: 'Default must be zero or more'};
  }
  if (pricing.defaultCents < pricing.minCents) {
    return {
      code: 'default_below_min',
      message: 'Default must be at least the minimum',
    };
  }
  if (isBelowMinCharge(pricing.defaultCents)) {
    return {
      code: 'default_below_min_charge',
      message: `Default must be ${MIN_PAID_PRICE_LABEL}`,
    };
  }
  if (pricing.defaultCents > MAX_TICKET_PRICE_CENTS) {
    return {
      code: 'default_above_cap',
      message: `Default must be ${MAX_TICKET_PRICE_LABEL} or less`,
    };
  }
  if (
    pricing.maxCents !== undefined &&
    pricing.defaultCents > pricing.maxCents
  ) {
    return {
      code: 'default_above_max',
      message: 'Default must be at most the maximum',
    };
  }
  return null;
}

const INVISIBLE_CONTROL_OR_FORMAT_RE = /(?!\s)[\p{Cc}\p{Cf}]/u;

/**
 * Comparison key for tier names: Unicode NFKC, runs of whitespace collapsed,
 * trimmed, and case-folded. Two names with the same key read as the same tier
 * to a buyer. Only used for comparison; names are stored as entered (trimmed).
 */
export function getTicketTierNameKey(name: string): string {
  return name
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/ς/g, 'σ')
    .normalize('NFKC');
}

/**
 * `ConvexError` data `reason` when an event update drops a tier that still has
 * tickets or open checkouts. The data also carries `tierIds`, the refused
 * tiers, so the editor can put exactly those back.
 */
export const TICKET_TIER_IN_USE_REASON = 'tier_in_use';

/** First problem with one tier, or `null`. Duplicate names and IDs need the list. */
function validateTicketTier(
  tier: TicketTierInput,
  index: number,
  seenNames: Set<string>,
  seenIds: Set<string>,
): TicketTierValidationError | null {
  if (tier.id !== undefined) {
    if (seenIds.has(tier.id)) {
      return {
        index,
        field: 'tiers',
        code: 'duplicate_id',
        message: 'Tier IDs must be unique',
      };
    }
    seenIds.add(tier.id);
  }
  const name = tier.name.trim();
  if (name.length === 0) {
    return {
      index,
      field: 'name',
      code: 'name_required',
      message: 'Tier name is required',
    };
  }
  if (INVISIBLE_CONTROL_OR_FORMAT_RE.test(name)) {
    return {
      index,
      field: 'name',
      code: 'name_invisible_characters',
      message: 'Tier name contains unsupported invisible characters',
    };
  }
  if (tier.name.length > MAX_TICKET_TIER_NAME_LENGTH) {
    return {
      index,
      field: 'name',
      code: 'name_too_long',
      message: `Tier name must be ${MAX_TICKET_TIER_NAME_LENGTH} characters or fewer`,
    };
  }
  const nameKey = getTicketTierNameKey(name);
  if (nameKey.endsWith(REMOVED_TIER_SUFFIX)) {
    return {
      index,
      field: 'name',
      code: 'name_reserved_suffix',
      message: `Tier names cannot end with "${REMOVED_TIER_SUFFIX}"`,
    };
  }
  if (seenNames.has(nameKey)) {
    return {
      index,
      field: 'name',
      code: 'duplicate_name',
      message: 'Tier names must be unique',
    };
  }
  seenNames.add(nameKey);

  if (
    tier.description !== undefined &&
    tier.description.length > MAX_TICKET_TIER_DESCRIPTION_LENGTH
  ) {
    return {
      index,
      field: 'description',
      code: 'description_too_long',
      message: `Tier subtext must be ${MAX_TICKET_TIER_DESCRIPTION_LENGTH} characters or fewer`,
    };
  }

  if (
    tier.details !== undefined &&
    tier.details.length > MAX_TICKET_TIER_DETAILS_LENGTH
  ) {
    return {
      index,
      field: 'details',
      code: 'details_too_long',
      message: `Tier details must be ${MAX_TICKET_TIER_DETAILS_LENGTH} characters or fewer`,
    };
  }

  const pricingError = validateTicketTierPricing(tier.pricing);
  if (pricingError) {
    return {index, field: 'pricing', ...pricingError};
  }

  if (
    tier.limit !== undefined &&
    (!Number.isInteger(tier.limit) || tier.limit < 1)
  ) {
    return {
      index,
      field: 'limit',
      code: 'limit_invalid',
      message: 'Tier limit must be a whole number of at least 1',
    };
  }
  return null;
}

/**
 * Every problem with a tier list, earliest first: the list-level problem (if
 * any), then the first problem of each tier in list order. The editor marks
 * each listed tier; {@link validateTicketTiers} keeps only the first.
 */
export function listTicketTierErrors(
  tiers: ReadonlyArray<TicketTierInput>,
): TicketTierValidationError[] {
  const errors: TicketTierValidationError[] = [];
  if (tiers.length === 0) {
    errors.push({
      index: null,
      field: 'tiers',
      code: 'no_tiers',
      message: 'Add at least one ticket tier',
    });
  } else if (tiers.length > MAX_TICKET_TIERS_PER_EVENT) {
    errors.push({
      index: null,
      field: 'tiers',
      code: 'too_many_tiers',
      message: `An event can have at most ${MAX_TICKET_TIERS_PER_EVENT} ticket tiers`,
    });
  }

  const seenNames = new Set<string>();
  const seenIds = new Set<string>();
  for (const [index, tier] of tiers.entries()) {
    const error = validateTicketTier(tier, index, seenNames, seenIds);
    if (error) errors.push(error);
  }
  return errors;
}

/**
 * Validates a full tier list. Returns the first problem found, or `null`.
 * Runs in the editor for inline feedback and again in the backend on write.
 */
export function validateTicketTiers(
  tiers: ReadonlyArray<TicketTierInput>,
): TicketTierValidationError | null {
  return listTicketTierErrors(tiers)[0] ?? null;
}
