import {v} from 'convex/values';
import type {Doc, Id} from '../../_generated/dataModel';
import type {QueryCtx} from '../../_generated/server';
import {getAuthUserId} from '../../lib/auth_identity';
import {calculateEventInventory} from '../../lib/inventory';
import {countMatchingInQuery} from '../../lib/query_scan';
import {
  canViewEvent,
  filterViewableEvents,
  isPlatformAdmin,
} from '../../lib/access';
import {
  canPurchaseEventForUser,
  canPurchaseResaleForUser,
  canPurchaseTicketTierForUser,
  type PurchaseAccess,
} from '../../lib/access/purchase';
import {
  isListedResaleListingStatus,
  isPendingResaleListingStatus,
} from '../../lib/resale_listing_transitions';
import {getActiveGuestSession} from '../../lib/guest_sessions/lifecycle';
import {
  findLatestActivePaidOrder,
  type LatestPaidOrderSummary,
} from '../../lib/orders/open';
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

const latestPaidOrderValidator = v.object({
  orderId: v.id('ticket_orders'),
  quantity: v.number(),
  completedAt: v.number(),
});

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
  isSoldOut: v.boolean(),
  /** Tiers that reached their own ticket limit. */
  soldOutTierIds: v.array(ticketTierIdValidator),
  /**
   * Tickets left in each limited, on-sale tier, capped at the per-person
   * maximum so it does not reveal sales pace. Unlimited and stopped tiers
   * have no entry.
   */
  tierRemaining: v.record(ticketTierIdValidator, v.number()),
  userTicketCount: v.optional(v.number()),
  ticketSalesStatus: ticketSalesStatusValidator,
  resaleAvailable: v.optional(v.number()),
  /** True when `resaleAvailable` hit the scan cap and is a lower bound (e.g. 1000+). */
  resaleAvailableCapped: v.optional(v.boolean()),
  /**
   * Tiers the caller can buy on resale right now. Only the single-event query
   * fills it; empty for anonymous callers, like `resaleAvailable`.
   */
  resaleTierIds: v.optional(v.array(ticketTierIdValidator)),
  /**
   * Vetted-only tiers the caller can see but cannot buy, decided by the tier
   * gate checkout uses. Empty when the caller cannot buy the event at all.
   * Only the single-event query fills it.
   */
  lockedTierIds: v.optional(v.array(ticketTierIdValidator)),
  /**
   * The event's resale setting, except that the single-event query reports
   * it off, with no resale count, tiers or alert subscription, to a caller
   * the resale gate refuses (`canPurchaseResaleForUser`).
   */
  resaleEnabled: v.optional(v.boolean()),
  isSubscribedToResaleNotifications: v.optional(v.boolean()),
  /**
   * Caller's newest completed paid order with active tickets on this event.
   * Only populated on the single-event query.
   */
  latestPaidOrder: v.optional(latestPaidOrderValidator),
  purchaseAccess: purchaseAccessValidator,
});

