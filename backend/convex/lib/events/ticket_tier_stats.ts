import type {Infer} from 'convex/values';
import type {Doc} from '../../_generated/dataModel';
import type {QueryCtx} from '../../_generated/server';
import {getTicketTierCount} from '../orders/inventory';
import {isTicketTierInUse, resolveEventTicketTiers} from './ticket_tiers';
import type {ticketTierStatsValidator} from './validators';

export type TicketTierStats = Infer<typeof ticketTierStatsValidator>;

/**
 * Per-tier sales for the event editor, keyed by tier id. Organizer-only and
 * advisory: the tier-list mutation re-checks removal itself.
 *
 * Reads the inventory row once, then at most one ticket per tier. Until
 * per-tier counts exist for the event (`backfillInventoryTierCounts` has not
 * reached it and no tier edit has built them), it does not rebuild them here,
 * which would read every ticket and open order in a reactive query: each tier
 * reports `soldCount: null` (not counted yet) and `canRemove: false`.
 */
export async function loadTicketTierStats(
  db: QueryCtx['db'],
  event: Doc<'events'>,
): Promise<TicketTierStats> {
  const tiers = resolveEventTicketTiers(event);
  const inventory = event.inventoryId
    ? await db.get('event_inventory', event.inventoryId)
    : null;
  const tierCounts = inventory?.tierCounts;
  if (tierCounts === undefined) {
    return Object.fromEntries(
      tiers.map((tier) => [tier.id, {soldCount: null, canRemove: false}]),
    );
  }

  const entries = await Promise.all(
    tiers.map(async (tier) => {
      const counts = getTicketTierCount({tierCounts}, tier.id);
      const inUse = await isTicketTierInUse(db, event._id, tier.id, counts);
      return [
        tier.id,
        {soldCount: counts.soldCount, canRemove: !inUse},
      ] as const;
    }),
  );
  return Object.fromEntries(entries);
}
