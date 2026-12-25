import {
  combineLocalEventDateTime,
  formatDateYmd,
  formatEventTimeInput,
  parseEventDateInEventTimeZone,
} from '@/features/admin/utils/event-date.utils';
import {type PublishedEvent} from '@/features/admin/components/event-publish-dialog/event-publish-dialog.component';
import {type EditableEvent} from '@/core/models/event.types';
import {
  EVENT_VISIBILITY,
  type EventVisibility,
} from '@shared/domain/event-visibility';
import {logger} from '@/utils/logger';
import {getTodayInEventTimeZone} from '@/utils/event-date-format';
import {
  DEFAULT_TICKET_TIERS,
  listTicketTierErrors,
  validateTicketTierPricing,
  type EventTicketTier,
  type TicketTierErrorCode,
  type TicketTierId,
  type TicketTierInput,
  type TicketTierPricing,
  type TicketTierTemplate,
  type TicketTierValidationError,
} from '@shared/domain/ticket-tier';
import {estimateOrganizerTakeCents} from '@shared/pricing/fees';

/**
 * Pure form-model helpers for the event editor: the string-based form shape,
 * USD/whole-number parsing, and the mapping between a loaded event and the
 * editable model. Kept in a sibling module so the component file stays within
 * its size budget and these functions can be unit-tested in isolation.
 */

export interface EventFormModel {
  title: string;
  date: Date | null;
  time: string;
  endDate: Date | null;
  endTime: string;
  location: string;
  description: string;
  totalTickets: string; // String for input compatibility
  maxTicketsPerUser: string;
  organizerId: string;
  visibility: EventVisibility;
}

export interface LoadedEventState {
  event: EditableEvent;
  currentPosterUrl: string | null;
  eventModel: EventFormModel;
  ticketTiers: TicketTierDraft[];
}

export interface EventEditorSourceState {
  id: string | undefined;
  loadedState: LoadedEventState | undefined;
  createOrganizerId: string;
}

const STRICT_USD_AMOUNT_PATTERN = /^(?:\d+|\d+\.\d{1,2}|\.\d{1,2})$/;
const INVALID_USD_AMOUNT_MESSAGE = 'Use a dollar amount like 20 or 20.00';

export type StrictUsdParseResult =
  | {valid: true; cents: number}
  | {valid: false; reason: 'blank' | 'negative' | 'invalid'};

export function startOfToday(): Date {
  return getTodayInEventTimeZone();
}

export function createEmptyEventFormModel(organizerId = ''): EventFormModel {
  return {
    title: '',
    date: null,
    time: '20:00',
    endDate: null,
    endTime: '',
    location: '',
    description: '',
    totalTickets: '100',
    maxTicketsPerUser: '4',
    organizerId,
    visibility: 'private',
  };
}

export function parseStrictUsdCents(value: string): StrictUsdParseResult {
  const trimmed = value.trim();
  if (trimmed === '') {
    return {valid: false, reason: 'blank'};
  }

  if (trimmed.startsWith('-')) {
    return {valid: false, reason: 'negative'};
  }

  if (!STRICT_USD_AMOUNT_PATTERN.test(trimmed)) {
    return {valid: false, reason: 'invalid'};
  }

  const [dollarsPart, centsPart = ''] = trimmed.split('.');
  const dollars = dollarsPart === '' ? 0 : Number(dollarsPart);
  const cents = Number(centsPart.padEnd(2, '0'));
  return {valid: true, cents: dollars * 100 + cents};
}

export function invalidUsdAmountError(
  value: string,
): {kind: string; message: string} | null {
  const parsed = parseStrictUsdCents(value);
  if (parsed.valid || parsed.reason === 'blank') {
    return null;
  }

  if (parsed.reason === 'negative') {
    return {
      kind: 'negativePrice',
      message: 'Price cannot be negative',
    };
  }

  return {
    kind: 'invalidDecimal',
    message: INVALID_USD_AMOUNT_MESSAGE,
  };
}

