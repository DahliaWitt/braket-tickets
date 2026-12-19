import {DatabaseReader} from '../_generated/server';
import {Doc, Id} from '../_generated/dataModel';
import type {TicketTierId} from '@shared/domain/ticket-tier';
import {
  getCappedTicketTierRemaining,
  getRemainingPrimaryInventory,
  getSoldOutTicketTierIds,
  withPrimaryHoldsReleased,
} from './orders/inventory';

/**
 * Inventory result from calculating event availability.
 *
 * Note: this intentionally exposes `soldCount` + `remaining` only. The
 * underlying `event_inventory.heldCount` is folded into `remaining` — callers
 * that need the transient hold count should read it from the inventory row
 * directly (e.g. buildManagementSummary). Keeping `heldCount` off this
 * interface avoids a naming collision with buyer/order counts in management
 * reporting.
 */
export interface EventInventory {
  /** Number of tickets in 'valid' or 'used' status */
  soldCount: number;
  /**
   * Remaining tickets available (clamped to 0, accounts for sold + held and
   * for tier limits when every tier has one)
   */
  remaining: number;
  /** Tiers that reached their own limit, regardless of event capacity. */
  soldOutTierIds: TicketTierId[];
  /**
   * Tickets left in each limited, on-sale tier, capped at the event's
   * per-person maximum (see `getCappedTicketTierRemaining`).
   */
  tierRemaining: Record<TicketTierId, number>;
  /**
   * `remaining` counting only the tiers `includeTier` accepts, under the same
   * rules (see `getRemainingPrimaryInventory`). Reads nothing.
   */
  remainingInTiers(includeTier: (tierId: TicketTierId) => boolean): number;
}

/**
 * Load canonical event inventory from the linked inventory row.
 *
 * @param db - Database reader.
 * @param eventId - The event ID to calculate inventory for.
 * @param releasedOrders - Open orders to count as released: their primary
 *   holds are handed back before the inventory is computed. Availability
 *   passes the caller's own open orders, which their next checkout releases.
 * @returns The canonical inventory snapshot for this event.
 */
export async function calculateEventInventory(
  db: DatabaseReader,
  eventId: Id<'events'>,
  releasedOrders: ReadonlyArray<
    Pick<Doc<'ticket_orders'>, 'kind' | 'tier' | 'quantity'>
  > = [],
): Promise<EventInventory> {
  const event = await db.get('events', eventId);
  if (!event?.inventoryId) {
    throw new Error(`Event ${eventId} is missing inventoryId`);
  }

  const row = await db.get('event_inventory', event.inventoryId);
  if (!row || row.eventId !== eventId) {
    throw new Error(`Event ${eventId} has invalid inventory linkage`);
  }
  const inventory = withPrimaryHoldsReleased(row, releasedOrders);

  return {
    soldCount: inventory.soldCount,
    remaining: getRemainingPrimaryInventory(event, inventory),
    soldOutTierIds: getSoldOutTicketTierIds(event, inventory),
    tierRemaining: getCappedTicketTierRemaining(
      event,
      inventory,
      event.maxTicketsPerUser ?? 4,
    ),
    remainingInTiers: (includeTier) =>
      getRemainingPrimaryInventory(event, inventory, includeTier),
  };
}
