import {v} from 'convex/values';
import type {Id} from '../_generated/dataModel';
import type {MutationCtx} from '../_generated/server';
import {assertCommunityNotDraft} from '../lib/events/community_guards';
import {
  toEventCreateFields,
  validateCreateEventInput,
  type CreateEventInput,
} from '../lib/events/writes';
import {deriveLegacyTicketTiers} from '../lib/events/ticket_tiers';
import {throwInvalidInput} from '../lib/errors';
import {
  eventTicketTierValidator,
  ticketTierCountValidator,
  ticketTierIdValidator,
} from '../lib/validators/ticketing';
import {
  LEGACY_TICKET_TIER_IDS,
  validateTicketTiers,
  type EventTicketTier,
  type TicketTierId,
} from '@shared/domain/ticket-tier';
import {canonicalEventDocValidator} from '../lib/events/validators';
import {toEventDocShape} from '../lib/events/read_models';
import {
  eventStatusValidator,
  eventVisibilityValidator,
  ticketSalesStatusValidator,
} from '../lib/validators/events';
import type {EventStatus} from '@shared/domain/event-status';
import type {EventVisibility} from '@shared/domain/event-visibility';
import {testingMutation, testingQuery} from './wrappers';

const seedEventArgsValidator = {
  title: v.string(),
  date: v.string(),
  endDate: v.optional(v.string()),
  /**
   * Shorthand for the classic tier set: a regular tier at `price`, a supporter
   * tier, and a community tier when `slidingScaleEnabled`. The seeded tiers get
   * the ids 'regular', 'supporter', and 'notaflof'. Ignored when `ticketTiers`
   * is given; defaults to 0.
   */
  price: v.optional(v.number()),
  /** Explicit tiers, ids included, for tests of custom tiers and limits. */
  ticketTiers: v.optional(v.array(eventTicketTierValidator)),
  organizerId: v.id('organizers'),
  description: v.optional(v.string()),
  location: v.optional(v.string()),
  totalTickets: v.optional(v.number()),
  status: v.optional(eventStatusValidator),
  visibility: eventVisibilityValidator,
  ticketSalesStatus: ticketSalesStatusValidator,
  supporterDefaultPrice: v.optional(v.number()),
  maxTicketsPerUser: v.optional(v.number()),
  slidingScaleEnabled: v.optional(v.boolean()),
  slidingScaleMin: v.optional(v.number()),
  slidingScaleMax: v.optional(v.number()),
  resaleEnabled: v.optional(v.boolean()),
  resaleFeePct: v.optional(v.number()),
  soldCount: v.optional(v.number()),
  poster: v.optional(v.id('_storage')),
  paidOutAt: v.optional(v.number()),
} as const;

function applySeedEventDefaults(
  args: InsertSeedEventArgs,
): InsertSeedEventArgs {
  return {
    ...args,
    // E2E defaults — not set by shared function
    description: args.description ?? 'Seeded event for testing',
    location: args.location ?? 'Test Location',
    supporterDefaultPrice: args.supporterDefaultPrice ?? 0,
    maxTicketsPerUser: args.maxTicketsPerUser ?? 10,
    slidingScaleEnabled: args.slidingScaleEnabled ?? false,
    slidingScaleMin: args.slidingScaleMin ?? 0,
    slidingScaleMax: args.slidingScaleMax ?? 0,
    resaleEnabled: args.resaleEnabled ?? false,
  };
}

const CLASSIC_PHANTOM_TIER_IDS = [
  LEGACY_TICKET_TIER_IDS.regular,
  LEGACY_TICKET_TIER_IDS.supporter,
  LEGACY_TICKET_TIER_IDS.community,
];

