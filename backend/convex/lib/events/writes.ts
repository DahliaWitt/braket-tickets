import type {Doc, Id} from '../../_generated/dataModel';
import type {MutationCtx} from '../../_generated/server';
import type {
  EventStatus,
  EventVisibility,
  TicketSalesStatus,
} from '../../lib/validators/events';
import {assertUploadConfirmed} from '../../lib/upload_validation';
import {
  validateStringLength,
  validateNonNegative,
  validateISODate,
  validateInteger,
  MAX_EVENT_TITLE_LENGTH,
  MAX_EVENT_DESCRIPTION_LENGTH,
  MAX_EVENT_LOCATION_LENGTH,
} from '../../lib/validation';
import {throwInvalidInput} from '../../lib/errors';
import {
  MAX_TICKET_PRICE_CENTS,
  type EventTicketTier,
  type TicketTierInput,
} from '@shared/domain/ticket-tier';
import {
  deriveLegacyTicketTiers,
  isLegacyTicketTierId,
  prepareEventTicketTiers,
  resolveEventTicketTiers,
} from './ticket_tiers';
import {projectLegacyPricingFields} from './read_models';
import {
  MIN_STRIPE_CHARGE_CENTS,
  canTierReachMinPaidOrder,
} from '../payments/pricing';
import {eventStartInstantMs, parseUtcInstant} from '@shared/event-time';
import {
  MAX_EVENT_DURATION_DAYS,
  MAX_EVENT_DURATION_MS,
} from '@shared/constants';

export type AnnouncementInput =
  {mode: 'skip'} | {mode: 'now'} | {mode: 'scheduled'; scheduledFor: number};

type EventCreateFields = Omit<Doc<'events'>, '_id' | '_creationTime'>;

type EventUpdatePatch = Partial<Doc<'events'>>;

interface EventWriteValidationInput {
  title?: string;
  description?: string;
  date?: string;
  /** ISO UTC end instant; `null` (update only) clears the stored value. */
  endDate?: string | null;
  location?: string;
  totalTickets?: number;
  maxTicketsPerUser?: number;
}

interface LegacySliderConfig {
  enabled: boolean;
  min?: number;
  max?: number;
}

export interface CreateEventInput extends EventWriteValidationInput {
  title: string;
  date: string;
  endDate?: string;
  ticketTiers?: TicketTierInput[];
  // Temporary legacy pricing args until PR 6 lands the custom tier editor.
  price?: number;
  supporterDefaultPrice?: number;
  sliderConfig?: LegacySliderConfig;
  totalTickets: number;
  status: EventStatus;
  poster?: string;
  organizerId: Id<'organizers'>;
  maxTicketsPerUser?: number;
  visibility: EventVisibility;
  announcement?: AnnouncementInput;
}

export interface UpdateEventInput extends Omit<
  EventWriteValidationInput,
  'description' | 'location' | 'maxTicketsPerUser'
> {
  title?: string;
  // `null` is an explicit clear sentinel on these optional fields (update
  // only). It survives the wire where an omitted key cannot express "remove".
  description?: string | null;
  date?: string;
  endDate?: string | null;
  status?: EventStatus;
  totalTickets?: number;
  ticketTiers?: TicketTierInput[];
  // Temporary legacy pricing args until PR 6 lands the custom tier editor.
  price?: number;
  supporterDefaultPrice?: number | null;
  slidingScaleEnabled?: boolean;
  slidingScaleMin?: number;
  slidingScaleMax?: number;
  sliderConfig?: LegacySliderConfig;
  location?: string | null;
  poster?: string;
  organizerId?: Id<'organizers'>;
  ticketSalesStatus?: TicketSalesStatus;
  maxTicketsPerUser?: number | null;
  announcement?: AnnouncementInput;
  resaleEnabled?: boolean;
  resaleFeePct?: number;
  visibility?: EventVisibility;
}

