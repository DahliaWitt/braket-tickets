import type {EventVisibility} from '@shared/domain/event-visibility';
import {
  doesTicketTierNarrowEvent,
  type EventTicketTier,
  type TicketTierId,
} from '@shared/domain/ticket-tier';
import type {TicketTierVettedAccess} from '@ui/components/composites/ticket-tier-option/ticket-tier-option.component';

/**
 * How a tier's vetted-only setting applies to the viewer, for the tier card's
 * `vettedAccess` input. The server decides what is locked (availability's
 * `lockedTierIds`); a tier it does not lock but that narrows its event is one
 * the viewer qualifies for, so it is marked as theirs.
 */
export function getTicketTierVettedAccess(
  eventVisibility: EventVisibility,
  tier: Pick<EventTicketTier, 'id' | 'visibility'>,
  lockedTierIds: ReadonlySet<TicketTierId>,
): TicketTierVettedAccess {
  if (lockedTierIds.has(tier.id)) return 'locked';
  return doesTicketTierNarrowEvent(eventVisibility, tier) ? 'granted' : 'none';
}