// 70% to the first tier, 20% to the second, 10% to the third, rounded so the
// sum is preserved. With fewer than three tiers the leftover goes to the first.
// Exported for unit testing.
export function distributePhantomTiers(
  count: number,
  tierIds: ReadonlyArray<TicketTierId> = CLASSIC_PHANTOM_TIER_IDS,
): TicketTierId[] {
  const [first, second, third] = tierIds;
  if (first === undefined) return [];
  const secondCount = second === undefined ? 0 : Math.round(count * 0.2);
  const thirdCount =
    third === undefined
      ? 0
      : count - Math.round(count * 0.7) - Math.round(count * 0.2);
  const firstCount = count - secondCount - thirdCount;
  const tiers: TicketTierId[] = [];
  for (let i = 0; i < firstCount; i++) tiers.push(first);
  for (let i = 0; i < secondCount; i++) tiers.push(second as TicketTierId);
  for (let i = 0; i < thirdCount; i++) tiers.push(third as TicketTierId);
  return tiers;
}

interface InsertSeedEventArgs {
  title: string;
  date: string;
  endDate?: string;
  price?: number;
  ticketTiers?: EventTicketTier[];
  organizerId: Id<'organizers'>;
  description?: string;
  location?: string;
  poster?: Id<'_storage'>;
  totalTickets?: number;
  status?: EventStatus;
  visibility?: EventVisibility;
  ticketSalesStatus?: 'active' | 'paused' | 'ended';
  soldCount?: number;
  supporterDefaultPrice?: number;
  maxTicketsPerUser?: number;
  slidingScaleEnabled?: boolean;
  slidingScaleMin?: number;
  slidingScaleMax?: number;
  resaleEnabled?: boolean;
  resaleFeePct?: number;
  paidOutAt?: number;
}

/* eslint-disable no-raw-db-mutations/no-raw-db-mutation -- Test seed helper:
 * creates a complete event + inventory pair with demo-only knobs that production
 * event mutations intentionally do not expose. */
export async function insertSeedEvent(
  ctx: MutationCtx,
  args: InsertSeedEventArgs,
): Promise<Id<'events'>> {
  // Normalize short date (e.g. '2030-01-01') to full ISO 8601 UTC so the
  // internal mutation's validateCreateEventInput call accepts it.
  // Use noon UTC (T12:00:00.000Z) instead of midnight UTC so the date is the
  // same calendar day in every US timezone (noon UTC = 5am–8am US time).
  // Midnight UTC would fall on the prior calendar day in US timezones.
  const normalizedDate = args.date.includes('T')
    ? args.date
    : `${args.date}T12:00:00.000Z`;
  // Same short-date normalization for the optional end instant so seeds may
  // pass a bare 'YYYY-MM-DD' end and still satisfy validateCreateEventInput.
  const normalizedEndDate =
    args.endDate === undefined
      ? undefined
      : args.endDate.includes('T')
        ? args.endDate
        : `${args.endDate}T12:00:00.000Z`;

  // Explicit tiers keep the ids the test chose. Otherwise build the classic
  // set from the price shorthand, with its well-known legacy ids.
  const ticketTiers =
    args.ticketTiers ??
    deriveLegacyTicketTiers({
      price: args.price ?? 0,
      supporterDefaultPrice: args.supporterDefaultPrice,
      slidingScaleEnabled: args.slidingScaleEnabled,
      slidingScaleMin: args.slidingScaleMin,
      slidingScaleMax: args.slidingScaleMax,
    });
  const tierError = validateTicketTiers(ticketTiers);
  if (tierError) {
    throwInvalidInput(tierError.message, {field: 'ticketTiers'});
  }

  await assertCommunityNotDraft(
    ctx.db,
    args.organizerId,
    args.status ?? 'published',
  );
  const createInput: CreateEventInput = {
    title: args.title,
    description: args.description,
    date: normalizedDate,
    endDate: normalizedEndDate,
    location: args.location,
    ticketTiers,
    totalTickets: args.totalTickets ?? 100,
    status: args.status ?? 'published',
    poster: args.poster,
    organizerId: args.organizerId,
    maxTicketsPerUser: args.maxTicketsPerUser,
    visibility: args.visibility ?? 'private',
  };
  validateCreateEventInput(createInput);
  const fields = toEventCreateFields(createInput, ticketTiers);

  const phantomTiers = distributePhantomTiers(
    args.soldCount ?? 0,
    ticketTiers.map((tier) => tier.id),
  );
  const tierCounts: Record<
    TicketTierId,
    {soldCount: number; heldCount: number}
  > = {};
  for (const tierId of phantomTiers) {
    tierCounts[tierId] = {
      soldCount: (tierCounts[tierId]?.soldCount ?? 0) + 1,
      heldCount: 0,
    };
  }

  const eventId = await ctx.db.insert('events', {
    ...fields,
    ticketSalesStatus: args.ticketSalesStatus ?? 'active',
    resaleEnabled: args.resaleEnabled,
    resaleFeePct: args.resaleFeePct,
    paidOutAt: args.paidOutAt,
  });
  const inventoryId = await ctx.db.insert('event_inventory', {
    eventId,
    soldCount: args.soldCount ?? 0,
    heldCount: 0,
    tierCounts,
  });
  await ctx.db.patch('events', eventId, {inventoryId});

  // Materialize phantom tickets to match the seeded soldCount so the
  // management page's tier breakdown (sourced from the tickets table)
  // agrees with the summary counter. Without this step, an inflated
  // seed counter produces e.g. "62 / 100 sold" while "TICKET TIERS"
  // shows 3 — violating an invariant that prod code maintains
  // transactionally. Phantom tickets are tied to a single event-scoped
  // guest session so they don't pollute the BUYERS tab (which reads
  // ticket_orders, not tickets).
  const phantomCount = args.soldCount ?? 0;
  if (phantomCount > 0) {
    const phantomSessionId = await ctx.db.insert('guest_sessions', {
      email: `seed+phantom+${eventId}@example.com`,
      sessionToken: `seed-phantom-${eventId}-${Math.random()
        .toString(36)
        .slice(2)}`,
      expiresAt: Date.now() + 365 * 24 * 60 * 60 * 1000,
    });

    for (const tier of phantomTiers) {
      await ctx.db.insert('tickets', {
        eventId,
        guestSessionId: phantomSessionId,
        status: 'valid',
        tier,
      });
    }
  }

  return eventId;
}
/* eslint-enable no-raw-db-mutations/no-raw-db-mutation */

