import {v} from 'convex/values';
import type {Doc, Id} from '../../_generated/dataModel';
import type {QueryCtx} from '../../_generated/server';
import {getAuthUserId} from '../../lib/auth_identity';
import {
  calculateEventInventory,
  type EventInventory,
} from '../../lib/inventory';
import {countMatchingInQuery} from '../../lib/query_scan';
import {
  canPurchaseEventForUser,
  canViewEvent,
  isPlatformAdmin,
  listLockedTicketTierIds,
  resolveEventTicketTierAccess,
  type EventTicketTierAccess,
  type PurchaseAccess,
} from '../../lib/access';
import {
  isListedResaleListingStatus,
  isPendingResaleListingStatus,
} from '../../lib/resale_listing_transitions';
import {getActiveGuestSession} from '../../lib/guest_sessions/lifecycle';
import {
  listOpenOrdersForOwnerAndEvent,
  type OrderOwnerKey,
} from '../../lib/orders/release';
import {
  isSellableResaleTicket,
  RESALE_LISTING_SCAN_LIMIT,
} from '../../lib/resale/helpers';
import {resolveEventTicketTiers} from '../../lib/events/ticket_tiers';
import {isTierResalePayable} from '../../lib/payments/pricing';
import {ticketSalesStatusValidator} from '../../lib/validators/events';
import {
  isActiveTicketStatus,
  ticketTierIdValidator,
  type TicketTierId,
} from '../../lib/validators/ticketing';
import {throwInvalidInput} from '../../lib/errors';

const purchaseAccessValidator = v.union(
  v.object({
    allowed: v.literal(true),
    source: v.literal('open_access'),
  }),
  v.object({
    allowed: v.literal(true),
    source: v.literal('direct'),
  }),
  v.object({
    allowed: v.literal(true),
    source: v.literal('shared'),
    viaOrganizerId: v.id('organizers'),
  }),
  v.object({
    allowed: v.literal(false),
  }),
);

export const eventAvailabilityAdminValidator = v.object({
  totalTickets: v.number(),
  soldCount: v.number(),
  remainingTickets: v.number(),
  /**
   * No primary stock left in any tier the caller can see (buyable or
   * locked). Tiers hidden from the caller do not count, so their stock never
   * shows. For vetted callers and organizers this is the event-wide answer.
   */
  isSoldOut: v.boolean(),
  /** Tiers that reached their own ticket limit. */
  soldOutTierIds: v.array(ticketTierIdValidator),
  /**
   * Tickets left in each limited, on-sale tier, capped at the per-person
   * maximum so it does not reveal sales pace. Unlimited and stopped tiers
   * have no entry.
   */
  tierRemaining: v.record(ticketTierIdValidator, v.number()),
  /**
   * Tiers the caller can see but may not buy because they are for vetted
   * members only, listed only when the caller may buy from the event itself
   * (`purchaseAccess.allowed`). When the event gate stops the caller, this is
   * empty and the gate explains why. A tier the caller may not see at all is
   * left out of the event's `ticketTiers` and of every per-tier list here.
   */
  lockedTierIds: v.array(ticketTierIdValidator),
  userTicketCount: v.optional(v.number()),
  ticketSalesStatus: ticketSalesStatusValidator,
  /**
   * Listed resale tickets in tiers the caller may buy. Zero for anonymous
   * callers, and zero when `isSoldOut` is true only because the remaining
   * primary stock is in tiers hidden from the caller: resale opens only once
   * the whole event is sold out.
   */
  resaleAvailable: v.optional(v.number()),
  /** True when `resaleAvailable` hit the scan cap and is a lower bound (e.g. 1000+). */
  resaleAvailableCapped: v.optional(v.boolean()),
  /**
   * Tiers the caller can buy on resale right now. Only the single-event query
   * fills it; empty whenever `resaleAvailable` is forced to zero (above).
   */
  resaleTierIds: v.optional(v.array(ticketTierIdValidator)),
  resaleEnabled: v.optional(v.boolean()),
  isSubscribedToResaleNotifications: v.optional(v.boolean()),
  purchaseAccess: purchaseAccessValidator,
});