function validateBaseEventWriteInput(
  args: Omit<
    EventWriteValidationInput,
    'description' | 'location' | 'maxTicketsPerUser'
  > & {
    // Accept the update path's clearable (`null`) variants; the length/range
    // helpers below all treat `null` as "no value" and skip it.
    description?: string | null;
    location?: string | null;
    maxTicketsPerUser?: number | null;
  },
) {
  validateStringLength(args.title, 'Title', MAX_EVENT_TITLE_LENGTH);
  if (args.title !== undefined && args.title.trim().length === 0) {
    throwInvalidInput('Title cannot be blank', {field: 'title'});
  }
  validateStringLength(
    args.description,
    'Description',
    MAX_EVENT_DESCRIPTION_LENGTH,
  );
  validateStringLength(args.location, 'Location', MAX_EVENT_LOCATION_LENGTH);
  if (args.date !== undefined) {
    validateISODate(args.date);
  }
  if (typeof args.endDate === 'string') {
    validateISODate(args.endDate, 'endDate');
  }

  validateNonNegative(args.totalTickets, 'Total tickets', false);
  validateNonNegative(args.maxTicketsPerUser, 'Max tickets per user', false);
  validateInteger(args.totalTickets, 'Total tickets');
  validateInteger(args.maxTicketsPerUser, 'Max tickets per user');
}

const DEFAULT_MAX_TICKETS_PER_USER = 4;

function validateLegacyCentsArg(
  value: number | null | undefined,
  label: string,
  field: string,
): void {
  if (value === undefined || value === null) return;
  if (!Number.isInteger(value) || value < 0 || value > MAX_TICKET_PRICE_CENTS) {
    throwInvalidInput(
      `${label} must be a whole number of cents between 0 and ${MAX_TICKET_PRICE_CENTS}`,
      {field},
    );
  }
}

function validateLegacyPricingArgs(args: {
  price?: number;
  supporterDefaultPrice?: number | null;
  slidingScaleMin?: number;
  slidingScaleMax?: number;
  sliderConfig?: LegacySliderConfig;
}): void {
  validateLegacyCentsArg(args.price, 'Price', 'price');
  validateLegacyCentsArg(
    args.supporterDefaultPrice,
    'Supporter default price',
    'supporterDefaultPrice',
  );
  const min = args.sliderConfig?.min ?? args.slidingScaleMin;
  const max = args.sliderConfig?.max ?? args.slidingScaleMax;
  validateLegacyCentsArg(min, 'Sliding scale minimum', 'slidingScaleMin');
  validateLegacyCentsArg(max, 'Sliding scale maximum', 'slidingScaleMax');
  if (min !== undefined && max !== undefined && max < min) {
    throwInvalidInput('Sliding scale maximum must be at least the minimum', {
      field: 'slidingScaleMax',
    });
  }
}

function assertEventTiersReachMinPaidOrder(
  tiers: ReadonlyArray<EventTicketTier>,
  limits: {totalTickets: number; maxTicketsPerUser?: number},
): void {
  const perOrderCap = Math.min(
    limits.totalTickets,
    limits.maxTicketsPerUser ?? DEFAULT_MAX_TICKETS_PER_USER,
  );
  for (let i = 0; i < tiers.length; i += 1) {
    const tier = tiers[i];
    if (tier.salesStopped) continue;
    const tierMaxQty =
      tier.limit !== undefined
        ? Math.min(perOrderCap, tier.limit)
        : perOrderCap;
    if (!canTierReachMinPaidOrder(tier, tierMaxQty)) {
      throwInvalidInput(
        `Paid tier "${tier.name}" cannot reach the $${(MIN_STRIPE_CHARGE_CENTS / 100).toFixed(2)} minimum checkout amount with the current ticket limits`,
        {
          field: 'ticketTiers',
          tierIndex: i,
          tierField: 'pricing',
        },
      );
    }
  }
}

export function hasLegacyPricingUpdate(args: UpdateEventInput): boolean {
  return (
    args.price !== undefined ||
    args.supporterDefaultPrice !== undefined ||
    args.slidingScaleEnabled !== undefined ||
    args.slidingScaleMin !== undefined ||
    args.slidingScaleMax !== undefined ||
    args.sliderConfig !== undefined
  );
}

