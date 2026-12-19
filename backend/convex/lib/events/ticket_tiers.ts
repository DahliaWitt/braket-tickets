import type {Doc, Id} from '../../_generated/dataModel';
import type {MutationCtx, QueryCtx} from '../../_generated/server';
import {
  COMMUNITY_TIER_DESCRIPTION,
  LEGACY_TICKET_TIER_IDS,
  LEGACY_TICKET_TIER_NAMES,
  MAX_TICKET_PRICE_CENTS,
  REGULAR_TIER_DESCRIPTION,
  SUPPORTER_TIER_DESCRIPTION,
  SUPPORTER_TIER_DETAILS,
  TICKET_TIER_IN_USE_REASON,
  validateTicketTiers,
  type EventTicketTier,
  type TicketTierId,
  type TicketTierInput,
} from '@shared/domain/ticket-tier';
import {throwInvalidInput} from '../errors';
import type {TicketOrderKind} from '../validators/ticketing';

export {
  getTicketTierListName,
  getTicketTierName,
} from '@shared/domain/ticket-tier';

/** Event fields the tier list can be read from. */
export type EventTicketTierSource = Pick<
  Doc<'events'>,
  | 'ticketTiers'
  | 'price'
  | 'slidingScaleEnabled'
  | 'slidingScaleMin'
  | 'slidingScaleMax'
  | 'supporterDefaultPrice'
>;

type LegacyPricingFields = Omit<EventTicketTierSource, 'ticketTiers'>;

/**
 * The old backend accepted any supporter amount strictly above regular (one
 * cent over) and at least the supporter default. The old checkout started the
 * buyer at the default, or at $1 above regular when the default was unset or
 * not above it. Both rules carry over so a legacy event accepts the same
 * amounts it did before.
 */
const LEGACY_SUPPORTER_MIN_ABOVE_REGULAR_CENTS = 1;
const LEGACY_SUPPORTER_START_ABOVE_REGULAR_CENTS = 100;

function sanitizeLegacyCents(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  return Math.min(MAX_TICKET_PRICE_CENTS, Math.max(0, Math.round(value)));
}

function deriveLegacySupporterPricing(
  regularPriceCents: number,
  supporterDefaultPrice: number | undefined,
): EventTicketTier['pricing'] {
  if (regularPriceCents >= MAX_TICKET_PRICE_CENTS) {
    return {kind: 'fixed', priceCents: MAX_TICKET_PRICE_CENTS};
  }
  const configuredCents = sanitizeLegacyCents(supporterDefaultPrice);
  const minCents = Math.min(
    MAX_TICKET_PRICE_CENTS,
    Math.max(
      configuredCents,
      regularPriceCents + LEGACY_SUPPORTER_MIN_ABOVE_REGULAR_CENTS,
    ),
  );
  const startCents = Math.min(
    MAX_TICKET_PRICE_CENTS,
    Math.max(
      configuredCents,
      regularPriceCents + LEGACY_SUPPORTER_START_ABOVE_REGULAR_CENTS,
    ),
  );
  return startCents > minCents
    ? {kind: 'range', minCents, defaultCents: startCents}
    : {kind: 'range', minCents};
}

/** Structural equality of two tier pricings. */
export function areTicketTierPricingsEqual(
  a: EventTicketTier['pricing'],
  b: EventTicketTier['pricing'],
): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'fixed' && b.kind === 'fixed') {
    return a.priceCents === b.priceCents;
  }
  if (a.kind === 'range' && b.kind === 'range') {
    return (
      a.minCents === b.minCents &&
      a.maxCents === b.maxCents &&
      a.defaultCents === b.defaultCents
    );
  }
  return false;
}

/**
 * True when a supporter tier's pricing is exactly what a legacy event with no
 * supporter default derives from its regular price. The legacy projection
 * reports such a tier as "no supporter default", so the old edit form leaves
 * the field blank and the supporter floor keeps tracking the regular price.
 */
export function isUnsetLegacySupporterPricing(
  regularPriceCents: number,
  supporterPricing: EventTicketTier['pricing'],
): boolean {
  return areTicketTierPricingsEqual(
    supporterPricing,
    deriveLegacySupporterPricing(regularPriceCents, undefined),
  );
}

/**
 * Builds the tier list an event had under the old hardcoded pricing fields:
 * regular at `price`, supporter (always sold) from its default price, and
 * community when sliding scale was enabled. The ids match what orders and
 * tickets from that era store in `tier`.
 */
