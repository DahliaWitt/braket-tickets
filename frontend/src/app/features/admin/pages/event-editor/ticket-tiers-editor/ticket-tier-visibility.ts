import {
  EVENT_VISIBILITY,
  type EventVisibility,
} from '@shared/domain/event-visibility';
import {
  doesTicketTierNarrowEvent,
  doesTicketTierNarrowPurchase,
  getEffectiveTicketTierVisibility,
  type EventTicketTier,
  type TicketTierVisibility,
} from '@shared/domain/ticket-tier';

/**
 * Plain-language copy for a tier's own visibility, worked out against the
 * event's visibility as currently picked in the editor. Pure, so the tier
 * form, the tier list, the access section, and the buyer preview all say
 * the same thing.
 *
 * Vocabulary: a tier "follows the event", is "vetted only" (stored
 * `public_viewable`), or is "vetted only, hidden" (stored `private`).
 * "Publicly viewable" and "private" name the event's own setting only.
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

export const TIER_VISIBILITY_LABELS: Record<TicketTierVisibility, string> = {
  public: 'follows the event',
  public_viewable: 'vetted only',
  private: 'vetted only, hidden',
};

/** Muted suffix for a stored setting that the event's visibility makes moot. */
export const NO_EFFECT_NOW = '(no effect now)';

export interface TicketTierVisibilityChoice {
  value: TicketTierVisibility;
  label: string;
  description: string;
  /** Who sees and buys the tier on this event, if the organizer picks this. */
  audience: VisibilityAudience;
  /** Picking this changes nothing on this event right now. */
  moot: boolean;
}

const VETTED_ONLY_DESCRIPTION =
  'everyone who sees the event sees this tier, but only vetted users can buy it.';

/**
 * What each choice does, worded for this event. Only a public event lets
 * people who are not vetted buy, so only there does "vetted only" leave
 * anyone looking at a locked tier; elsewhere the event's own vetting gate
 * (or the event being private) already covers them.
 */
function choiceDescription(
  value: TicketTierVisibility,
  eventVisibility: EventVisibility,
): string {
  switch (value) {
    case EVENT_VISIBILITY.PUBLIC:
      return 'no extra limit. whoever can see and buy the event can see and buy this tier.';
    case EVENT_VISIBILITY.PUBLIC_VIEWABLE:
      return eventVisibility === EVENT_VISIBILITY.PUBLIC
        ? `${VETTED_ONLY_DESCRIPTION} everyone else sees it locked.`
        : VETTED_ONLY_DESCRIPTION;
    case EVENT_VISIBILITY.PRIVATE:
      return 'only vetted users see this tier or buy it. it does not show up for anyone else.';
  }
}

const CHOICE_ORDER: readonly TicketTierVisibility[] = [
  EVENT_VISIBILITY.PUBLIC,
  EVENT_VISIBILITY.PUBLIC_VIEWABLE,
  EVENT_VISIBILITY.PRIVATE,
];

/** The three choices, each with its audience on this event. */
export function ticketTierVisibilityChoices(
  eventVisibility: EventVisibility,
): TicketTierVisibilityChoice[] {
  return CHOICE_ORDER.map((value) => ({
    value,
    description: choiceDescription(value, eventVisibility),
    label: TIER_VISIBILITY_LABELS[value],
    audience: describeVisibilityAudience(
      getEffectiveTicketTierVisibility(eventVisibility, {
        visibility: value,
      }),
    ),
    moot:
      value !== EVENT_VISIBILITY.PUBLIC &&
      !doesTicketTierNarrowEvent(eventVisibility, {visibility: value}),
  }));
}

const CONTEXT: Record<EventVisibility, string> = {
  private:
    'this event is private, so only vetted users see it or buy from it, and a tier setting changes nothing for now. what you pick is saved and starts to apply if you make the event publicly viewable or public under who can buy.',
  public_viewable:
    'this event is publicly viewable: anyone sees it, but only vetted users can buy. "vetted only" adds nothing here; "vetted only, hidden" keeps this tier out of sight for everyone else.',
  public:
    'this event is public: anyone sees it and anyone can buy, guests included.',
};