export const eventAvailabilityUserValidator = v.object({
  totalTickets: v.optional(v.number()),
  soldCount: v.optional(v.number()),
  remainingTickets: v.optional(v.number()),
  /**
   * No primary stock left in any tier the caller can see (buyable or
   * locked). Tiers hidden from the caller do not count, so their stock never
   * shows. For vetted callers and organizers this is the event-wide answer.
   */
  isSoldOut: v.boolean(),
  /** Tiers that reached their own ticket limit. */
  soldOutTierIds: v.array(ticketTierIdValidator),
  /**
   * Tickets left in each limited, on-sale tier, capped at the per-person
   * maximum so it does not reveal sales pace. Unlimited and stopped tiers
   * have no entry.
   */
  tierRemaining: v.record(ticketTierIdValidator, v.number()),
  /**
   * Tiers the caller can see but may not buy because they are for vetted
   * members only, listed only when the caller may buy from the event itself
   * (`purchaseAccess.allowed`). When the event gate stops the caller, this is
   * empty and the gate explains why. A tier the caller may not see at all is
   * left out of the event's `ticketTiers` and of every per-tier list here.
   */
  lockedTierIds: v.array(ticketTierIdValidator),
  userTicketCount: v.optional(v.number()),
  ticketSalesStatus: ticketSalesStatusValidator,
  /**
   * Listed resale tickets in tiers the caller may buy. Zero for anonymous
   * callers, and zero when `isSoldOut` is true only because the remaining
   * primary stock is in tiers hidden from the caller: resale opens only once
   * the whole event is sold out.
   */
  resaleAvailable: v.optional(v.number()),
  /** True when `resaleAvailable` hit the scan cap and is a lower bound (e.g. 1000+). */
  resaleAvailableCapped: v.optional(v.boolean()),
  /**
   * Tiers the caller can buy on resale right now. Only the single-event query
   * fills it; empty whenever `resaleAvailable` is forced to zero (above).
   */
  resaleTierIds: v.optional(v.array(ticketTierIdValidator)),
  resaleEnabled: v.optional(v.boolean()),
  isSubscribedToResaleNotifications: v.optional(v.boolean()),
  purchaseAccess: purchaseAccessValidator,
});

export const eventAvailabilityValidator = v.union(
  v.null(),
  eventAvailabilityAdminValidator,
  eventAvailabilityUserValidator,
);

export const batchEventAvailabilityValidator = v.record(
  v.string(),
  v.union(
    v.null(),
    eventAvailabilityAdminValidator,
    eventAvailabilityUserValidator,
  ),
);

export interface AvailabilityShape {
  isSoldOut: boolean;
  soldOutTierIds: TicketTierId[];
  tierRemaining: Record<TicketTierId, number>;
  lockedTierIds: TicketTierId[];
  userTicketCount: number;
  ticketSalesStatus: 'active' | 'paused' | 'ended';
  resaleAvailable: number;
  resaleAvailableCapped?: boolean;
  /** Absent from batch results, which do not look up resale tiers. */
  resaleTierIds?: TicketTierId[];
  resaleEnabled: boolean;
  isSubscribedToResaleNotifications?: boolean;
  purchaseAccess: PurchaseAccess;
}

export interface EventAvailabilityUser {
  totalTickets?: number;
  soldCount?: number;
  remainingTickets?: number;
  isSoldOut: boolean;
  soldOutTierIds: TicketTierId[];
  tierRemaining: Record<TicketTierId, number>;
  lockedTierIds: TicketTierId[];
  userTicketCount: number;
  ticketSalesStatus: 'active' | 'paused' | 'ended';
  resaleAvailable: number;
  resaleAvailableCapped?: boolean;
  /** Absent from batch results, which do not look up resale tiers. */
  resaleTierIds?: TicketTierId[];
  resaleEnabled: boolean;
  isSubscribedToResaleNotifications?: boolean;
  purchaseAccess: PurchaseAccess;
}

export interface EventAvailabilityAdmin extends EventAvailabilityUser {
  totalTickets: number;
  soldCount: number;
  remainingTickets: number;
}

export type EventAvailabilityResult =
  EventAvailabilityAdmin | EventAvailabilityUser | null;

export function buildAdminAvailability(
  base: AvailabilityShape,
  totalTickets: number,
  soldCount: number,
  remainingTickets: number,
): EventAvailabilityAdmin {
  return {
    totalTickets,
    soldCount,
    remainingTickets,
    ...base,
  };
}