export function deriveLegacyTicketTiers(
  event: LegacyPricingFields,
): EventTicketTier[] {
  const regularPriceCents = sanitizeLegacyCents(event.price);
  const tiers: EventTicketTier[] = [
    {
      id: LEGACY_TICKET_TIER_IDS.regular,
      name: LEGACY_TICKET_TIER_NAMES.regular,
      description: REGULAR_TIER_DESCRIPTION,
      pricing: {kind: 'fixed', priceCents: regularPriceCents},
    },
    {
      id: LEGACY_TICKET_TIER_IDS.supporter,
      name: LEGACY_TICKET_TIER_NAMES.supporter,
      description: SUPPORTER_TIER_DESCRIPTION,
      details: SUPPORTER_TIER_DETAILS,
      pricing: deriveLegacySupporterPricing(
        regularPriceCents,
        event.supporterDefaultPrice,
      ),
    },
  ];

  if (event.slidingScaleEnabled) {
    const minCents = sanitizeLegacyCents(event.slidingScaleMin);
    const maxCents =
      event.slidingScaleMax !== undefined &&
      Number.isFinite(event.slidingScaleMax)
        ? sanitizeLegacyCents(event.slidingScaleMax)
        : undefined;
    const invertedBounds = maxCents !== undefined && maxCents < minCents;
    tiers.push({
      id: LEGACY_TICKET_TIER_IDS.community,
      name: LEGACY_TICKET_TIER_NAMES.community,
      description: COMMUNITY_TIER_DESCRIPTION,
      // Equal bounds left one payable amount (fixed). Inverted bounds had no
      // valid legacy amount, so keep the tier stopped for organizer correction.
      pricing:
        maxCents === undefined
          ? {kind: 'range', minCents}
          : maxCents <= minCents
            ? {kind: 'fixed', priceCents: minCents}
            : {kind: 'range', minCents, maxCents},
      ...(invertedBounds ? {salesStopped: true} : {}),
    });
  }

  return tiers;
}

/**
 * The event's ticket tiers. This is the only supported way to read them:
 * events not yet touched by `migrations:backfillEventTicketTiers` have no
 * `ticketTiers` and fall back to their legacy pricing fields.
 */
export function resolveEventTicketTiers(
  event: EventTicketTierSource,
): EventTicketTier[] {
  return event.ticketTiers ?? deriveLegacyTicketTiers(event);
}

const ENDS_WITH_TICKET = /\btickets?$/i;

/**
 * Checkout line description for a tier: "Regular ticket", "Regular resale
 * ticket". A name that already ends in "ticket" is not followed by another
 * one: "VIP Ticket", "VIP Ticket (resale)".
 */
export function formatTicketTierLineDescription(
  tierName: string,
  kind: TicketOrderKind,
): string {
  if (ENDS_WITH_TICKET.test(tierName.trim())) {
    return kind === 'resale' ? `${tierName} (resale)` : tierName;
  }
  return kind === 'resale' ? `${tierName} resale ticket` : `${tierName} ticket`;
}

export function findEventTicketTier(
  event: EventTicketTierSource,
  tierId: TicketTierId,
): EventTicketTier | undefined {
  return resolveEventTicketTiers(event).find((tier) => tier.id === tierId);
}