export function parseOptionalWholeNumber(value: string): number | undefined {
  const trimmed = value.trim();
  return trimmed === '' ? undefined : Math.trunc(Number(trimmed));
}

export function buildEventFormModel(evt: EditableEvent): EventFormModel {
  const parsedDate = parseEventDateInEventTimeZone(evt.date);

  if (!parsedDate) {
    logger.warn(
      '[EventEditor] Event date could not be parsed, form will be invalid:',
      evt.date,
    );
  }

  return {
    title: evt.title,
    date: parsedDate,
    time: formatEventTimeInput(evt.date),
    endDate: evt.endDate ? parseEventDateInEventTimeZone(evt.endDate) : null,
    endTime: evt.endDate ? formatEventTimeInput(evt.endDate) : '',
    location: evt.location || '',
    description: evt.description || '',
    totalTickets: String(evt.totalTickets ?? 100),
    maxTicketsPerUser:
      evt.maxTicketsPerUser !== undefined ? String(evt.maxTicketsPerUser) : '',
    organizerId: evt.organizerId ?? '',
    visibility: evt.visibility ?? 'private',
  };
}

export function resolveFormModelFromSource(
  source: EventEditorSourceState,
  previous?: {source: EventEditorSourceState; value: EventFormModel},
): EventFormModel {
  if (source.loadedState) {
    return source.loadedState.eventModel;
  }

  if (!source.id) {
    if (!previous || previous.source.id !== undefined) {
      return createEmptyEventFormModel(source.createOrganizerId);
    }

    if (
      !previous.value.organizerId &&
      previous.source.createOrganizerId !== source.createOrganizerId &&
      source.createOrganizerId
    ) {
      return {...previous.value, organizerId: source.createOrganizerId};
    }

    return previous.value;
  }

  return previous?.value ?? createEmptyEventFormModel(source.createOrganizerId);
}

export function humanizeSaveError(message: string | null): string | null {
  const knownMessages: Record<string, string> = {
    scheduled_too_far: 'Choose a send time within the next 90 days.',
    scheduled_too_soon: 'Choose a send time at least 1 minute from now.',
  };

  return message ? (knownMessages[message] ?? message) : null;
}

/**
 * The event fields a save sends, built from the form. `base` holds present
 * values only, which is all a create sends. `clears` holds the explicit
 * `null`s an update adds so emptied optional fields clear their stored value.
 */
export function eventSaveArgs(
  model: EventFormModel,
  date: Date,
  status: 'draft' | 'published',
  announcement: PublishedEvent | undefined,
) {
  const maxTicketsPerUser = parseOptionalWholeNumber(model.maxTicketsPerUser);
  const endDate =
    model.endDate && model.endTime
      ? formatDateYmd(combineLocalEventDateTime(model.endDate, model.endTime))
      : undefined;
  const location = model.location.trim();
  const description = model.description.trim();
  return {
    base: {
      title: model.title,
      date: formatDateYmd(combineLocalEventDateTime(date, model.time)),
      ...(endDate !== undefined ? {endDate} : {}),
      ...(location ? {location} : {}),
      ...(description ? {description} : {}),
      totalTickets: Math.trunc(Number(model.totalTickets)),
      ...(maxTicketsPerUser !== undefined ? {maxTicketsPerUser} : {}),
      status,
      visibility: model.visibility,
      announcement: status === 'published' ? announcement : undefined,
    },
    clears: {
      ...(endDate === undefined ? {endDate: null} : {}),
      ...(location ? {} : {location: null}),
      ...(description ? {} : {description: null}),
      ...(maxTicketsPerUser === undefined ? {maxTicketsPerUser: null} : {}),
    },
  };
}

// ── Ticket tiers ──────────────────────────────────────────────────────

/** Shown for a saved tier whose sold count the server has not built yet. */
export const SALES_NOT_COUNTED = 'sales not counted yet';