export function buildUserAvailability(
  base: AvailabilityShape,
): EventAvailabilityUser {
  return {
    isSoldOut: base.isSoldOut,
    soldOutTierIds: base.soldOutTierIds,
    tierRemaining: base.tierRemaining,
    lockedTierIds: base.lockedTierIds,
    userTicketCount: base.userTicketCount,
    ticketSalesStatus: base.ticketSalesStatus,
    resaleAvailable: base.resaleAvailable,
    ...(base.resaleAvailableCapped ? {resaleAvailableCapped: true} : {}),
    ...(base.resaleTierIds !== undefined
      ? {resaleTierIds: base.resaleTierIds}
      : {}),
    resaleEnabled: base.resaleEnabled,
    purchaseAccess: base.purchaseAccess,
    ...(base.isSubscribedToResaleNotifications !== undefined
      ? {
          isSubscribedToResaleNotifications:
            base.isSubscribedToResaleNotifications,
        }
      : {}),
  };
}

type EventAvailabilityCtx = QueryCtx;

type EventInventorySummary = {
  soldCount: number;
  remainingTickets: number;
  /** No primary stock left in any tier the caller can see. */
  isSoldOut: boolean;
  /** No primary stock left in the event at all; resale opens only then. */
  isEventSoldOut: boolean;
  soldOutTierIds: TicketTierId[];
  tierRemaining: Record<TicketTierId, number>;
  remainingInTiers: EventInventory['remainingInTiers'];
};

async function resolveEventInventory(args: {
  db: QueryCtx['db'];
  event: Doc<'events'>;
  eventId: Id<'events'>;
  /** The caller's own open orders, counted as released. */
  ownOpenOrders?: ReadonlyArray<Doc<'ticket_orders'>>;
}): Promise<EventInventorySummary> {
  const inventory = await calculateEventInventory(
    args.db,
    args.eventId,
    args.ownOpenOrders,
  );
  const isEventSoldOut = inventory.remaining === 0;

  return {
    soldCount: inventory.soldCount,
    remainingTickets: inventory.remaining,
    isSoldOut: isEventSoldOut,
    isEventSoldOut,
    soldOutTierIds: inventory.soldOutTierIds,
    tierRemaining: inventory.tierRemaining,
    remainingInTiers: inventory.remainingInTiers,
  };
}

async function countUserTicketsForEvent(
  db: Pick<QueryCtx['db'], 'query'>,
  userId: Id<'users'>,
  eventId: Id<'events'>,
): Promise<number> {
  return countMatchingInQuery(
    db
      .query('tickets')
      .withIndex('by_user_event', (q) =>
        q.eq('userId', userId).eq('eventId', eventId),
      ),
    (ticket) => isActiveTicketStatus(ticket.status),
  );
}

async function countUserTicketsForEvents(args: {
  db: Pick<QueryCtx['db'], 'query'>;
  userId: Id<'users'>;
  eventIds: Id<'events'>[];
}): Promise<Map<Id<'events'>, number>> {
  const counts = await Promise.all(
    args.eventIds.map(async (eventId) => ({
      eventId,
      count: await countUserTicketsForEvent(args.db, args.userId, eventId),
    })),
  );

  return new Map(
    counts
      .filter(({count}) => count > 0)
      .map(({eventId, count}) => [eventId, count] as const),
  );
}

/**
 * Whose open orders count as the caller's own: the signed-in user, else the
 * guest session behind `guestSessionToken` when it is still active. The token
 * only ever selects the session it proves; a missing, unknown, or lapsed token
 * leaves the caller anonymous. Signed-in callers ignore it, as checkout does
 * (`resolveCallerIdentity`).
 */
async function resolveAvailabilityOwner(
  ctx: EventAvailabilityCtx,
  args: {
    userId: Id<'users'> | null;
    guestSessionToken?: string;
    now: number;
  },
): Promise<OrderOwnerKey | null> {
  if (args.userId) {
    return {type: 'user', userId: args.userId};
  }
  if (!args.guestSessionToken) {
    return null;
  }
  const session = await getActiveGuestSession(
    ctx,
    args.guestSessionToken,
    args.now,
  );
  return session ? {type: 'guest', guestSessionId: session._id} : null;
}

/**
 * The caller's unexpired open orders on this event. Opening a new checkout
 * releases every one of them before it reserves (`openPrimaryOrderState`,
 * `openResaleOrderState`), so the tickets they hold are the caller's to buy
 * and availability counts them as released. An order past its own
 * `expiresAt` no longer belongs to the caller, even before the scheduled
 * expire releases it.
 */