function generateTicketTierId(): TicketTierId {
  return `tier_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;
}

function normalizeTicketTier(
  tier: TicketTierInput,
  id: TicketTierId,
): EventTicketTier {
  const description = tier.description?.trim();
  const details = tier.details?.trim();
  return {
    id,
    name: tier.name.trim(),
    ...(description ? {description} : {}),
    ...(details ? {details} : {}),
    pricing:
      tier.pricing.kind === 'fixed'
        ? {kind: 'fixed', priceCents: tier.pricing.priceCents}
        : {
            kind: 'range',
            minCents: tier.pricing.minCents,
            ...(tier.pricing.maxCents !== undefined
              ? {maxCents: tier.pricing.maxCents}
              : {}),
            ...(tier.pricing.defaultCents !== undefined
              ? {defaultCents: tier.pricing.defaultCents}
              : {}),
          },
    ...(tier.limit !== undefined ? {limit: tier.limit} : {}),
    ...(tier.salesStopped === true ? {salesStopped: true} : {}),
  };
}

type TicketTierCount = NonNullable<
  Doc<'event_inventory'>['tierCounts']
>[string];

/**
 * Whether anything still references a tier, which blocks removing it: a ticket
 * in any status, or a sold or held count. Refunded tickets keep pointing at
 * their tier, so the tickets table is checked as well as the counts. `counts`
 * must be complete for the event (see `ensureTicketTierCounts`), or a hold
 * placed before per-tier counting is missed.
 */
export async function isTicketTierInUse(
  db: QueryCtx['db'] | MutationCtx['db'],
  eventId: Id<'events'>,
  tierId: TicketTierId,
  counts: TicketTierCount | undefined,
): Promise<boolean> {
  if (counts && (counts.soldCount > 0 || counts.heldCount > 0)) {
    return true;
  }
  const referencingTicket = await db
    .query('tickets')
    .withIndex('by_event_and_tier', (q) =>
      q.eq('eventId', eventId).eq('tier', tierId),
    )
    .first();
  return referencingTicket !== null;
}

/**
 * Rejects dropping tiers that tickets or open checkouts still reference. The
 * message names the first; the data lists every refused tier id under
 * `tierIds` with reason `tier_in_use`, so the editor can put exactly those
 * back.
 */
async function assertTicketTiersRemovable(
  db: MutationCtx['db'],
  event: Doc<'events'>,
  tiers: ReadonlyArray<EventTicketTier>,
): Promise<void> {
  if (tiers.length === 0) return;
  const inventory = event.inventoryId
    ? await db.get('event_inventory', event.inventoryId)
    : null;
  const inUse: EventTicketTier[] = [];
  for (const tier of tiers) {
    const counts =
      inventory?.tierCounts && Object.hasOwn(inventory.tierCounts, tier.id)
        ? inventory.tierCounts[tier.id]
        : undefined;
    if (await isTicketTierInUse(db, event._id, tier.id, counts)) {
      inUse.push(tier);
    }
  }

  const [first] = inUse;
  if (first) {
    throwInvalidInput(
      `The "${first.name}" tier has tickets or checkouts in progress and cannot be removed. Stop its sales instead.`,
      {
        field: 'ticketTiers',
        reason: TICKET_TIER_IN_USE_REASON,
        tierIds: inUse.map((tier) => tier.id),
      },
    );
  }
}

const LEGACY_TIER_ID_SET = new Set<string>(
  Object.values(LEGACY_TICKET_TIER_IDS),
);

export function isLegacyTicketTierId(id: TicketTierId): boolean {
  return LEGACY_TIER_ID_SET.has(id);
}

/**
 * Validates an editor-submitted tier list and turns it into the stored form.
 *
 * Tiers that carry an `id` must already exist on the event and keep that id.
 * Every other tier gets a fresh server-generated id, so clients never choose
 * ids. Existing tiers left out of the list are removed, which is rejected
 * while any ticket or open checkout still references them.
 *
 * `allowDerivedLegacyIds` is strictly for server-side legacy pricing adapters
 * (create/update without `ticketTiers`) so derived `regular`/`supporter`/
 * `notaflof` ids pass while client-supplied arbitrary ids stay rejected.
 */
export async function prepareEventTicketTiers(
  db: MutationCtx['db'],
  args: {
    /** `null` when creating a new event. */
    existingEvent: Doc<'events'> | null;
    tiers: ReadonlyArray<TicketTierInput>;
    allowDerivedLegacyIds?: boolean;
  },
): Promise<EventTicketTier[]> {
  const validationError = validateTicketTiers(args.tiers);
  if (validationError) {
    throwInvalidInput(validationError.message, {
      field: 'ticketTiers',
      ...(validationError.index !== null
        ? {tierIndex: validationError.index}
        : {}),
      tierField: validationError.field,
    });
  }

  const existingTiers = args.existingEvent
    ? resolveEventTicketTiers(args.existingEvent)
    : [];
  const existingIds = new Set(existingTiers.map((tier) => tier.id));
  const keptIds = new Set<TicketTierId>();

  const nextTiers = args.tiers.map((tier) => {
    if (tier.id === undefined) {
      return normalizeTicketTier(tier, generateTicketTierId());
    }
    const isAllowedId =
      existingIds.has(tier.id) ||
      (args.allowDerivedLegacyIds === true && isLegacyTicketTierId(tier.id));
    if (!isAllowedId || keptIds.has(tier.id)) {
      throwInvalidInput('Ticket tier does not exist on this event', {
        field: 'ticketTiers',
      });
    }
    keptIds.add(tier.id);
    return normalizeTicketTier(tier, tier.id);
  });

  if (args.existingEvent) {
    await assertTicketTiersRemovable(
      db,
      args.existingEvent,
      existingTiers.filter((tier) => !keptIds.has(tier.id)),
    );
  }

  return nextTiers;
}
