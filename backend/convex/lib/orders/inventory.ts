import type {Doc, Id} from '../../_generated/dataModel';
import type {MutationCtx, QueryCtx} from '../../_generated/server';
import type {EventTicketTier, TicketTierId} from '@shared/domain/ticket-tier';
import {
  findEventTicketTier,
  resolveEventTicketTiers,
  type EventTicketTierSource,
} from '../events/ticket_tiers';
import {canTierReachMinPaidOrder} from '../payments/pricing';
import {assertPositiveInteger, throwOrderError} from './access';

import {countMatchingInQuery} from '../query_scan';
import {isActiveTicketStatus} from '../validators/ticketing';

export async function countUserTicketsForEvent(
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

const DEFAULT_MAX_TICKETS_PER_USER = 4;

type InventoryReadCtx = {
  db: QueryCtx['db'] | MutationCtx['db'];
};

export type EventWithInventory = {
  event: Doc<'events'>;
  inventory: Doc<'event_inventory'>;
};

type CapacityEvent = Pick<Doc<'events'>, 'totalTickets'> &
  Partial<Pick<Doc<'events'>, 'maxTicketsPerUser'>> &
  EventTicketTierSource;
type InventoryCounts = Pick<
  Doc<'event_inventory'>,
  'soldCount' | 'heldCount' | 'tierCounts'
>;
type TicketTierCounts = NonNullable<Doc<'event_inventory'>['tierCounts']>;
type TicketTierCount = TicketTierCounts[string];

const EMPTY_TIER_COUNT: TicketTierCount = {soldCount: 0, heldCount: 0};

/** Sold and held counts for one tier; a tier with no entry yet reads as zero. */
export function getTicketTierCount(
  inventory: Pick<Doc<'event_inventory'>, 'tierCounts'>,
  tierId: TicketTierId,
): TicketTierCount {
  const counts = inventory.tierCounts;
  return counts && Object.hasOwn(counts, tierId)
    ? counts[tierId]
    : EMPTY_TIER_COUNT;
}

/**
 * Returns `tierCounts` with one tier's counters moved by the given deltas,
 * clamped at zero. Every write to `soldCount` / `heldCount` must go through
 * this for the order's tier so the per-tier split stays equal to the totals.
 *
 * Returns `undefined` while the row has no `tierCounts` at all. That state
 * means "sold before per-tier counting, not yet rebuilt": starting a partial
 * count there would look authoritative and undercount earlier sales. The
 * counts are established in full by `ensureTicketTierCounts` (on the first
 * tier edit) or `migrations:backfillInventoryTierCounts`. New events start
 * with an empty record, so they count from their first hold.
 */
export function withTicketTierCountDelta(
  inventory: Pick<Doc<'event_inventory'>, 'tierCounts'>,
  tierId: TicketTierId,
  delta: {sold?: number; held?: number},
): TicketTierCounts | undefined {
  if (inventory.tierCounts === undefined) {
    return undefined;
  }
  const current = getTicketTierCount(inventory, tierId);
  return {
    ...inventory.tierCounts,
    [tierId]: {
      soldCount: Math.max(0, current.soldCount + (delta.sold ?? 0)),
      heldCount: Math.max(0, current.heldCount + (delta.held ?? 0)),
    },
  };
}

/**
 * The inventory counts as they would be once these orders' primary holds are
 * released, with the arithmetic `releaseOpenOrder` uses. Resale orders hold
 * no primary inventory and are skipped.
 */
export function withPrimaryHoldsReleased<T extends InventoryCounts>(
  inventory: T,
  orders: ReadonlyArray<
    Pick<Doc<'ticket_orders'>, 'kind' | 'tier' | 'quantity'>
  >,
): T {
  let released = inventory;
  for (const order of orders) {
    if (order.kind !== 'primary') continue;
    released = {
      ...released,
      heldCount: Math.max(0, released.heldCount - order.quantity),
      tierCounts: withTicketTierCountDelta(released, order.tier, {
        held: -order.quantity,
      }),
    };
  }
  return released;
}

/**
 * Tickets a tier can still sell under its own limit, or `null` when the tier
 * has no limit. Ignores event capacity.
 */
export function getRemainingForTicketTier(
  tier: Pick<EventTicketTier, 'id' | 'limit'>,
  inventory: Pick<Doc<'event_inventory'>, 'tierCounts'>,
): number | null {
  if (tier.limit === undefined) {
    return null;
  }
  const count = getTicketTierCount(inventory, tier.id);
  return Math.max(0, tier.limit - count.soldCount - count.heldCount);
}

/**
 * Ids of on-sale tiers that cannot currently be purchased: either exhausted
 * under their own limit or, while event seats remain, unable to reach the
 * paid-order minimum with the remaining quantity. When the entire event is
 * sold out (`capacityRemaining === 0`), only tiers that hit their own limit
 * are included so the UI keeps the distinction between an event-wide sold-out
 * banner and per-tier sell-outs. Stopped tiers are left out (`salesStopped`).
 */
export function getSoldOutTicketTierIds(
  event: EventTicketTierSource &
    Partial<Pick<Doc<'events'>, 'totalTickets' | 'maxTicketsPerUser'>>,
  inventory: Pick<Doc<'event_inventory'>, 'tierCounts'> &
    Partial<Pick<Doc<'event_inventory'>, 'soldCount' | 'heldCount'>>,
): TicketTierId[] {
  const maxPerUser = event.maxTicketsPerUser ?? DEFAULT_MAX_TICKETS_PER_USER;
  const capacityRemaining =
    event.totalTickets !== undefined &&
    inventory.soldCount !== undefined &&
    inventory.heldCount !== undefined
      ? getRemainingEventCapacity(
          {totalTickets: event.totalTickets},
          {soldCount: inventory.soldCount, heldCount: inventory.heldCount},
        )
      : null;

  return resolveEventTicketTiers(event)
    .filter((tier) => {
      if (tier.salesStopped) {
        return false;
      }
      const remaining = getRemainingForTicketTier(tier, inventory);
      if (remaining === 0) {
        return true;
      }
      if (capacityRemaining === 0) {
        return false;
      }
      let maxOrderQty = maxPerUser;
      if (remaining !== null) {
        maxOrderQty = Math.min(maxOrderQty, remaining);
      }
      if (capacityRemaining !== null) {
        maxOrderQty = Math.min(maxOrderQty, capacityRemaining);
      }
      return !canTierReachMinPaidOrder(tier, maxOrderQty);
    })
    .map((tier) => tier.id);
}

/**
 * Tickets left in each limited, on-sale tier, by tier id, as the hold path
 * counts them (`getRemainingForTicketTier`), capped at `cap` and (when
 * available) the remaining event capacity so it matches `getSoldOutTicketTierIds`.
 * Tiers with no limit, and stopped tiers, have no entry.
 */
export function getCappedTicketTierRemaining(
  event: EventTicketTierSource & Partial<Pick<Doc<'events'>, 'totalTickets'>>,
  inventory: Pick<Doc<'event_inventory'>, 'tierCounts'> &
    Partial<Pick<Doc<'event_inventory'>, 'soldCount' | 'heldCount'>>,
  cap: number,
): Record<TicketTierId, number> {
  const capacityRemaining =
    event.totalTickets !== undefined &&
    inventory.soldCount !== undefined &&
    inventory.heldCount !== undefined
      ? getRemainingEventCapacity(
          {totalTickets: event.totalTickets},
          {soldCount: inventory.soldCount, heldCount: inventory.heldCount},
        )
      : null;
  const remainingByTier: Record<TicketTierId, number> = {};
  for (const tier of resolveEventTicketTiers(event)) {
    if (tier.salesStopped) {
      continue;
    }
    const remaining = getRemainingForTicketTier(tier, inventory);
    if (remaining !== null) {
      const effectiveCap =
        capacityRemaining !== null ? Math.min(cap, capacityRemaining) : cap;
      const capped = Math.min(remaining, effectiveCap);
      remainingByTier[tier.id] = canTierReachMinPaidOrder(tier, capped)
        ? capped
        : 0;
    }
  }
  return remainingByTier;
}

/** Tickets left under the event's total capacity, ignoring tier limits. */
export function getRemainingEventCapacity(
  event: Pick<Doc<'events'>, 'totalTickets'>,
  inventory: Pick<Doc<'event_inventory'>, 'soldCount' | 'heldCount'>,
): number {
  return Math.max(
    0,
    event.totalTickets - inventory.soldCount - inventory.heldCount,
  );
}

/**
 * Upper bound on primary tickets that can still be sold: event capacity,
 * further capped by what the on-sale tiers can still sell when every one of
 * them has a limit. A stopped tier (or a paid tier whose remaining quantity
 * cannot reach Stripe's minimum charge) counts as nothing left. `remaining === 0`
 * is exact for `isSoldOut`, which is what lets resale open when every tier is
 * exhausted, stopped, or unable to reach the minimum charge.
 */
export function getRemainingPrimaryInventory(
  event: CapacityEvent,
  inventory: InventoryCounts,
): number {
  const capacityRemaining = getRemainingEventCapacity(event, inventory);
  const maxPerUser = event.maxTicketsPerUser ?? DEFAULT_MAX_TICKETS_PER_USER;

  let tierRemaining = 0;
  for (const tier of resolveEventTicketTiers(event)) {
    if (tier.salesStopped) {
      continue;
    }
    const remaining = getRemainingForTicketTier(tier, inventory);
    const tierCapacity =
      remaining === null
        ? capacityRemaining
        : Math.min(capacityRemaining, remaining);
    if (!canTierReachMinPaidOrder(tier, Math.min(tierCapacity, maxPerUser))) {
      continue;
    }
    if (remaining === null) {
      return capacityRemaining;
    }
    tierRemaining += remaining;
  }

  return Math.min(capacityRemaining, tierRemaining);
}

export async function requireEventWithInventory(
  ctx: InventoryReadCtx,
  eventId: Id<'events'>,
): Promise<EventWithInventory> {
  const event = await ctx.db.get('events', eventId);
  if (!event) {
    throwOrderError('EVENT_UNAVAILABLE', 'Event not found');
  }

  if (!event.inventoryId) {
    throwOrderError(
      'INVALID_STATE',
      'Event inventory is not configured for this event',
    );
  }

  const inventory = await ctx.db.get('event_inventory', event.inventoryId);
  if (!inventory) {
    throwOrderError('INVALID_STATE', 'Event inventory row could not be loaded');
  }

  if (inventory.eventId !== event._id) {
    throwOrderError('INVALID_STATE', 'Event inventory linkage is invalid');
  }

  return {event, inventory};
}

/**
 * Requires the event's total capacity to cover `quantity`. Tier limits are
 * checked separately when a hold is placed (`reservePrimaryInventoryHold`).
 */
export function assertInventoryCanCoverQuantity(args: {
  event: Pick<Doc<'events'>, 'totalTickets'>;
  inventory: Pick<Doc<'event_inventory'>, 'soldCount' | 'heldCount'>;
  quantity: number;
}): void {
  const remaining = getRemainingEventCapacity(args.event, args.inventory);
  if (remaining < args.quantity) {
    throwOrderError('SOLD_OUT', 'This event is sold out');
  }
}

/**
 * Places a checkout hold for `quantity` tickets of one tier. Fails with
 * `TIER_NOT_ON_SALE` when the organizer stopped the tier's sales, `SOLD_OUT`
 * when the event cannot cover the quantity, and `TIER_SOLD_OUT` when the event
 * can but the tier's own limit cannot.
 */
export async function reservePrimaryInventoryHold(
  ctx: {db: MutationCtx['db']},
  args: {
    event: Pick<Doc<'events'>, '_id' | 'inventoryId'> & CapacityEvent;
    tierId: TicketTierId;
    quantity: number;
  },
): Promise<void> {
  assertPositiveInteger(args.quantity, 'Quantity');

  if (!args.event.inventoryId) {
    throwOrderError(
      'INVALID_STATE',
      'Event inventory is not configured for this event',
    );
  }

  const inventory = await ctx.db.get('event_inventory', args.event.inventoryId);
  if (!inventory) {
    throwOrderError('INVALID_STATE', 'Event inventory row could not be loaded');
  }

  if (inventory.eventId !== args.event._id) {
    throwOrderError('INVALID_STATE', 'Event inventory linkage is invalid');
  }

  const tier = findEventTicketTier(args.event, args.tierId);
  if (!tier) {
    throwOrderError('INVALID_STATE', 'Ticket tier is not available');
  }
  if (tier.salesStopped) {
    throwOrderError('TIER_NOT_ON_SALE', `The ${tier.name} tier is not on sale`);
  }

  assertInventoryCanCoverQuantity({
    event: args.event,
    inventory,
    quantity: args.quantity,
  });

  const tierRemaining = getRemainingForTicketTier(tier, inventory);
  if (tierRemaining !== null && tierRemaining < args.quantity) {
    throwOrderError(
      'TIER_SOLD_OUT',
      tierRemaining === 0
        ? `The ${tier.name} tier is sold out`
        : `Only ${tierRemaining} left in the ${tier.name} tier`,
    );
  }

  await ctx.db.patch('event_inventory', inventory._id, {
    heldCount: inventory.heldCount + args.quantity,
    tierCounts: withTicketTierCountDelta(inventory, args.tierId, {
      held: args.quantity,
    }),
  });
}

export function assertCanSetEventTotalTickets(args: {
  totalTickets: number;
  inventory: Pick<Doc<'event_inventory'>, 'soldCount' | 'heldCount'>;
}): void {
  if (args.totalTickets < args.inventory.soldCount + args.inventory.heldCount) {
    throwOrderError(
      'INVALID_STATE',
      'Total tickets cannot be set below sold plus held inventory',
    );
  }
}

export async function assertEventTotalTicketsUpdateAllowed(
  ctx: MutationCtx,
  args: {
    eventId: Id<'events'>;
    totalTickets: number;
  },
): Promise<void> {
  const {inventory} = await requireEventWithInventory(
    {db: ctx.db},
    args.eventId,
  );
  assertCanSetEventTotalTickets({
    totalTickets: args.totalTickets,
    inventory,
  });
}