export function validateCreateEventInput(args: CreateEventInput) {
  validateBaseEventWriteInput(args);
  if (args.ticketTiers === undefined) {
    validateLegacyPricingArgs(args);
  }
  if (args.endDate !== undefined) {
    assertEventEndAfterStart(args.date, args.endDate);
  }
}

/**
 * Requires the end instant to be strictly after the event start and no more
 * than MAX_EVENT_DURATION_DAYS later. The upper bound is a data-integrity guard
 * (see MAX_EVENT_DURATION_DAYS): a typo'd far-future endDate would otherwise
 * keep the event flagged "ongoing" forever. Formats are validated separately
 * (validateISODate); legacy date-key starts resolve to event-local midnight
 * via eventStartInstantMs.
 */
export function assertEventEndAfterStart(
  startsAtUtc: string,
  endsAtUtc: string,
): void {
  const startMs = eventStartInstantMs(startsAtUtc);
  const endMs = parseUtcInstant(endsAtUtc)?.getTime() ?? null;
  if (startMs === null || endMs === null) {
    return;
  }
  if (endMs <= startMs) {
    throwInvalidInput('End date must be after the event start', {
      field: 'endDate',
    });
  }
  if (endMs - startMs > MAX_EVENT_DURATION_MS) {
    throwInvalidInput(
      `End date must be within ${MAX_EVENT_DURATION_DAYS} days of the event start`,
      {field: 'endDate'},
    );
  }
}

export function validateUpdateEventInput(args: UpdateEventInput) {
  validateBaseEventWriteInput(args);
  if (args.ticketTiers === undefined && hasLegacyPricingUpdate(args)) {
    validateLegacyPricingArgs(args);
  }

  if (
    args.resaleFeePct !== undefined &&
    (args.resaleFeePct < 0 || args.resaleFeePct > 100)
  ) {
    throwInvalidInput('Resale fee percentage must be between 0 and 100', {
      field: 'resaleFeePct',
    });
  }
}

/**
 * Removes the legacy pricing columns. Applied whenever an event's
 * `ticketTiers` are written, so an event never carries both forms.
 */
const CLEARED_LEGACY_PRICING_FIELDS = {
  price: undefined,
  slidingScaleEnabled: undefined,
  slidingScaleMin: undefined,
  slidingScaleMax: undefined,
  supporterDefaultPrice: undefined,
} satisfies Partial<Doc<'events'>>;

export function toEventCreateFields(
  args: CreateEventInput,
  ticketTiers: EventTicketTier[],
): EventCreateFields {
  const {
    announcement: _announcement,
    ticketTiers: _tierInputs,
    price: _price,
    supporterDefaultPrice: _supporterDefaultPrice,
    sliderConfig: _sliderConfig,
    ...rest
  } = args;

  return {...rest, ticketTiers};
}

export function toEventUpdatePatch(
  args: UpdateEventInput,
  ticketTiers: EventTicketTier[] | undefined,
): EventUpdatePatch {
  const {
    organizerId,
    ticketSalesStatus,
    endDate,
    description,
    location,
    maxTicketsPerUser,
    ticketTiers: _tierInputs,
    announcement: _announcement,
    price: _price,
    supporterDefaultPrice: _supporterDefaultPrice,
    slidingScaleEnabled: _slidingScaleEnabled,
    slidingScaleMin: _slidingScaleMin,
    slidingScaleMax: _slidingScaleMax,
    sliderConfig: _sliderConfig,
    ...rest
  } = args;
  const updates: Partial<Doc<'events'>> = {...rest};

  // `null` (clear) on these optional fields is handled by the update handler as
  // an explicit field removal; the generic patch only carries new values so it
  // still benefits from pruneNoopEventPatch and never writes `null` into a
  // string/number column.
  if (typeof endDate === 'string') {
    updates.endDate = endDate;
  }
  if (typeof description === 'string') {
    updates.description = description;
  }
  if (typeof location === 'string') {
    updates.location = location;
  }
  if (typeof maxTicketsPerUser === 'number') {
    updates.maxTicketsPerUser = maxTicketsPerUser;
  }

  if (ticketTiers !== undefined) {
    updates.ticketTiers = ticketTiers;
  }
  if (organizerId !== undefined) {
    updates.organizerId = organizerId;
  }
  if (ticketSalesStatus !== undefined) {
    updates.ticketSalesStatus = ticketSalesStatus;
  }

  return updates;
}