/**
 * One ticket tier as the editor holds it. Amounts stay strings so inputs keep
 * exactly what the organizer typed; they become cents only on validate/save.
 *
 * Tiers are held outside `eventForm` as a plain signal array: validation runs
 * through the shared backend validator (`listTicketTierErrors`), dirty tracking
 * uses normalized equality (`ticketTierDraftsEqual`), and the open tier form is
 * mounted/unmounted on demand inside the accordion row.
 */
export interface TicketTierDraft {
  /** Client-only `@for` track key. Never sent to the backend. */
  key: string;
  /** Backend id, present for tiers loaded from a saved event. */
  id?: TicketTierId;
  name: string;
  /**
   * Whether buyers see the subtext line. Turning it off keeps the typed text
   * in the draft, so turning it back on before saving restores it.
   */
  showDescription: boolean;
  /** Subtext under the tier name at checkout. */
  description: string;
  /** Longer note shown once the buyer selects the tier. Blank means none. */
  details: string;
  pricingKind: TicketTierPricing['kind'];
  /** Fixed price, in dollars. */
  price: string;
  /** Range minimum, in dollars. */
  minPrice: string;
  /** Range maximum, in dollars. Blank means open-ended. */
  maxPrice: string;
  /** Where checkout starts a range, in dollars. Blank starts at the minimum. */
  defaultPrice: string;
  /** Per-tier ticket cap. Blank means only event capacity applies. */
  limit: string;
  /** The organizer stopped sales of this tier. Saved only when true. */
  salesStopped: boolean;
  /**
   * Only vetted members can buy this tier. Saved as `visibility:
   * 'public_viewable'` and only when true; it narrows a public event only.
   */
  vettedOnly: boolean;
}

/** Text fields of a draft the tier list edits in place. */
export type TicketTierDraftTextField = Exclude<
  keyof TicketTierDraft,
  | 'key'
  | 'id'
  | 'pricingKind'
  | 'showDescription'
  | 'salesStopped'
  | 'vettedOnly'
>;

let ticketTierDraftKeySeq = 0;

function nextTicketTierDraftKey(): string {
  ticketTierDraftKeySeq += 1;
  return `new-${ticketTierDraftKeySeq}`;
}

/** "20" for whole dollars, "25.50" otherwise, so saved cents reload as typed. */
function centsToDollarInput(cents: number): string {
  return cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2);
}

/** Draft for a saved tier (keeps its id) or a template (gets a fresh key). */
export function ticketTierToDraft(
  tier: EventTicketTier | TicketTierTemplate,
): TicketTierDraft {
  const id = 'id' in tier ? tier.id : undefined;
  const {pricing} = tier;
  return {
    key: id ?? nextTicketTierDraftKey(),
    ...(id !== undefined ? {id} : {}),
    name: tier.name,
    showDescription: tier.description !== undefined,
    description: tier.description ?? '',
    details: tier.details ?? '',
    pricingKind: pricing.kind,
    price:
      pricing.kind === 'fixed' ? centsToDollarInput(pricing.priceCents) : '',
    minPrice:
      pricing.kind === 'range' ? centsToDollarInput(pricing.minCents) : '',
    maxPrice:
      pricing.kind === 'range' && pricing.maxCents !== undefined
        ? centsToDollarInput(pricing.maxCents)
        : '',
    defaultPrice:
      pricing.kind === 'range' && pricing.defaultCents !== undefined
        ? centsToDollarInput(pricing.defaultCents)
        : '',
    limit: tier.limit !== undefined ? String(tier.limit) : '',
    salesStopped: tier.salesStopped === true,
    vettedOnly: tier.visibility === EVENT_VISIBILITY.PUBLIC_VIEWABLE,
  };
}

export function createTicketTierDrafts(
  tiers: readonly (EventTicketTier | TicketTierTemplate)[],
): TicketTierDraft[] {
  return tiers.map(ticketTierToDraft);
}