async function listOwnUnexpiredOpenOrders(
  db: QueryCtx['db'],
  owner: OrderOwnerKey | null,
  eventId: Id<'events'>,
  now: number,
): Promise<Array<Doc<'ticket_orders'>>> {
  if (!owner) {
    return [];
  }
  const orders = await listOpenOrdersForOwnerAndEvent(db, owner, eventId);
  return orders.filter((order) => order.expiresAt > now);
}

/**
 * Tiers of the resale listings the caller's own open resale orders hold in
 * `pending`, one entry per listing. Those listings reopen when the caller
 * starts a new checkout, so they stay available to the caller.
 */
async function listOwnPendingResaleTierIds(
  db: Pick<QueryCtx['db'], 'get'>,
  ownOpenOrders: ReadonlyArray<Doc<'ticket_orders'>>,
): Promise<TicketTierId[]> {
  const pendingTiers = await Promise.all(
    ownOpenOrders.map(async (order) => {
      if (order.kind !== 'resale' || order.resaleListingId === undefined) {
        return null;
      }
      const listing = await db.get('resale_listings', order.resaleListingId);
      return listing !== null &&
        isPendingResaleListingStatus(listing.status) &&
        listing.pendingOrderId === order._id
        ? order.tier
        : null;
    }),
  );
  return pendingTiers.filter((tier): tier is TicketTierId => tier !== null);
}

export const LISTED_RESALE_COUNT_LIMIT = 1_000;

/**
 * Listings batch availability may read across all its events. Convex allows
 * 32,000 scanned documents and 4,096 `db.get`/`db.query` calls per query; a
 * batch of 50 events at the single-event cap (1,001 listings each) would scan
 * about 50,000. Splitting this budget keeps small batches at the full cap.
 */
export const BATCH_RESALE_LISTING_READ_BUDGET = 10_000;

/**
 * How many listings one event in the batch may read. When counting needs one
 * ticket read per listing (some tiers not buyable), it reads no more than the
 * resale checkout window, so 50 events stay under 2,600 `db.get` calls.
 */
export function getBatchResaleCountLimits(eventCount: number): {
  listingLimit: number;
  ticketReadLimit: number;
} {
  const listingLimit = Math.max(
    1,
    Math.min(
      LISTED_RESALE_COUNT_LIMIT,
      Math.floor(BATCH_RESALE_LISTING_READ_BUDGET / Math.max(1, eventCount)),
    ),
  );
  return {
    listingLimit,
    ticketReadLimit: Math.min(listingLimit, RESALE_LISTING_SCAN_LIMIT),
  };
}

const SINGLE_EVENT_RESALE_COUNT_LIMITS = {
  listingLimit: LISTED_RESALE_COUNT_LIMIT,
  ticketReadLimit: LISTED_RESALE_COUNT_LIMIT,
};

type ResaleCountLimits = typeof SINGLE_EVENT_RESALE_COUNT_LIMITS;

type ListedResaleCount = {count: number; capped: boolean};

const NO_RESALE: ListedResaleCount = {count: 0, capped: false};

async function countListedResaleTicketsForEvent(
  db: Pick<QueryCtx['db'], 'query'>,
  eventId: Id<'events'>,
  limit: number,
): Promise<ListedResaleCount> {
  const rawCount = await countMatchingInQuery(
    db
      .query('resale_listings')
      .withIndex('by_event_status', (q) =>
        q.eq('eventId', eventId).eq('status', 'listed'),
      ),
    (listing) => isListedResaleListingStatus(listing.status),
    limit + 1,
  );
  return rawCount > limit
    ? {count: limit, capped: true}
    : {count: rawCount, capped: false};
}

/**
 * Listed resale tickets the caller may buy. When every tier is buyable this
 * is the plain listing count. When only some are, each listing's ticket is
 * read (up to `ticketReadLimit` listings) to keep tiers the caller may not
 * buy (or see) out of the count; when none are, nothing is read. `capped`
 * marks a lower bound.
 */
