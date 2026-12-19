import {
  EVENT_VISIBILITY,
  type EventVisibility,
} from '@shared/domain/event-visibility';
import {
  doesTicketTierNarrowEvent,
  getEffectiveTicketTierVisibility,
  type EventTicketTier,
  type TicketTierVisibility,
} from '@shared/domain/ticket-tier';

/**
 * Plain-language copy for a tier's own visibility, worked out against the
 * event's visibility as currently picked in the editor. Pure, so the tier
 * form, the tier list, the access section, and the buyer preview all say
 * the same thing.
 */

type TierVisibilityInput = Pick<EventTicketTier, 'visibility'>;

/** Who sees and who buys, in the event visibility selector's words. */
export interface VisibilityAudience {
  view: string;
  buy: string;
}

const VETTED = 'signed-in vetted users';

const AUDIENCE: Record<EventVisibility, VisibilityAudience> = {
  private: {view: VETTED, buy: VETTED},
  public_viewable: {view: 'anyone', buy: VETTED},
  public: {view: 'anyone', buy: 'anyone'},
};

/** The view/buy line for a visibility once it applies. */
export function describeVisibilityAudience(
  visibility: EventVisibility,
): VisibilityAudience {
  return AUDIENCE[visibility];
}

export interface TicketTierVisibilityChoice {
  value: TicketTierVisibility;
  label: string;
  description: string;
  /** Who sees and buys the tier on this event, if the organizer picks this. */
  audience: VisibilityAudience;
  /** Why picking this changes nothing on this event right now, or null. */
  inactiveNote: string | null;
}

const CHOICES: readonly {
  value: TicketTierVisibility;
  label: string;
  description: string;
}[] = [
  {
    value: EVENT_VISIBILITY.PUBLIC,
    label: 'follows the event',
    description:
      'no extra limit. whoever can see and buy the event can see and buy this tier.',
  },
  {
    value: EVENT_VISIBILITY.PUBLIC_VIEWABLE,
    label: 'publicly viewable',
    description:
      'everyone who sees the event sees this tier, but only vetted users can buy it. everyone else sees it locked.',
  },
  {
    value: EVENT_VISIBILITY.PRIVATE,
    label: 'private',
    description:
      'only vetted users see and buy this tier. everyone else does not see it at all.',
  },
];

function inactiveNote(
  eventVisibility: EventVisibility,
  value: TicketTierVisibility,
): string | null {
  if (value === EVENT_VISIBILITY.PUBLIC) return null;
  if (doesTicketTierNarrowEvent(eventVisibility, {visibility: value})) {
    return null;
  }
  return eventVisibility === EVENT_VISIBILITY.PRIVATE
    ? 'no effect while the event is private. it applies if you open the event up.'
    : 'no effect: the event is already publicly viewable.';
}

/** The three choices, each with its audience on this event. */
export function ticketTierVisibilityChoices(
  eventVisibility: EventVisibility,
): TicketTierVisibilityChoice[] {
  return CHOICES.map((choice) => ({
    ...choice,
    audience: describeVisibilityAudience(
      getEffectiveTicketTierVisibility(eventVisibility, {
        visibility: choice.value,
      }),
    ),
    inactiveNote: inactiveNote(eventVisibility, choice.value),
  }));
}

const CONTEXT: Record<EventVisibility, string> = {
  private:
    'this event is private, so only signed-in vetted users see or buy any of its tiers. a setting here changes nothing for now; it is saved and applies if you make the event publicly viewable or public under who can buy.',
  public_viewable:
    'this event is publicly viewable: anyone sees it, only signed-in vetted users buy. publicly viewable changes nothing for this tier; private hides it from everyone who is not vetted.',
  public:
    'this event is public: anyone sees it and anyone can buy, guests included. publicly viewable lets only vetted users buy this tier; private also hides it from everyone else.',
};

/** What a tier setting can do on an event with this visibility. */
export function ticketTierVisibilityContext(
  eventVisibility: EventVisibility,
): string {
  return CONTEXT[eventVisibility];
}

export interface TicketTierVisibilityMarker {
  /** Short state for a collapsed tier row. */
  text: string;
  icon: 'eye-off' | 'shield-check';
  /** False when the tier's setting changes nothing on this event right now. */
  active: boolean;
}

/**
 * Marker for a collapsed tier row, or null for a tier that follows its event.
 * A stored setting that changes nothing right now still shows, marked as such,
 * so the organizer knows it is there before opening the event up.
 */