export function createDefaultTicketTierDrafts(): TicketTierDraft[] {
  return createTicketTierDrafts(DEFAULT_TICKET_TIERS);
}

export function createBlankTicketTierDraft(): TicketTierDraft {
  return {
    key: nextTicketTierDraftKey(),
    name: '',
    showDescription: false,
    description: '',
    details: '',
    pricingKind: 'fixed',
    price: '',
    minPrice: '',
    maxPrice: '',
    defaultPrice: '',
    limit: '',
    salesStopped: false,
    vettedOnly: false,
  };
}

/** Mirrors {@link resolveFormModelFromSource} for the tier list. */
export function resolveTicketTierDraftsFromSource(
  source: EventEditorSourceState,
  previous?: {source: EventEditorSourceState; value: TicketTierDraft[]},
): TicketTierDraft[] {
  if (source.loadedState) {
    return source.loadedState.ticketTiers;
  }
  if (!source.id) {
    return previous && previous.source.id === undefined
      ? previous.value
      : createDefaultTicketTierDrafts();
  }
  return previous?.value ?? createDefaultTicketTierDrafts();
}

/**
 * An amount as it would save: cents when it parses, null when blank, and the
 * raw text otherwise, so an invalid edit never matches a valid amount. A
 * non-finite number counts as invalid: JSON would print it as null and match
 * a blank amount, and the shared validator rejects it anyway.
 */
function amountSignature(value: string): number | string | null {
  const parsed = parseStrictUsdCents(value);
  if (parsed.valid) {
    return Number.isFinite(parsed.cents) ? parsed.cents : `invalid:${value}`;
  }
  return parsed.reason === 'blank' ? null : `invalid:${value}`;
}

/** A limit as it would save, by the same rules as {@link amountSignature}. */
function limitSignature(value: string): number | string | null {
  const parsed = parseTicketTierLimit(value);
  if ('message' in parsed) return `invalid:${value}`;
  if (parsed.limit === undefined) return null;
  return Number.isFinite(parsed.limit) ? parsed.limit : `invalid:${value}`;
}

/**
 * What a draft would save as, ignoring the hidden inputs of the other pricing
 * kind. Normalized like {@link resolveTicketTierDrafts}: "20" and "20.00" are
 * the same price, and surrounding spaces do not count.
 */
function ticketTierDraftSignature(draft: TicketTierDraft): string {
  return JSON.stringify([
    draft.id ?? null,
    draft.name.trim(),
    draft.showDescription ? draft.description.trim() : '',
    draft.details.trim(),
    draft.pricingKind,
    amountSignature(
      draft.pricingKind === 'fixed' ? draft.price : draft.minPrice,
    ),
    draft.pricingKind === 'fixed' ? null : amountSignature(draft.maxPrice),
    draft.pricingKind === 'fixed' ? null : amountSignature(draft.defaultPrice),
    limitSignature(draft.limit),
    draft.salesStopped,
    draft.vettedOnly,
  ]);
}

export function ticketTierDraftsEqual(
  a: readonly TicketTierDraft[],
  b: readonly TicketTierDraft[],
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (draft, index) =>
        ticketTierDraftSignature(draft) === ticketTierDraftSignature(b[index]),
    )
  );
}

/** The price input a pricing problem belongs to. */
export type TicketTierPriceField = 'price' | 'min' | 'default' | 'max';

/** The shared tier rules, plus amounts the text inputs could not be read as. */
export type TicketTierDraftErrorCode =
  | TicketTierErrorCode
  | `${TicketTierPriceField}_${'blank' | 'negative' | 'unreadable'}`;

/** A shared validation error, or one from parsing a draft's text inputs. */
export interface TicketTierDraftError extends Omit<
  TicketTierValidationError,
  'code'
> {
  code: TicketTierDraftErrorCode;
}

export interface TicketTierPricingProblem {
  field: TicketTierPriceField;
  code: TicketTierDraftErrorCode;
  message: string;
  /** A required amount is blank, rather than filled in wrong. */
  incomplete: boolean;
}