async function countBuyableListedResaleTickets(
  db: Pick<QueryCtx['db'], 'query' | 'get'>,
  eventId: Id<'events'>,
  tierAccess: EventTicketTierAccess,
  limits: ResaleCountLimits,
): Promise<ListedResaleCount> {
  const buyable = tierAccess.tiers.filter(
    (entry) => entry.access === 'buyable',
  );
  if (buyable.length === tierAccess.tiers.length) {
    return countListedResaleTicketsForEvent(db, eventId, limits.listingLimit);
  }
  if (buyable.length === 0) {
    return NO_RESALE;
  }
  const limit = limits.ticketReadLimit;
  const listings = await db
    .query('resale_listings')
    .withIndex('by_event_status', (q) =>
      q.eq('eventId', eventId).eq('status', 'listed'),
    )
    .take(limit + 1);
  const tickets = await Promise.all(
    listings
      .slice(0, limit)
      .map((listing) => db.get('tickets', listing.ticketId)),
  );
  const count = tickets.filter(
    (ticket) => ticket !== null && tierAccess.isBuyable(ticket.tier),
  ).length;
  return {count, capped: listings.length > limit};
}

/**
 * Whether resale must not be offered to this caller even though listings may
 * exist: the caller sees the event as sold out, but the rest of the event
 * still has primary stock (in tiers hidden from them), so resale checkout,
 * which opens only once the whole event is sold out, would refuse them.
 */
function isResaleClosedForCaller(inventory: EventInventorySummary): boolean {
  return inventory.isSoldOut && !inventory.isEventSoldOut;
}

/**
 * The inventory as this caller sees it. A hidden tier is left out of every
 * per-tier list, so availability never reveals it, and `isSoldOut` counts
 * only the tiers the caller can see (buyable or locked), with the same stock
 * rules as the event-wide answer. A caller who sees every tier gets the
 * event-wide answer unchanged.
 */
function toCallerInventory(
  inventory: EventInventorySummary,
  tierAccess: EventTicketTierAccess,
): EventInventorySummary {
  const seesEveryTier = tierAccess.tiers.every(
    (entry) => entry.access !== 'hidden',
  );
  return {
    ...inventory,
    isSoldOut: seesEveryTier
      ? inventory.isEventSoldOut
      : inventory.remainingInTiers((tierId) => tierAccess.isVisible(tierId)) ===
        0,
    soldOutTierIds: inventory.soldOutTierIds.filter((tierId) =>
      tierAccess.isVisible(tierId),
    ),
    tierRemaining: Object.fromEntries(
      Object.entries(inventory.tierRemaining).filter(([tierId]) =>
        tierAccess.isVisible(tierId),
      ),
    ),
  };
}

/**
 * Tiers the buyer can get on resale: distinct tiers of sellable tickets behind
 * `listed` listings, leaving out the buyer's own, plus the tiers of listings
 * the buyer's own open resale orders hold (`ownPendingTierIds`). Leaves out
 * any tier no longer on the event, any tier whose single-ticket price cannot
 * reach the paid checkout minimum, and any tier the buyer may not buy. Reads
 * the same oldest-first window resale checkout reads, so it lists exactly the
 * tiers checkout can match, at a bounded cost of one listing page plus
 * parallel ticket reads.
 */
async function listResaleTierIdsForBuyer(
  db: Pick<QueryCtx['db'], 'query' | 'get'>,
  event: Doc<'events'>,
  buyerId: Id<'users'>,
  ownPendingTierIds: readonly TicketTierId[],
  tierAccess: EventTicketTierAccess,
): Promise<TicketTierId[]> {
  if (!event.resaleEnabled) {
    return [];
  }
  const listings = await db
    .query('resale_listings')
    .withIndex('by_event_status', (q) =>
      q.eq('eventId', event._id).eq('status', 'listed'),
    )
    .take(RESALE_LISTING_SCAN_LIMIT);
  const candidateListings = listings.filter(
    (listing) => listing.sellerId !== buyerId,
  );
  if (candidateListings.length === 0 && ownPendingTierIds.length === 0) {
    return [];
  }
  const validTierIds = new Set(
    resolveEventTicketTiers(event)
      .filter(
        (tier) => isTierResalePayable(tier) && tierAccess.isBuyable(tier.id),
      )
      .map((tier) => tier.id),
  );
  const sellerTickets = await Promise.all(
    candidateListings.map((listing) => db.get('tickets', listing.ticketId)),
  );
  const tierIds = new Set<TicketTierId>();
  for (let i = 0; i < candidateListings.length; i += 1) {
    const listing = candidateListings[i];
    const sellerTicket = sellerTickets[i];
    if (
      isSellableResaleTicket(listing, sellerTicket) &&
      validTierIds.has(sellerTicket.tier)
    ) {
      tierIds.add(sellerTicket.tier);
    }
  }
  for (const tierId of ownPendingTierIds) {
    if (validTierIds.has(tierId)) {
      tierIds.add(tierId);
    }
  }
  return [...tierIds];
}

