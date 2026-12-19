import type {EventVisibility} from '@shared/domain/event-visibility';
import {
  doesTicketTierNarrowPurchase,
  type EventTicketTier,
  type TicketTierId,
} from '@shared/domain/ticket-tier';
import type {TicketTierVettedAccess} from '@ui/components/composites/ticket-tier-option/ticket-tier-option.component';

/**
 * How a tier's vetted-only setting applies to the viewer, for the tier card's
 * `vettedAccess` input.
 *
 * - `locked`: the server lists the tier in availability's `lockedTierIds`.
 * - `granted`: availability for this event has loaded (`lockedTierIds` is not
 *   `null`), the tier is not locked, and it is vetted-only on a `public`
 *   event (`doesTicketTierNarrowPurchase`).
 * - `none` otherwise. Missing availability never grants: the viewer may turn
 *   out not to qualify. On `public_viewable` and `private` events the event
 *   itself already needs vetting to buy, so no tier is singled out.
 *
 * @param lockedTierIds The availability's locked tiers, or `null` while
 *   availability for this event and viewer has not loaded.
 */
export function getTicketTierVettedAccess(
  eventVisibility: EventVisibility,
  tier: Pick<EventTicketTier, 'id' | 'visibility'>,
  lockedTierIds: ReadonlySet<TicketTierId> | null,
): TicketTierVettedAccess {
  if (lockedTierIds?.has(tier.id)) return 'locked';
  if (lockedTierIds === null) return 'none';
  return doesTicketTierNarrowPurchase(eventVisibility, tier)
    ? 'granted'
    : 'none';
}