function parseTierAmount(
  value: string,
  field: TicketTierPriceField,
  blankMessage: string,
): {cents: number} | TicketTierPricingProblem {
  const parsed = parseStrictUsdCents(value);
  if (parsed.valid) return {cents: parsed.cents};
  if (parsed.reason === 'blank') {
    return {
      field,
      code: `${field}_blank`,
      message: blankMessage,
      incomplete: true,
    };
  }
  return {
    field,
    code:
      parsed.reason === 'negative'
        ? `${field}_negative`
        : `${field}_unreadable`,
    message:
      invalidUsdAmountError(value)?.message ?? INVALID_USD_AMOUNT_MESSAGE,
    incomplete: false,
  };
}

/** Parses the amounts in the order the form shows them: min, default, max. */
function parseTicketTierPricing(
  draft: TicketTierDraft,
): TicketTierPricing | TicketTierPricingProblem {
  if (draft.pricingKind === 'fixed') {
    const price = parseTierAmount(draft.price, 'price', 'Enter a price');
    return 'cents' in price ? {kind: 'fixed', priceCents: price.cents} : price;
  }

  const min = parseTierAmount(draft.minPrice, 'min', 'Enter a minimum');
  if (!('cents' in min)) return min;
  let defaultCents: number | undefined;
  if (draft.defaultPrice.trim() !== '') {
    const amount = parseTierAmount(
      draft.defaultPrice,
      'default',
      'Enter a default',
    );
    if (!('cents' in amount)) return amount;
    defaultCents = amount.cents;
  }
  let maxCents: number | undefined;
  if (draft.maxPrice.trim() !== '') {
    const amount = parseTierAmount(draft.maxPrice, 'max', 'Enter a maximum');
    if (!('cents' in amount)) return amount;
    maxCents = amount.cents;
  }
  return {
    kind: 'range',
    minCents: min.cents,
    ...(maxCents !== undefined ? {maxCents} : {}),
    ...(defaultCents !== undefined ? {defaultCents} : {}),
  };
}

/**
 * Which input a shared-rule pricing problem belongs to. Re-runs the shared
 * check on growing parts of the range instead of reading its message, so new
 * shared rules land on the right input without a change here.
 */
function sharedPricingProblemField(
  pricing: TicketTierPricing,
): TicketTierPriceField {
  if (pricing.kind === 'fixed') return 'price';
  const {minCents, maxCents} = pricing;
  if (validateTicketTierPricing({kind: 'range', minCents})) return 'min';
  if (
    maxCents !== undefined &&
    validateTicketTierPricing({kind: 'range', minCents, maxCents})
  ) {
    return 'max';
  }
  return 'default';
}

/** Parse plus shared rules: valid pricing, or the first problem. */
function checkTicketTierPricing(
  draft: TicketTierDraft,
): TicketTierPricing | TicketTierPricingProblem {
  const pricing = parseTicketTierPricing(draft);
  if ('message' in pricing) return pricing;
  const error = validateTicketTierPricing(pricing);
  return error
    ? {field: sharedPricingProblemField(pricing), ...error, incomplete: false}
    : pricing;
}

/** First pricing problem of one draft and the input it belongs to, or null. */
export function ticketTierPricingProblem(
  draft: TicketTierDraft,
): TicketTierPricingProblem | null {
  const checked = checkTicketTierPricing(draft);
  return 'message' in checked ? checked : null;
}

const TIER_LIMIT_MESSAGE = 'Tier limit must be a whole number of at least 1';
const NUMERIC_PATTERN = /^-?\d+(?:\.\d+)?$/;

/** Blank → no limit; numeric → handed to shared validation; anything else fails here. */
function parseTicketTierLimit(
  value: string,
): {limit: number | undefined} | {message: string} {
  const trimmed = value.trim();
  if (trimmed === '') return {limit: undefined};
  return NUMERIC_PATTERN.test(trimmed)
    ? {limit: Number(trimmed)}
    : {message: TIER_LIMIT_MESSAGE};
}