/**
 * Seeds a test event directly into the database.
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const seedEvent = testingMutation({
  args: seedEventArgsValidator,
  returns: v.id('events'),
  handler: async (ctx, args) => {
    return insertSeedEvent(ctx, applySeedEventDefaults(args));
  },
});

/**
 * Seeds many events through the same validation/defaulting path as `seedEvent`.
 * Used by tests that need large fixture sets without raw DB writes in spec files.
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const seedEventsBatch = testingMutation({
  args: {
    events: v.array(v.object(seedEventArgsValidator)),
  },
  returns: v.array(v.id('events')),
  handler: async (ctx, args) => {
    const eventIds: Id<'events'>[] = [];
    for (const event of args.events) {
      eventIds.push(await insertSeedEvent(ctx, applySeedEventDefaults(event)));
    }
    return eventIds;
  },
});

/**
 * Seeds an event with specific inventory counts, bypassing the default soldCount/heldCount
 * initialisation in insertSeedEvent. Use this only when testing inventory calculation logic
 * that requires explicit control over soldCount and heldCount (e.g. calculateEventInventory).
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const seedEventWithInventory = testingMutation({
  args: {
    organizerId: v.id('organizers'),
    title: v.string(),
    totalTickets: v.number(),
    soldCount: v.number(),
    heldCount: v.number(),
  },
  returns: v.id('events'),
  /* eslint-disable no-raw-db-mutations/no-raw-db-mutation -- Intentionally invalid state for inventory edge-case tests */
  handler: async ({db}, args) => {
    const eventId = await db.insert('events', {
      title: args.title,
      ticketTiers: deriveLegacyTicketTiers({price: 1000}),
      totalTickets: args.totalTickets,
      date: '2030-12-15T12:00:00.000Z',
      status: 'published',
      visibility: 'public',
      organizerId: args.organizerId,
    });
    const inventoryId = await db.insert('event_inventory', {
      eventId,
      soldCount: args.soldCount,
      heldCount: args.heldCount,
    });
    await db.patch('events', eventId, {inventoryId});
    return eventId;
  },
  /* eslint-enable no-raw-db-mutations/no-raw-db-mutation */
});