/** Adds the caller's own pending listings to the listed count, keeping the cap. */
function withOwnPendingResale(
  listed: ListedResaleCount,
  ownPendingCount: number,
): ListedResaleCount {
  const total = listed.count + ownPendingCount;
  return total > LISTED_RESALE_COUNT_LIMIT
    ? {count: LISTED_RESALE_COUNT_LIMIT, capped: true}
    : {count: total, capped: listed.capped};
}

async function hasResaleNotificationSubscription(
  db: Pick<QueryCtx['db'], 'query'>,
  userId: Id<'users'>,
  eventId: Id<'events'>,
): Promise<boolean> {
  const subscription = await db
    .query('resale_notifications')
    .withIndex('by_user_event', (q) =>
      q.eq('userId', userId).eq('eventId', eventId),
    )
    .first();

  return subscription !== null;
}

function buildAvailabilityBase(args: {
  inventory: EventInventorySummary;
  lockedTierIds: TicketTierId[];
  ticketSalesStatus: 'active' | 'paused' | 'ended';
  userTicketCount: number;
  resaleAvailable: number;
  resaleAvailableCapped?: boolean;
  resaleTierIds?: TicketTierId[];
  resaleEnabled: boolean;
  isSubscribedToResaleNotifications?: boolean;
  purchaseAccess: PurchaseAccess;
}): AvailabilityShape {
  return {
    isSoldOut: args.inventory.isSoldOut,
    soldOutTierIds: args.inventory.soldOutTierIds,
    tierRemaining: args.inventory.tierRemaining,
    lockedTierIds: args.lockedTierIds,
    userTicketCount: args.userTicketCount,
    ticketSalesStatus: args.ticketSalesStatus,
    resaleAvailable: args.resaleAvailable,
    ...(args.resaleAvailableCapped ? {resaleAvailableCapped: true} : {}),
    ...(args.resaleTierIds !== undefined
      ? {resaleTierIds: args.resaleTierIds}
      : {}),
    resaleEnabled: args.resaleEnabled,
    purchaseAccess: args.purchaseAccess,
    ...(args.isSubscribedToResaleNotifications !== undefined
      ? {
          isSubscribedToResaleNotifications:
            args.isSubscribedToResaleNotifications,
        }
      : {}),
  };
}

function buildEventAvailabilityResult(args: {
  event: Doc<'events'>;
  inventory: EventInventorySummary;
  lockedTierIds: TicketTierId[];
  isRootAdmin: boolean;
  ticketSalesStatus: 'active' | 'paused' | 'ended';
  userTicketCount: number;
  resaleAvailable: number;
  resaleAvailableCapped?: boolean;
  resaleTierIds?: TicketTierId[];
  resaleEnabled: boolean;
  isSubscribedToResaleNotifications?: boolean;
  purchaseAccess: PurchaseAccess;
}): EventAvailabilityResult {
  const base = buildAvailabilityBase({
    inventory: args.inventory,
    lockedTierIds: args.lockedTierIds,
    ticketSalesStatus: args.ticketSalesStatus,
    userTicketCount: args.userTicketCount,
    resaleAvailable: args.resaleAvailable,
    resaleAvailableCapped: args.resaleAvailableCapped,
    resaleTierIds: args.resaleTierIds,
    resaleEnabled: args.resaleEnabled,
    isSubscribedToResaleNotifications: args.isSubscribedToResaleNotifications,
    purchaseAccess: args.purchaseAccess,
  });

  return args.isRootAdmin
    ? buildAdminAvailability(
        base,
        args.event.totalTickets,
        args.inventory.soldCount,
        args.inventory.remainingTickets,
      )
    : buildUserAvailability(base);
}