/**
 * A draft's tier limit as a usable count, or null when blank or not one the
 * save accepts. Uses the save's parse, so "1e2" is no limit here either.
 */
export function parseTicketTierDraftLimit(value: string): number | null {
  const parsed = parseTicketTierLimit(value);
  if ('message' in parsed || parsed.limit === undefined) return null;
  return Number.isInteger(parsed.limit) && parsed.limit >= 1
    ? parsed.limit
    : null;
}

const TIER_ERROR_FIELD_ORDER: Record<
  TicketTierValidationError['field'],
  number
> = {tiers: 0, name: 1, pricing: 2, limit: 3, description: 4, details: 5};

function isEarlierTierError(
  a: TicketTierDraftError,
  b: TicketTierDraftError,
): boolean {
  const indexA = a.index ?? -1;
  const indexB = b.index ?? -1;
  if (indexA !== indexB) return indexA < indexB;
  return TIER_ERROR_FIELD_ORDER[a.field] < TIER_ERROR_FIELD_ORDER[b.field];
}

export type TicketTierDraftsResult =
  | {valid: true; tiers: TicketTierInput[]}
  | {
      valid: false;
      /** The earliest problem, where a blocked save sends the organizer. */
      error: TicketTierDraftError;
      /** The list-level problem, then the first problem of each tier. */
      errors: TicketTierDraftError[];
    };

/**
 * Converts drafts to the backend's tier input and validates them with the
 * shared rules the backend also runs. Dollar strings that do not parse are
 * reported here; everything else comes from `listTicketTierErrors`. Each tier
 * reports its earliest problem, so every row that needs attention is marked;
 * `error` is the earliest in list order.
 */
export function resolveTicketTierDrafts(
  drafts: readonly TicketTierDraft[],
): TicketTierDraftsResult {
  const parseErrors: TicketTierDraftError[] = [];

  const tiers = drafts.map((draft, index): TicketTierInput => {
    const pricing = parseTicketTierPricing(draft);
    const limit = parseTicketTierLimit(draft.limit);
    if ('message' in pricing) {
      parseErrors.push({
        index,
        field: 'pricing',
        code: pricing.code,
        message: pricing.message,
      });
    }
    if ('message' in limit) {
      parseErrors.push({
        index,
        field: 'limit',
        code: 'limit_invalid',
        message: limit.message,
      });
    }
    const description = draft.showDescription ? draft.description.trim() : '';
    const details = draft.details.trim();
    return {
      ...(draft.id !== undefined ? {id: draft.id} : {}),
      name: draft.name.trim(),
      ...(description ? {description} : {}),
      ...(details ? {details} : {}),
      // A placeholder keeps shared validation running on the other fields;
      // the parse error above already blocks the save.
      pricing: 'message' in pricing ? {kind: 'fixed', priceCents: 0} : pricing,
      ...('limit' in limit && limit.limit !== undefined
        ? {limit: limit.limit}
        : {}),
      ...(draft.salesStopped ? {salesStopped: true} : {}),
      ...(draft.vettedOnly
        ? {visibility: EVENT_VISIBILITY.PUBLIC_VIEWABLE}
        : {}),
    };
  });

  // Earliest problem per tier (`null` key = the list), from both sources.
  const earliest = new Map<number | null, TicketTierDraftError>();
  for (const error of [...listTicketTierErrors(tiers), ...parseErrors]) {
    const current = earliest.get(error.index);
    if (!current || isEarlierTierError(error, current)) {
      earliest.set(error.index, error);
    }
  }
  const errors = [...earliest.values()].sort((a, b) =>
    isEarlierTierError(a, b) ? -1 : 1,
  );
  const [error] = errors;

  return error ? {valid: false, error, errors} : {valid: true, tiers};
}

const USD_WITH_CENTS = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});