export async function prepareEventCreateFields(
  db: MutationCtx['db'],
  uploaderUserId: Id<'users'>,
  args: CreateEventInput,
): Promise<EventCreateFields> {
  validateCreateEventInput(args);
  const usingLegacyAdapter = args.ticketTiers === undefined;
  const tierInputs: TicketTierInput[] =
    args.ticketTiers ??
    deriveLegacyTicketTiers({
      price: args.price ?? 0,
      supporterDefaultPrice: args.supporterDefaultPrice,
      slidingScaleEnabled: args.sliderConfig?.enabled,
      slidingScaleMin: args.sliderConfig?.min,
      slidingScaleMax: args.sliderConfig?.max,
    });
  const ticketTiers = await prepareEventTicketTiers(db, {
    existingEvent: null,
    tiers: tierInputs,
    allowDerivedLegacyIds: usingLegacyAdapter,
  });
  assertEventTiersReachMinPaidOrder(ticketTiers, {
    totalTickets: args.totalTickets,
    maxTicketsPerUser: args.maxTicketsPerUser,
  });

  if (args.poster) {
    await assertUploadConfirmed(db, args.poster, 'poster', uploaderUserId);
  }

  return toEventCreateFields(args, ticketTiers);
}

function areTicketTierPricingsEqual(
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
 * Key-order-independent structural equality for stored vs normalized tier
 * lists. Real Convex reads documents with keys sorted lexicographically while
 * `normalizeTicketTier` constructs objects in insertion order, so
 * `JSON.stringify` would report false diffs on any tier with optional fields.
 */
export function areEventTicketTiersEqual(
  a: ReadonlyArray<EventTicketTier>,
  b: ReadonlyArray<EventTicketTier>,
): boolean {
  if (a.length !== b.length) return false;
  return a.every((tierA, i) => {
    const tierB = b[i];
    return (
      tierA.id === tierB.id &&
      tierA.name === tierB.name &&
      tierA.description === tierB.description &&
      tierA.details === tierB.details &&
      tierA.limit === tierB.limit &&
      tierA.salesStopped === tierB.salesStopped &&
      areTicketTierPricingsEqual(tierA.pricing, tierB.pricing)
    );
  });
}

/**
 * Builds the patch for an event update. When the update carries `ticketTiers`
 * and they differ from what the event resolves to today, the patch sets the
 * new list; `legacyPricingCleared` then tells the caller to also drop the
 * legacy pricing columns (see `clearLegacyPricingFields`).
 */
export async function prepareEventUpdateFields(
  db: MutationCtx['db'],
  uploaderUserId: Id<'users'>,
  event: Doc<'events'>,
  args: UpdateEventInput,
): Promise<EventUpdatePatch> {
  validateUpdateEventInput(args);

  let ticketTiers: EventTicketTier[] | undefined;
  let effectiveTiersForValidation: ReadonlyArray<EventTicketTier> | undefined;
  const usingLegacyAdapter =
    args.ticketTiers === undefined && hasLegacyPricingUpdate(args);
  let effectiveTierInputs: TicketTierInput[] | undefined = args.ticketTiers;
  if (usingLegacyAdapter) {
    const existingTiers = resolveEventTicketTiers(event);
    if (existingTiers.some((tier) => !isLegacyTicketTierId(tier.id))) {
      throwInvalidInput(
        'Cannot update legacy pricing fields on an event with custom ticket tiers; send ticketTiers instead',
        {field: 'ticketTiers'},
      );
    }
    const currentLegacy = projectLegacyPricingFields(event, existingTiers);
    const existingById = new Map(existingTiers.map((tier) => [tier.id, tier]));
    const nextSlidingScaleEnabled =
      args.sliderConfig?.enabled ??
      args.slidingScaleEnabled ??
      currentLegacy.slidingScaleEnabled;
    const suppliedCommunityMin = args.sliderConfig?.min ?? args.slidingScaleMin;
    const suppliedCommunityMax = args.sliderConfig?.max ?? args.slidingScaleMax;
    if (
      nextSlidingScaleEnabled === true &&
      !existingById.has('notaflof') &&
      suppliedCommunityMin === undefined
    ) {
      throwInvalidInput(
        'Sliding scale minimum is required when enabling Community pricing',
        {field: 'slidingScaleMin'},
      );
    }
    const derivedTiers = deriveLegacyTicketTiers({
      price: args.price ?? currentLegacy.price,
      supporterDefaultPrice:
        args.supporterDefaultPrice === null
          ? undefined
          : (args.supporterDefaultPrice ?? currentLegacy.supporterDefaultPrice),
      slidingScaleEnabled: nextSlidingScaleEnabled,
      slidingScaleMin: suppliedCommunityMin ?? currentLegacy.slidingScaleMin,
      slidingScaleMax: suppliedCommunityMax ?? currentLegacy.slidingScaleMax,
    });
    const editedRegular = args.price !== undefined;
    const editedSupporter =
      args.price !== undefined || args.supporterDefaultPrice !== undefined;
    const editedCommunityPricing =
      suppliedCommunityMin !== undefined || suppliedCommunityMax !== undefined;
    // Preserve per-tier controls the legacy editor payload cannot express
    // (limit, salesStopped, custom labels/copy) AND preserve untouched tiers'
    // canonical pricing (e.g. custom supporter maxCents/defaultCents).
    effectiveTierInputs = derivedTiers.map((tier) => {
      const existing = existingById.get(tier.id);
      if (!existing) return tier;
      const keepExistingPricing =
        (tier.id === 'regular' && !editedRegular) ||
        (tier.id === 'supporter' && !editedSupporter) ||
        (tier.id === 'notaflof' && !editedCommunityPricing);
      return {
        ...tier,
        ...(keepExistingPricing ? {pricing: existing.pricing} : {}),
        name: existing.name,
        ...(existing.description !== undefined
          ? {description: existing.description}
          : {}),
        ...(existing.details !== undefined ? {details: existing.details} : {}),
        ...(existing.limit !== undefined ? {limit: existing.limit} : {}),
        ...(existing.salesStopped === true ? {salesStopped: true} : {}),
      };
    });
  }

  if (effectiveTierInputs !== undefined) {
    const nextTiers = await prepareEventTicketTiers(db, {
      existingEvent: event,
      tiers: effectiveTierInputs,
      allowDerivedLegacyIds: usingLegacyAdapter,
    });
    effectiveTiersForValidation = nextTiers;
    // Skip the write when nothing changed and the event already stores tiers.
    const unchanged =
      event.ticketTiers !== undefined &&
      areEventTicketTiersEqual(event.ticketTiers, nextTiers);
    ticketTiers = unchanged ? undefined : nextTiers;
  }

  if (
    effectiveTiersForValidation !== undefined ||
    args.totalTickets !== undefined ||
    args.maxTicketsPerUser !== undefined
  ) {
    assertEventTiersReachMinPaidOrder(
      effectiveTiersForValidation ?? resolveEventTicketTiers(event),
      {
        totalTickets: args.totalTickets ?? event.totalTickets,
        maxTicketsPerUser:
          args.maxTicketsPerUser === null
            ? undefined
            : (args.maxTicketsPerUser ?? event.maxTicketsPerUser),
      },
    );
  }

  if (args.poster) {
    await assertUploadConfirmed(db, args.poster, 'poster', uploaderUserId);
  }

  return toEventUpdatePatch(args, ticketTiers);
}

/**
 * Adds removal of the legacy pricing columns to a patch that writes
 * `ticketTiers`. Must run after `pruneNoopEventPatch`, which drops the
 * `undefined` values `ctx.db.patch` uses to delete a field.
 */
export function clearLegacyPricingFields(patch: Partial<Doc<'events'>>): void {
  if (patch.ticketTiers !== undefined) {
    Object.assign(patch, CLEARED_LEGACY_PRICING_FIELDS);
  }
}