function buildBatchAvailabilityMap(args: {
  eventIds: Id<'events'>[];
  events: Array<Doc<'events'> | null>;
  /** Each event's inventory as the caller sees it (`toCallerInventory`). */
  inventoryByEventId: Map<Id<'events'>, EventInventorySummary>;
  resaleByEventId: Map<Id<'events'>, ListedResaleCount>;
  userTicketsByEventId: Map<Id<'events'>, number>;
  purchaseAccessByEventId: Map<Id<'events'>, PurchaseAccess>;
  tierAccessByEventId: Map<Id<'events'>, EventTicketTierAccess>;
  isRootAdmin: boolean;
}): Record<string, EventAvailabilityResult> {
  const results: Record<string, EventAvailabilityResult> = {};

  for (const [index, eventId] of args.eventIds.entries()) {
    const event = args.events[index];
    if (!event) {
      results[eventId] = null;
      continue;
    }

    const tierAccess = args.tierAccessByEventId.get(eventId)!;
    const inventory = args.inventoryByEventId.get(eventId)!;
    const purchaseAccess = args.purchaseAccessByEventId.get(eventId) ?? {
      allowed: false as const,
    };
    const resaleCount = args.resaleByEventId.get(eventId) ?? NO_RESALE;
    results[eventId] = buildEventAvailabilityResult({
      event,
      inventory,
      lockedTierIds: listLockedTicketTierIds(tierAccess, purchaseAccess),
      isRootAdmin: args.isRootAdmin,
      ticketSalesStatus: event.ticketSalesStatus ?? 'active',
      userTicketCount: args.userTicketsByEventId.get(eventId) ?? 0,
      resaleAvailable: resaleCount.count,
      resaleAvailableCapped: resaleCount.capped,
      resaleEnabled: event.resaleEnabled ?? false,
      purchaseAccess,
    });
  }

  return results;
}

/**
 * Availability of one event for the caller. Counts are computed as if the
 * caller's own unexpired open orders on the event were released, because
 * opening a new checkout releases them: a hold the caller left behind never
 * blocks the caller. Guests identify their session with `guestSessionToken`.
 */
export async function loadEventAvailability(
  ctx: EventAvailabilityCtx,
  args: {eventId: Id<'events'>; now: number; guestSessionToken?: string},
): Promise<EventAvailabilityResult> {
  const event = await ctx.db.get('events', args.eventId);
  if (!event) return null;

  const userId = await getAuthUserId(ctx);
  if (!(await canViewEvent(ctx, userId, event))) {
    return null;
  }

  const owner = await resolveAvailabilityOwner(ctx, {
    userId,
    guestSessionToken: args.guestSessionToken,
    now: args.now,
  });
  const ownOpenOrders = await listOwnUnexpiredOpenOrders(
    ctx.db,
    owner,
    args.eventId,
    args.now,
  );
  const isRootAdminUser = userId ? await isPlatformAdmin(ctx, userId) : false;
  const ticketSalesStatus = event.ticketSalesStatus ?? 'active';
  const purchaseAccess = await canPurchaseEventForUser(ctx, userId, event);
  const tierAccess = await resolveEventTicketTierAccess(ctx, userId, event, {
    eventPurchaseAccess: purchaseAccess,
  });
  const inventory = toCallerInventory(
    await resolveEventInventory({
      db: ctx.db,
      event,
      eventId: args.eventId,
      ownOpenOrders,
    }),
    tierAccess,
  );

  const lockedTierIds = listLockedTicketTierIds(tierAccess, purchaseAccess);

  if (!userId) {
    return buildUserAvailability({
      isSoldOut: inventory.isSoldOut,
      soldOutTierIds: inventory.soldOutTierIds,
      tierRemaining: inventory.tierRemaining,
      lockedTierIds,
      userTicketCount: 0,
      ticketSalesStatus,
      resaleAvailable: 0,
      resaleTierIds: [],
      resaleEnabled: event.resaleEnabled ?? false,
      purchaseAccess,
    });
  }

  const resaleEnabled = event.resaleEnabled ?? false;
  const resaleOpenForCaller =
    resaleEnabled && !isResaleClosedForCaller(inventory);
  const ownPendingResaleTierIds = resaleOpenForCaller
    ? await listOwnPendingResaleTierIds(ctx.db, ownOpenOrders)
    : [];
  const [
    userTicketCount,
    listedResaleCount,
    resaleTierIds,
    isSubscribedToResaleNotifications,
  ] = await Promise.all([
    countUserTicketsForEvent(ctx.db, userId, args.eventId),
    resaleOpenForCaller
      ? countBuyableListedResaleTickets(
          ctx.db,
          args.eventId,
          tierAccess,
          SINGLE_EVENT_RESALE_COUNT_LIMITS,
        )
      : Promise.resolve(NO_RESALE),
    resaleOpenForCaller
      ? listResaleTierIdsForBuyer(
          ctx.db,
          event,
          userId,
          ownPendingResaleTierIds,
          tierAccess,
        )
      : Promise.resolve([]),
    hasResaleNotificationSubscription(ctx.db, userId, args.eventId),
  ]);
  const resaleCount = withOwnPendingResale(
    listedResaleCount,
    ownPendingResaleTierIds.filter((tierId) => tierAccess.isBuyable(tierId))
      .length,
  );

  return buildEventAvailabilityResult({
    event,
    inventory,
    lockedTierIds,
    isRootAdmin: isRootAdminUser,
    ticketSalesStatus,
    userTicketCount,
    resaleAvailable: resaleCount.count,
    resaleAvailableCapped: resaleCount.capped,
    resaleTierIds,
    resaleEnabled: event.resaleEnabled ?? false,
    isSubscribedToResaleNotifications,
    purchaseAccess,
  });
}