/** "$25.00", or "free" for zero, so $0 reads the same in every price. */
function formatTierAmount(cents: number): string {
  return cents === 0 ? 'free' : USD_WITH_CENTS.format(cents / 100);
}

export type TicketTierDraftPricingSummary =
  | {
      complete: true;
      /** What buyers pay, for the tier form: "$25.00", "free", "$60.00 or more, starts at $80.00". */
      buyersPay: string;
      /** The same without where checkout starts, for the collapsed row. */
      rowPrice: string;
    }
  | {
      complete: false;
      message: string;
      /** True when an amount is still blank; false when one is filled in wrong. */
      incomplete: boolean;
    };

/**
 * Plain-language pricing of one draft, or why it cannot be priced yet. Uses the
 * same parse as {@link resolveTicketTierDrafts}, so it never disagrees with it.
 */
export function describeTicketTierDraftPricing(
  draft: TicketTierDraft,
): TicketTierDraftPricingSummary {
  const pricing = checkTicketTierPricing(draft);
  if ('message' in pricing) {
    return {
      complete: false,
      message: pricing.message,
      incomplete: pricing.incomplete,
    };
  }
  if (pricing.kind === 'fixed') {
    const text = formatTierAmount(pricing.priceCents);
    return {complete: true, buyersPay: text, rowPrice: text};
  }
  const min = formatTierAmount(pricing.minCents);
  const rowPrice =
    pricing.maxCents === undefined
      ? `${min} or more`
      : `${min} to ${formatTierAmount(pricing.maxCents)}`;
  const startsAt =
    pricing.defaultCents === undefined ||
    pricing.defaultCents === pricing.minCents
      ? ''
      : `, starts at ${formatTierAmount(pricing.defaultCents)}`;
  return {complete: true, buyersPay: `${rowPrice}${startsAt}`, rowPrice};
}

/**
 * What the organizer keeps from a one-ticket order at this draft's price:
 * "$4.45", "$56.76 or more", "$18.72 to $94.80". Null while the price is not
 * valid, and for a tier that is always free.
 */
export function describeTicketTierDraftTake(
  draft: TicketTierDraft,
  organizer: {isPlatformOrganizer: boolean},
): string | null {
  const pricing = checkTicketTierPricing(draft);
  if ('message' in pricing) return null;
  if (pricing.kind === 'fixed' && pricing.priceCents === 0) return null;
  const take = (cents: number) =>
    USD_WITH_CENTS.format(estimateOrganizerTakeCents(cents, organizer) / 100);
  if (pricing.kind === 'fixed') return take(pricing.priceCents);
  return pricing.maxCents === undefined
    ? `${take(pricing.minCents)} or more`
    : `${take(pricing.minCents)} to ${take(pricing.maxCents)}`;
}

/** Per-tier inputs for {@link ticketTierCapacityWarnings}. */
export interface TicketTierCapacityInput {
  /** Parsed tier limit, or null for none. */
  limit: number | null;
  /** Tickets sold, or null while the count is not known. */
  soldCount: number | null;
  salesStopped: boolean;
}

/** Event capacity from the total tickets field, or null when it is not a usable count. */
export function parseTotalTickets(
  value: string | number | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  const capacity = Number(trimmed);
  return trimmed !== '' && Number.isInteger(capacity) && capacity >= 1
    ? capacity
    : null;
}

/**
 * Non-blocking notes about one tier's limit: above event capacity, or below
 * what the tier already sold. The server accepts both.
 */
export function ticketTierLimitWarnings(
  tier: TicketTierCapacityInput,
  capacity: number | null,
): string[] {
  const warnings: string[] = [];
  if (tier.limit === null) return warnings;
  if (capacity !== null && tier.limit > capacity) {
    warnings.push(
      `tier limit is above the event's ${capacity} total tickets. the event sells out first.`,
    );
  }
  if (tier.soldCount !== null && tier.limit < tier.soldCount) {
    warnings.push(
      `tier limit is below the ${tier.soldCount} already sold. this tier will not sell more; sold tickets stay valid.`,
    );
  }
  return warnings;
}