/** What a tier setting can do on an event with this visibility. */
export function ticketTierVisibilityContext(
  eventVisibility: EventVisibility,
): string {
  return CONTEXT[eventVisibility];
}

export interface TicketTierVisibilityMarker {
  /** Short state for a collapsed tier row: the setting's name. */
  text: string;
  icon: 'eye-off' | 'shield-check';
  /** False when the tier's setting changes nothing on this event right now. */
  active: boolean;
}

/**
 * Marker for a collapsed tier row, or null for a tier that follows its event.
 * A stored setting that changes nothing right now still shows (the row adds
 * {@link NO_EFFECT_NOW}), so the organizer knows it is there before opening
 * the event up.
 */
export function ticketTierVisibilityMarker(
  eventVisibility: EventVisibility,
  tier: TierVisibilityInput,
): TicketTierVisibilityMarker | null {
  const own = tier.visibility ?? EVENT_VISIBILITY.PUBLIC;
  if (own === EVENT_VISIBILITY.PUBLIC) return null;
  return {
    text: TIER_VISIBILITY_LABELS[own],
    icon: own === EVENT_VISIBILITY.PRIVATE ? 'eye-off' : 'shield-check',
    active: doesTicketTierNarrowEvent(eventVisibility, tier),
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
  'every tier is "vetted only, hidden", so people who are not vetted find this event with no tickets on it. if only vetted users should see the event at all, make the event private. otherwise, let at least one tier follow the event.';

export const NO_TIER_BUYABLE_WARNING =
  'every tier on sale is "vetted only", so people who are not vetted can see this event but cannot buy a ticket. if that is the plan, make the event publicly viewable, which tells them so up front. otherwise, let at least one tier follow the event.';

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

/**
 * How much of a public event's buying the tiers keep for vetted users:
 *
 * - `none`: no tier narrows who can buy, so vetting is never needed.
 * - `some`: at least one tier is vetted only (hidden or not), but people who
 *   are not vetted can still buy something.
 * - `all`: people who are not vetted cannot buy anything; this is exactly
 *   when {@link ticketTierVisibilityWarnings} warns, so the two always agree.
 *
 * Events that are not public already require vetting to buy, so they are
 * always `all`.
 */
export type PurchaseVettingScope = 'none' | 'some' | 'all';

export function purchaseVettingScope(
  eventVisibility: EventVisibility,
  tiers: readonly (TierVisibilityInput & {salesStopped: boolean})[],
): PurchaseVettingScope {
  if (eventVisibility !== EVENT_VISIBILITY.PUBLIC) return 'all';
  if (ticketTierVisibilityWarnings(eventVisibility, tiers).length > 0) {
    return 'all';
  }
  return tiers.some((tier) =>
    doesTicketTierNarrowPurchase(eventVisibility, tier),
  )
    ? 'some'
    : 'none';
}

/** Who the buyer preview stands in for. */
export type BuyerPreviewAudience = 'vetted' | 'unvetted';

/**
 * Whether this audience may buy from the event at all. People who are not
 * vetted only can on a public event; elsewhere the event page's vetting gate
 * stops them before any tier does.
 */
export function canAudienceBuyEvent(
  audience: BuyerPreviewAudience,
  eventVisibility: EventVisibility,
): boolean {
  return audience === 'vetted' || eventVisibility === EVENT_VISIBILITY.PUBLIC;
}

/**
 * How a tier appears to one audience: absent, shown but locked, shown with
 * the vetted-only mark, or shown plainly. Matches the buyer page: a tier is
 * locked only where the tier itself is what stops the buyer (a public event),
 * and marked for vetted users only where it narrows who can buy.
 */
export function ticketTierAccessFor(
  audience: BuyerPreviewAudience,
  eventVisibility: EventVisibility,
  tier: TierVisibilityInput,
): 'hidden' | 'locked' | 'granted' | 'none' {
  if (audience === 'vetted') {
    return doesTicketTierNarrowPurchase(eventVisibility, tier)
      ? 'granted'
      : 'none';
  }
  const effective = getEffectiveTicketTierVisibility(eventVisibility, tier);
  if (effective === EVENT_VISIBILITY.PRIVATE) return 'hidden';
  return doesTicketTierNarrowPurchase(eventVisibility, tier)
    ? 'locked'
    : 'none';
}