/**
 * Seeds an event without an inventoryId. Used to test calculateEventInventory's
 * "fails closed when inventoryId is missing" invariant — a state that production
 * mutations never produce but the validator must guard against.
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const seedEventWithoutInventory = testingMutation({
  args: {
    organizerId: v.id('organizers'),
    title: v.string(),
    totalTickets: v.number(),
  },
  returns: v.id('events'),
  handler: async ({db}, args) => {
    // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Intentionally invalid state: event without inventory for edge-case tests
    return db.insert('events', {
      title: args.title,
      ticketTiers: deriveLegacyTicketTiers({price: 1000}),
      totalTickets: args.totalTickets,
      date: '2030-12-15T12:00:00.000Z',
      status: 'published',
      visibility: 'public',
      organizerId: args.organizerId,
    });
  },
});

/**
 * Seeds an event whose inventoryId points to a row for a different event. Used to test
 * calculateEventInventory's "invalid inventory linkage" invariant — an impossible
 * production state that the validator must still guard against.
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const seedEventWithMismatchedInventory = testingMutation({
  args: {
    organizerId: v.id('organizers'),
  },
  returns: v.object({
    eventId: v.id('events'),
    otherEventId: v.id('events'),
  }),
  /* eslint-disable no-raw-db-mutations/no-raw-db-mutation -- Intentionally invalid state: mismatched inventory linkage for edge-case tests */
  handler: async ({db}, args) => {
    const eventId = await db.insert('events', {
      title: 'Broken Event',
      ticketTiers: deriveLegacyTicketTiers({price: 1000}),
      totalTickets: 10,
      date: '2030-12-15T12:00:00.000Z',
      status: 'published',
      visibility: 'public',
      organizerId: args.organizerId,
    });
    const otherEventId = await db.insert('events', {
      title: 'Other Event',
      ticketTiers: deriveLegacyTicketTiers({price: 1000}),
      totalTickets: 10,
      date: '2030-12-15T12:00:00.000Z',
      status: 'published',
      visibility: 'public',
      organizerId: args.organizerId,
    });
    const inventoryId = await db.insert('event_inventory', {
      eventId: otherEventId,
      soldCount: 0,
      heldCount: 0,
    });
    await db.patch('events', eventId, {inventoryId});
    return {eventId, otherEventId};
  },
  /* eslint-enable no-raw-db-mutations/no-raw-db-mutation */
});