export async function loadBatchEventAvailability(
  ctx: EventAvailabilityCtx,
  args: {eventIds: Id<'events'>[]; now: number},
): Promise<Record<string, EventAvailabilityResult>> {
  if (args.eventIds.length > 50) {
    throwInvalidInput('Too many event IDs (max 50)', {
      field: 'eventIds',
      maxItems: 50,
    });
  }

  const userId = await getAuthUserId(ctx);
  if (!userId) {
    return {};
  }

  const isRootAdminUser = await isPlatformAdmin(ctx, userId);
  const events = await Promise.all(
    args.eventIds.map((eventId) => ctx.db.get('events', eventId)),
  );
  const visibleEvents = await Promise.all(
    events.map(async (event) => {
      if (!event) return null;
      return (await canViewEvent(ctx, userId, event)) ? event : null;
    }),
  );

  const eventById = new Map(
    args.eventIds
      .map((eventId, index) => [eventId, visibleEvents[index]] as const)
      .filter(
        (entry): entry is [Id<'events'>, Doc<'events'>] => entry[1] !== null,
      ),
  );
  const validEventIds = new Set(eventById.keys());

  const orderedValidEventIds = Array.from(validEventIds);

  const resaleLimits = getBatchResaleCountLimits(orderedValidEventIds.length);
  const [userTicketsByEventId, perEventResults] = await Promise.all([
    countUserTicketsForEvents({
      db: ctx.db,
      userId,
      eventIds: orderedValidEventIds,
    }),
    Promise.all(
      orderedValidEventIds.map(async (eventId) => {
        const event = eventById.get(eventId)!;
        const [{access, tierAccess}, eventInventory] = await Promise.all([
          (async () => {
            const access = await canPurchaseEventForUser(ctx, userId, event);
            // Vetted status is looked up only for events whose tiers depend
            // on it, and once per organizer for the whole batch.
            const tierAccess = await resolveEventTicketTierAccess(
              ctx,
              userId,
              event,
              {eventPurchaseAccess: access},
            );
            return {access, tierAccess};
          })(),
          resolveEventInventory({db: ctx.db, event, eventId}),
        ]);
        const inventory = toCallerInventory(eventInventory, tierAccess);
        const count =
          event.resaleEnabled && !isResaleClosedForCaller(inventory)
            ? await countBuyableListedResaleTickets(
                ctx.db,
                eventId,
                tierAccess,
                resaleLimits,
              )
            : NO_RESALE;
        return {eventId, access, tierAccess, inventory, count};
      }),
    ),
  ]);

  const inventoryByEventId = new Map(
    perEventResults.map(
      ({eventId, inventory}) => [eventId, inventory] as const,
    ),
  );
  const resaleByEventId = new Map(
    perEventResults.map(({eventId, count}) => [eventId, count] as const),
  );
  const purchaseAccessByEventId = new Map(
    perEventResults.map(({eventId, access}) => [eventId, access] as const),
  );
  const tierAccessByEventId = new Map(
    perEventResults.map(
      ({eventId, tierAccess}) => [eventId, tierAccess] as const,
    ),
  );

  return buildBatchAvailabilityMap({
    eventIds: args.eventIds,
    events: visibleEvents,
    inventoryByEventId,
    resaleByEventId,
    userTicketsByEventId,
    purchaseAccessByEventId,
    tierAccessByEventId,
    isRootAdmin: isRootAdminUser,
  });
}