/**
 * Tickets no tier can sell: only when every on-sale tier has a limit and
 * those limits, plus what stopped tiers already sold, fall short of capacity.
 * Null while any sold count is unknown, since that count could change the
 * shortfall.
 */
export function unsellableTicketCount(
  tiers: readonly TicketTierCapacityInput[],
  capacity: number | null,
): {sellable: number; unsellable: number} | null {
  if (capacity === null) return null;
  const onSale = tiers.filter((tier) => !tier.salesStopped);
  if (
    onSale.length === 0 ||
    onSale.some((tier) => tier.limit === null) ||
    tiers.some((tier) => tier.soldCount === null)
  ) {
    return null;
  }
  const sellable = tiers.reduce(
    (total, tier) =>
      total +
      (tier.salesStopped
        ? (tier.soldCount ?? 0)
        : Math.max(tier.limit ?? 0, tier.soldCount ?? 0)),
    0,
  );
  return sellable < capacity
    ? {sellable, unsellable: capacity - sellable}
    : null;
}

/**
 * How many tiers on sale only vetted members can buy. On a public event,
 * `all` means nobody else can buy a ticket.
 */
export function vettedOnlyTierShare(
  tiers: readonly Pick<TicketTierDraft, 'salesStopped' | 'vettedOnly'>[],
): 'none' | 'some' | 'all' {
  const onSale = tiers.filter((tier) => !tier.salesStopped);
  const vettedOnly = onSale.filter((tier) => tier.vettedOnly).length;
  if (vettedOnly === 0) return 'none';
  return vettedOnly === onSale.length ? 'all' : 'some';
}

export const UNTITLED_TICKET_TIER_NAME = 'untitled tier';

function previewCents(value: string): number {
  const parsed = parseStrictUsdCents(value);
  return parsed.valid ? parsed.cents : 0;
}

/**
 * Lenient conversion for the buyer preview. Never throws on half-typed input:
 * an amount that does not parse previews as 0, a blank name as "untitled
 * tier", a maximum that is blank or does not parse as open-ended, and a
 * default that is blank, does not parse, or sits outside the range as none.
 */
export function toPreviewTicketTiers(
  drafts: readonly TicketTierDraft[],
): {key: string; tier: TicketTierInput}[] {
  return drafts.map((draft) => {
    const minCents = previewCents(draft.minPrice);
    const max = parseStrictUsdCents(draft.maxPrice);
    const maxCents = max.valid ? max.cents : undefined;
    const defaultAmount = parseStrictUsdCents(draft.defaultPrice);
    const defaultInRange =
      defaultAmount.valid &&
      defaultAmount.cents >= minCents &&
      (maxCents === undefined || defaultAmount.cents <= maxCents);
    const pricing: TicketTierPricing =
      draft.pricingKind === 'fixed'
        ? {kind: 'fixed', priceCents: previewCents(draft.price)}
        : {
            kind: 'range',
            minCents,
            ...(maxCents !== undefined ? {maxCents} : {}),
            ...(defaultInRange ? {defaultCents: defaultAmount.cents} : {}),
          };
    const description = draft.showDescription ? draft.description.trim() : '';
    const details = draft.details.trim();
    const limit = parseTicketTierDraftLimit(draft.limit);
    return {
      key: draft.key,
      tier: {
        ...(draft.id !== undefined ? {id: draft.id} : {}),
        name: draft.name.trim() || UNTITLED_TICKET_TIER_NAME,
        ...(description ? {description} : {}),
        ...(details ? {details} : {}),
        pricing,
        ...(limit !== null ? {limit} : {}),
        ...(draft.salesStopped ? {salesStopped: true} : {}),
        ...(draft.vettedOnly
          ? {visibility: EVENT_VISIBILITY.PUBLIC_VIEWABLE}
          : {}),
      },
    };
  });
}