/**
 * Stores a fixed price on one tier without the save rules, for tiers saved
 * before a rule existed, such as one priced under Stripe's minimum charge.
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const overrideTierPrice = testingMutation({
  args: {
    eventId: v.id('events'),
    tierId: v.string(),
    priceCents: v.number(),
  },
  returns: v.null(),
  handler: async ({db}, {eventId, tierId, priceCents}) => {
    const event = await db.get('events', eventId);
    if (!event?.ticketTiers?.some((tier) => tier.id === tierId)) {
      throwInvalidInput('Tier not found on event', {field: 'tierId'});
    }
    // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Intentionally stores a price that current save rules refuse
    await db.patch('events', eventId, {
      ticketTiers: event.ticketTiers.map((tier) =>
        tier.id === tierId
          ? {...tier, pricing: {kind: 'fixed' as const, priceCents}}
          : tier,
      ),
    });
    return null;
  },
});

/**
 * Overwrites an event's inventory counters, including the per-tier split.
 * Simulates counter drift for the backfill tests; no production mutation sets
 * these directly.
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const overrideInventoryCounts = testingMutation({
  args: {
    eventId: v.id('events'),
    soldCount: v.optional(v.number()),
    heldCount: v.optional(v.number()),
    tierCounts: v.optional(
      v.record(ticketTierIdValidator, ticketTierCountValidator),
    ),
  },
  returns: v.null(),
  handler: async ({db}, {eventId, ...counts}) => {
    const event = await db.get('events', eventId);
    if (!event?.inventoryId) {
      throw new Error('Test seed error: event has no inventory row');
    }
    // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Intentionally inconsistent counters for drift-repair tests
    await db.patch('event_inventory', event.inventoryId, counts);
    return null;
  },
});

/**
 * Overwrites an event's stored check-in baseline. Production check-ins only
 * touch the sharded counter, so no mutation writes this legacy field; tests of
 * the baseline and its repair migration set it here.
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const overrideCheckedInBaseline = testingMutation({
  args: {eventId: v.id('events'), checkedInCount: v.number()},
  returns: v.null(),
  handler: async ({db}, {eventId, checkedInCount}) => {
    // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Legacy field that production mutations no longer write
    await db.patch('events', eventId, {checkedInCount});
    return null;
  },
});

/**
 * Turns resale on or off for an existing event. No production mutation changes
 * this field.
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const setResaleEnabled = testingMutation({
  args: {eventId: v.id('events'), resaleEnabled: v.boolean()},
  returns: v.null(),
  handler: async ({db}, {eventId, resaleEnabled}) => {
    // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Field that no production mutation writes
    await db.patch('events', eventId, {resaleEnabled});
    return null;
  },
});

/**
 * Stores an event date without validating it, for rows corrupted before the
 * current checks existed.
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const overrideEventDates = testingMutation({
  args: {
    eventId: v.id('events'),
    date: v.optional(v.string()),
    endDate: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async ({db}, {eventId, ...dates}) => {
    // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Corrupt dates that save rules refuse
    await db.patch('events', eventId, dates);
    return null;
  },
});

/**
 * Seeds an event in the pre-custom-tiers shape: legacy pricing columns and no
 * `ticketTiers`, with an inventory row that has no `tierCounts`. Production
 * mutations no longer write this shape; it exists so tests can cover the
 * legacy read fallback and the backfill migrations.
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const seedLegacyPricedEvent = testingMutation({
  args: {
    organizerId: v.id('organizers'),
    title: v.string(),
    price: v.number(),
    totalTickets: v.optional(v.number()),
    supporterDefaultPrice: v.optional(v.number()),
    slidingScaleEnabled: v.optional(v.boolean()),
    slidingScaleMin: v.optional(v.number()),
    slidingScaleMax: v.optional(v.number()),
    soldCount: v.optional(v.number()),
  },
  returns: v.id('events'),
  /* eslint-disable no-raw-db-mutations/no-raw-db-mutation -- Legacy document shape that production mutations no longer produce */
  handler: async ({db}, args) => {
    const {soldCount, totalTickets, ...legacyFields} = args;
    const eventId = await db.insert('events', {
      ...legacyFields,
      totalTickets: totalTickets ?? 100,
      date: '2030-12-15T12:00:00.000Z',
      status: 'published',
      visibility: 'public',
      ticketSalesStatus: 'active',
    });
    const inventoryId = await db.insert('event_inventory', {
      eventId,
      soldCount: soldCount ?? 0,
      heldCount: 0,
    });
    await db.patch('events', eventId, {inventoryId});
    return eventId;
  },
  /* eslint-enable no-raw-db-mutations/no-raw-db-mutation */
});

/**
 * Gets an event by ID, bypassing RLS.
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const getEvent = testingQuery({
  args: {eventId: v.id('events')},
  returns: v.nullable(canonicalEventDocValidator),
  handler: async ({db}, {eventId}) => {
    const event = await db.get('events', eventId);
    return event ? toEventDocShape(event) : null;
  },
});

/**
 * Seeds a sent broadcast with a chosen send time and sender, without emailing
 * anyone. The production `send` mutation always stamps the current time.
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const seedEventBroadcast = testingMutation({
  args: {
    eventId: v.id('events'),
    adminId: v.id('users'),
    subject: v.string(),
    message: v.string(),
    recipientCount: v.number(),
    sentAt: v.optional(v.number()),
  },
  returns: v.id('eventBroadcasts'),
  handler: async ({db}, args) => {
    // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Send history fixture: production send delivers email and picks its own time
    return await db.insert('eventBroadcasts', {
      ...args,
      sentAt: args.sentAt ?? Date.now(),
    });
  },
});