export function ticketTierVisibilityMarker(
  eventVisibility: EventVisibility,
  tier: TierVisibilityInput,
): TicketTierVisibilityMarker | null {
  const own = tier.visibility ?? EVENT_VISIBILITY.PUBLIC;
  if (own === EVENT_VISIBILITY.PUBLIC) return null;
  const active = doesTicketTierNarrowEvent(eventVisibility, tier);
  const base =
    own === EVENT_VISIBILITY.PRIVATE
      ? {text: 'only vetted can see', icon: 'eye-off' as const}
      : {text: 'only vetted can buy', icon: 'shield-check' as const};
  return {
    ...base,
    text: active ? base.text : `${base.text} (no effect now)`,
    active,
  };
}

/** Tiers whose own setting keeps some of the event's audience out right now. */
export function countNarrowingTicketTiers(
  eventVisibility: EventVisibility,
  tiers: readonly TierVisibilityInput[],
): number {
  return tiers.filter((tier) =>
    doesTicketTierNarrowEvent(eventVisibility, tier),
  ).length;
}

export type TicketTierVisibilityWarningId = 'all-hidden' | 'none-buyable';

export interface TicketTierVisibilityWarning {
  id: TicketTierVisibilityWarningId;
  message: string;
}

export const ALL_TIERS_HIDDEN_WARNING =
  'every tier is private, so people who are not vetted see this event with no tickets on it. if only vetted users should find it, make the event private; otherwise let a tier follow the event.';

export const NO_TIER_BUYABLE_WARNING =
  'every tier on sale is for vetted users only, so people who are not vetted can see this event but cannot buy a ticket. if that is the intent, make the event publicly viewable, which says so up front; otherwise let a tier follow the event.';

/**
 * Non-blocking warnings about the tier settings as a whole:
 *
 * - `all-hidden`: the event is visible to people who are not vetted, but every
 *   tier is hidden from them, so they see an event with no tickets.
 * - `none-buyable`: the event is public, so anyone can see it and expects to
 *   buy, but every tier still on sale is for vetted users only.
 *
 * A private event never warns (tier settings change nothing there), and a
 * publicly viewable event with vetted-only tiers is what that event already
 * is. Tiers with sales stopped do not count as buyable.
 */
export function ticketTierVisibilityWarnings(
  eventVisibility: EventVisibility,
  tiers: readonly (TierVisibilityInput & {salesStopped: boolean})[],
): TicketTierVisibilityWarning[] {
  if (eventVisibility === EVENT_VISIBILITY.PRIVATE || tiers.length === 0) {
    return [];
  }
  const effective = tiers.map((tier) => ({
    visibility: getEffectiveTicketTierVisibility(eventVisibility, tier),
    salesStopped: tier.salesStopped,
  }));
  if (effective.every((tier) => tier.visibility === EVENT_VISIBILITY.PRIVATE)) {
    return [{id: 'all-hidden', message: ALL_TIERS_HIDDEN_WARNING}];
  }
  if (eventVisibility !== EVENT_VISIBILITY.PUBLIC) return [];
  const onSale = effective.filter((tier) => !tier.salesStopped);
  if (
    onSale.length > 0 &&
    onSale.every((tier) => tier.visibility !== EVENT_VISIBILITY.PUBLIC)
  ) {
    return [{id: 'none-buyable', message: NO_TIER_BUYABLE_WARNING}];
  }
  return [];
}

/** Who the buyer preview stands in for. */
export type BuyerPreviewAudience = 'vetted' | 'unvetted';

/**
 * How a tier appears to one audience: absent, shown but locked, shown with
 * the vetted-only mark, or shown plainly. Matches what the buyer page does
 * with the server's tier list and `lockedTierIds`.
 */
export function ticketTierAccessFor(
  audience: BuyerPreviewAudience,
  eventVisibility: EventVisibility,
  tier: TierVisibilityInput,
): 'hidden' | 'locked' | 'granted' | 'none' {
  const effective = getEffectiveTicketTierVisibility(eventVisibility, tier);
  if (audience === 'vetted') {
    return doesTicketTierNarrowEvent(eventVisibility, tier)
      ? 'granted'
      : 'none';
  }
  if (effective === EVENT_VISIBILITY.PRIVATE) return 'hidden';
  if (effective === EVENT_VISIBILITY.PUBLIC_VIEWABLE) return 'locked';
  return 'none';
}