export const eventAvailabilityUserValidator = v.object({
  totalTickets: v.optional(v.number()),
  soldCount: v.optional(v.number()),
  remainingTickets: v.optional(v.number()),
  isSoldOut: v.boolean(),
  /** Tiers that reached their own ticket limit. */
  soldOutTierIds: v.array(ticketTierIdValidator),
  /**
   * Tickets left in each limited, on-sale tier, capped at the per-person
   * maximum so it does not reveal sales pace. Unlimited and stopped tiers
   * have no entry.
   */
  tierRemaining: v.record(ticketTierIdValidator, v.number()),
  userTicketCount: v.optional(v.number()),
  ticketSalesStatus: ticketSalesStatusValidator,
  resaleAvailable: v.optional(v.number()),
  /** True when `resaleAvailable` hit the scan cap and is a lower bound (e.g. 1000+). */
  resaleAvailableCapped: v.optional(v.boolean()),
  /**
   * Tiers the caller can buy on resale right now. Only the single-event query
   * fills it; empty for anonymous callers, like `resaleAvailable`.
   */
  resaleTierIds: v.optional(v.array(ticketTierIdValidator)),
  /**
   * Vetted-only tiers the caller can see but cannot buy, decided by the tier
   * gate checkout uses. Empty when the caller cannot buy the event at all.
   * Only the single-event query fills it.
   */
  lockedTierIds: v.optional(v.array(ticketTierIdValidator)),
  /**
   * The event's resale setting, except that the single-event query reports
   * it off, with no resale count, tiers or alert subscription, to a caller
   * the resale gate refuses (`canPurchaseResaleForUser`).
   */
  resaleEnabled: v.optional(v.boolean()),
  isSubscribedToResaleNotifications: v.optional(v.boolean()),
  /**
   * Caller's newest completed paid order with active tickets on this event.
   * Only populated on the single-event query.
   */
  latestPaidOrder: v.optional(latestPaidOrderValidator),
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
  userTicketCount: number;
  ticketSalesStatus: 'active' | 'paused' | 'ended';
  resaleAvailable: number;
  resaleAvailableCapped?: boolean;
  /** Absent from batch results, which do not look up resale tiers. */
  resaleTierIds?: TicketTierId[];
  /** Absent from batch results, which do not check tier access. */
  lockedTierIds?: TicketTierId[];
  resaleEnabled: boolean;
  isSubscribedToResaleNotifications?: boolean;
  latestPaidOrder?: LatestPaidOrderSummary;
  purchaseAccess: PurchaseAccess;
}

export interface EventAvailabilityUser {
  totalTickets?: number;
  soldCount?: number;
  remainingTickets?: number;
  isSoldOut: boolean;
  soldOutTierIds: TicketTierId[];
  tierRemaining: Record<TicketTierId, number>;
  userTicketCount: number;
  ticketSalesStatus: 'active' | 'paused' | 'ended';
  resaleAvailable: number;
  resaleAvailableCapped?: boolean;
  /** Absent from batch results, which do not look up resale tiers. */
  resaleTierIds?: TicketTierId[];
  /** Absent from batch results, which do not check tier access. */
  lockedTierIds?: TicketTierId[];
  resaleEnabled: boolean;
  isSubscribedToResaleNotifications?: boolean;
  latestPaidOrder?: LatestPaidOrderSummary;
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
    userTicketCount: base.userTicketCount,
    ticketSalesStatus: base.ticketSalesStatus,
    resaleAvailable: base.resaleAvailable,
    ...(base.resaleAvailableCapped ? {resaleAvailableCapped: true} : {}),
    ...(base.resaleTierIds !== undefined
      ? {resaleTierIds: base.resaleTierIds}
      : {}),
    ...(base.lockedTierIds !== undefined
      ? {lockedTierIds: base.lockedTierIds}
      : {}),
    resaleEnabled: base.resaleEnabled,
    ...(base.latestPaidOrder ? {latestPaidOrder: base.latestPaidOrder} : {}),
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
  isSoldOut: boolean;
  soldOutTierIds: TicketTierId[];
  tierRemaining: Record<TicketTierId, number>;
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

  return {
    soldCount: inventory.soldCount,
    remainingTickets: inventory.remaining,
    isSoldOut: inventory.remaining === 0,
    soldOutTierIds: inventory.soldOutTierIds,
    tierRemaining: inventory.tierRemaining,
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

type ListedResaleCount = {count: number; capped: boolean};

async function countListedResaleTicketsForEvent(
  db: Pick<QueryCtx['db'], 'query'>,
  eventId: Id<'events'>,
): Promise<ListedResaleCount> {
  const rawCount = await countMatchingInQuery(
    db
      .query('resale_listings')
      .withIndex('by_event_status', (q) =>
        q.eq('eventId', eventId).eq('status', 'listed'),
      ),
    (listing) => isListedResaleListingStatus(listing.status),
    LISTED_RESALE_COUNT_LIMIT + 1,
  );
  return rawCount > LISTED_RESALE_COUNT_LIMIT
    ? {count: LISTED_RESALE_COUNT_LIMIT, capped: true}
    : {count: rawCount, capped: false};
}

/**
 * Tiers the buyer can get on resale: distinct tiers of sellable tickets behind
 * `listed` listings, leaving out the buyer's own, plus the tiers of listings
 * the buyer's own open resale orders hold (`ownPendingTierIds`). Leaves out
 * any tier no longer on the event and any tier whose single-ticket price
 * cannot reach the paid checkout minimum. Reads the same oldest-first window
 * resale checkout reads, so it lists exactly the tiers checkout can match, at
 * a bounded cost of one listing page plus parallel ticket reads.
 */
async function listResaleTierIdsForBuyer(
  db: Pick<QueryCtx['db'], 'query' | 'get'>,
  event: Doc<'events'>,
  buyerId: Id<'users'>,
  ownPendingTierIds: readonly TicketTierId[],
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
      .filter(isTierResalePayable)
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
  ticketSalesStatus: 'active' | 'paused' | 'ended';
  userTicketCount: number;
  resaleAvailable: number;
  resaleAvailableCapped?: boolean;
  resaleTierIds?: TicketTierId[];
  lockedTierIds?: TicketTierId[];
  resaleEnabled: boolean;
  isSubscribedToResaleNotifications?: boolean;
  latestPaidOrder?: LatestPaidOrderSummary;
  purchaseAccess: PurchaseAccess;
}): AvailabilityShape {
  return {
    isSoldOut: args.inventory.isSoldOut,
    soldOutTierIds: args.inventory.soldOutTierIds,
    tierRemaining: args.inventory.tierRemaining,
    userTicketCount: args.userTicketCount,
    ticketSalesStatus: args.ticketSalesStatus,
    resaleAvailable: args.resaleAvailable,
    ...(args.resaleAvailableCapped ? {resaleAvailableCapped: true} : {}),
    ...(args.resaleTierIds !== undefined
      ? {resaleTierIds: args.resaleTierIds}
      : {}),
    ...(args.lockedTierIds !== undefined
      ? {lockedTierIds: args.lockedTierIds}
      : {}),
    resaleEnabled: args.resaleEnabled,
    ...(args.latestPaidOrder ? {latestPaidOrder: args.latestPaidOrder} : {}),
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
  isRootAdmin: boolean;
  ticketSalesStatus: 'active' | 'paused' | 'ended';
  userTicketCount: number;
  resaleAvailable: number;
  resaleAvailableCapped?: boolean;
  resaleTierIds?: TicketTierId[];
  lockedTierIds?: TicketTierId[];
  resaleEnabled: boolean;
  isSubscribedToResaleNotifications?: boolean;
  latestPaidOrder?: LatestPaidOrderSummary;
  purchaseAccess: PurchaseAccess;
}): EventAvailabilityResult {
  const base = buildAvailabilityBase({
    inventory: args.inventory,
    ticketSalesStatus: args.ticketSalesStatus,
    userTicketCount: args.userTicketCount,
    resaleAvailable: args.resaleAvailable,
    resaleAvailableCapped: args.resaleAvailableCapped,
    resaleTierIds: args.resaleTierIds,
    lockedTierIds: args.lockedTierIds,
    resaleEnabled: args.resaleEnabled,
    isSubscribedToResaleNotifications: args.isSubscribedToResaleNotifications,
    latestPaidOrder: args.latestPaidOrder,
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
  inventoryByEventId: Map<Id<'events'>, EventInventorySummary>;
  resaleByEventId: Map<Id<'events'>, ListedResaleCount>;
  userTicketsByEventId: Map<Id<'events'>, number>;
  purchaseAccessByEventId: Map<Id<'events'>, PurchaseAccess>;
  isRootAdmin: boolean;
}): Record<string, EventAvailabilityResult> {
  const results: Record<string, EventAvailabilityResult> = {};

  for (const [index, eventId] of args.eventIds.entries()) {
    const event = args.events[index];
    if (!event) {
      results[eventId] = null;
      continue;
    }

    const inventory = args.inventoryByEventId.get(eventId)!;
    const resaleCount = args.resaleByEventId.get(eventId) ?? {
      count: 0,
      capped: false,
    };
    results[eventId] = buildEventAvailabilityResult({
      event,
      inventory,
      isRootAdmin: args.isRootAdmin,
      ticketSalesStatus: event.ticketSalesStatus ?? 'active',
      userTicketCount: args.userTicketsByEventId.get(eventId) ?? 0,
      resaleAvailable: resaleCount.count,
      resaleAvailableCapped: resaleCount.capped,
      resaleEnabled: event.resaleEnabled ?? false,
      purchaseAccess: args.purchaseAccessByEventId.get(eventId) ?? {
        allowed: false,
      },
    });
  }

  return results;
}

/**
 * Tiers of an event the caller can buy but whose tier gate refuses them:
 * vetted-only tiers on a public event, for callers outside the trust ladder.
 * Uses the tier gate checkout uses, so the page and checkout agree. Empty when
 * the caller cannot buy the event at all, since the event gate already says so.
 */
async function listLockedTierIds(
  ctx: EventAvailabilityCtx,
  userId: Id<'users'> | null,
  event: Doc<'events'>,
  purchaseAccess: PurchaseAccess,
): Promise<TicketTierId[]> {
  if (!purchaseAccess.allowed) {
    return [];
  }
  const tiers = resolveEventTicketTiers(event);
  const tierAccess = await Promise.all(
    tiers.map((tier) =>
      canPurchaseTicketTierForUser(ctx, userId, event, tier, purchaseAccess),
    ),
  );
  return tiers
    .filter((_tier, index) => !tierAccess[index].allowed)
    .map((tier) => tier.id);
}

/**
 * Whether the resale gate checkout uses refuses a caller who can buy the
 * event: on a public event with a vetted-only tier, anyone outside the trust
 * ladder. Such a caller sees resale as off, so the page offers no resale
 * ticket, alert sign-up or subscription they could never use. False when
 * resale is off or the caller cannot buy the event at all, since the event
 * gate already hides resale from them.
 */
async function isResaleRefused(
  ctx: EventAvailabilityCtx,
  userId: Id<'users'> | null,
  event: Doc<'events'>,
  purchaseAccess: PurchaseAccess,
): Promise<boolean> {
  if (!event.resaleEnabled || !purchaseAccess.allowed) {
    return false;
  }
  const resaleAccess = await canPurchaseResaleForUser(
    ctx,
    userId,
    event,
    purchaseAccess,
  );
  return !resaleAccess.allowed;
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
  const inventory = await resolveEventInventory({
    db: ctx.db,
    event,
    eventId: args.eventId,
    ownOpenOrders,
  });
  const ticketSalesStatus = event.ticketSalesStatus ?? 'active';
  const purchaseAccess = await canPurchaseEventForUser(ctx, userId, event);
  const lockedTierIds = await listLockedTierIds(
    ctx,
    userId,
    event,
    purchaseAccess,
  );
  const resaleRefused = await isResaleRefused(
    ctx,
    userId,
    event,
    purchaseAccess,
  );
  const resaleEnabled = (event.resaleEnabled ?? false) && !resaleRefused;

  const latestPaidOrder = owner
    ? ((await findLatestActivePaidOrder(ctx.db, owner, args.eventId)) ??
      undefined)
    : undefined;

  if (!userId) {
    return buildUserAvailability({
      isSoldOut: inventory.isSoldOut,
      soldOutTierIds: inventory.soldOutTierIds,
      tierRemaining: inventory.tierRemaining,
      userTicketCount: 0,
      ticketSalesStatus,
      resaleAvailable: 0,
      resaleTierIds: [],
      lockedTierIds,
      resaleEnabled,
      ...(latestPaidOrder ? {latestPaidOrder} : {}),
      purchaseAccess,
    });
  }

  const ownPendingResaleTierIds = resaleEnabled
    ? await listOwnPendingResaleTierIds(ctx.db, ownOpenOrders)
    : [];
  const [
    userTicketCount,
    listedResaleCount,
    resaleTierIds,
    isSubscribedToResaleNotifications,
  ] = await Promise.all([
    countUserTicketsForEvent(ctx.db, userId, args.eventId),
    resaleEnabled
      ? countListedResaleTicketsForEvent(ctx.db, args.eventId)
      : Promise.resolve({count: 0, capped: false}),
    resaleEnabled
      ? listResaleTierIdsForBuyer(
          ctx.db,
          event,
          userId,
          ownPendingResaleTierIds,
        )
      : Promise.resolve([]),
    resaleRefused
      ? Promise.resolve(false)
      : hasResaleNotificationSubscription(ctx.db, userId, args.eventId),
  ]);
  const resaleCount = withOwnPendingResale(
    listedResaleCount,
    ownPendingResaleTierIds.length,
  );

  return buildEventAvailabilityResult({
    event,
    inventory,
    isRootAdmin: isRootAdminUser,
    ticketSalesStatus,
    userTicketCount,
    resaleAvailable: resaleCount.count,
    resaleAvailableCapped: resaleCount.capped,
    resaleTierIds,
    lockedTierIds,
    resaleEnabled,
    isSubscribedToResaleNotifications,
    ...(latestPaidOrder ? {latestPaidOrder} : {}),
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
  const uniqueEventIds = [...new Set(args.eventIds)];
  const loadedEvents = await Promise.all(
    uniqueEventIds.map((eventId) => ctx.db.get('events', eventId)),
  );
  const existingEvents = loadedEvents.filter(
    (event): event is Doc<'events'> => event !== null,
  );
  const viewableEvents = await filterViewableEvents(
    ctx,
    userId,
    existingEvents,
  );

  const eventById = new Map(
    viewableEvents.map((event) => [event._id, event] as const),
  );
  const visibleEvents = args.eventIds.map(
    (eventId) => eventById.get(eventId) ?? null,
  );
  const orderedValidEventIds = Array.from(eventById.keys());

  const [
    userTicketsByEventId,
    resaleCounts,
    inventoryResults,
    purchaseAccessResults,
  ] = await Promise.all([
    countUserTicketsForEvents({
      db: ctx.db,
      userId,
      eventIds: orderedValidEventIds,
    }),
    Promise.all(
      orderedValidEventIds.map(async (eventId) => {
        const event = eventById.get(eventId)!;
        return {
          eventId,
          count: event.resaleEnabled
            ? await countListedResaleTicketsForEvent(ctx.db, eventId)
            : {count: 0, capped: false},
        };
      }),
    ),
    Promise.all(
      orderedValidEventIds.map(async (eventId) => {
        const event = eventById.get(eventId)!;
        return {
          eventId,
          inventory: await resolveEventInventory({
            db: ctx.db,
            event,
            eventId,
          }),
        };
      }),
    ),
    Promise.all(
      orderedValidEventIds.map(async (eventId) => {
        const event = eventById.get(eventId)!;
        return {
          eventId,
          access: await canPurchaseEventForUser(ctx, userId, event),
        };
      }),
    ),
  ]);

  const inventoryByEventId = new Map(
    inventoryResults.map(
      ({eventId, inventory}) => [eventId, inventory] as const,
    ),
  );
  const resaleByEventId = new Map(
    resaleCounts.map(({eventId, count}) => [eventId, count] as const),
  );
  const purchaseAccessByEventId = new Map(
    purchaseAccessResults.map(
      ({eventId, access}) => [eventId, access] as const,
    ),
  );

  return buildBatchAvailabilityMap({
    eventIds: args.eventIds,
    events: visibleEvents,
    inventoryByEventId,
    resaleByEventId,
    userTicketsByEventId,
    purchaseAccessByEventId,
    isRootAdmin: isRootAdminUser,
  });
}
