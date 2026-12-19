import type {Doc, Id} from '../../_generated/dataModel';
import {EVENT_VISIBILITY} from '@shared/domain/event-visibility';
import {
  getEffectiveTicketTierVisibility,
  type EventTicketTier,
  type TicketTierId,
} from '@shared/domain/ticket-tier';
import type {CallerIdentity} from '../caller_identity';
import {resolveEventTicketTiers} from '../events/ticket_tiers';
import type {AccessCtx} from './permissions';
import {
  resolvePurchaseAccessForUser,
  type PurchaseAccess,
  type PurchaseAccessGranted,
} from './purchase';

/**
 * What one tier means to one caller, on top of the event's own gate (the
 * caller already passed `canViewEvent`, and `canPurchaseEvent` for buying):
 *
 * - `buyable`: the tier adds no restriction.
 * - `locked`: the caller sees the tier but only vetted members may buy it.
 * - `hidden`: the tier does not exist for this caller.
 *
 * See the rules table on `TicketTierVisibility` in `shared/domain/ticket-tier.ts`.
 */
export type TicketTierAccess = 'buyable' | 'locked' | 'hidden';

type TierEvent = Pick<Doc<'events'>, 'visibility'>;
type TierVisibilitySource = Pick<EventTicketTier, 'visibility'>;

/**
 * Whether the caller's vetted status decides this tier. On a `private` event
 * everyone past the event gate is vetted, so no tier there depends on it.
 */
function doesTierDependOnVetting(
  event: TierEvent,
  tier: TierVisibilitySource,
): boolean {
  return (
    event.visibility !== EVENT_VISIBILITY.PRIVATE &&
    getEffectiveTicketTierVisibility(event.visibility, tier) !==
      EVENT_VISIBILITY.PUBLIC
  );
}

/** Whether an unvetted caller would not see this tier at all. */
function isTierHiddenFromUnvetted(
  event: TierEvent,
  tier: TierVisibilitySource,
): boolean {
  return (
    event.visibility !== EVENT_VISIBILITY.PRIVATE &&
    getEffectiveTicketTierVisibility(event.visibility, tier) ===
      EVENT_VISIBILITY.PRIVATE
  );
}

/** Pure rule: a tier's access for a caller whose vetted status is known. */
export function getTicketTierAccess(
  event: TierEvent,
  tier: TierVisibilitySource,
  vetted: boolean,
): TicketTierAccess {
  if (vetted || !doesTierDependOnVetting(event, tier)) {
    return 'buyable';
  }
  return getEffectiveTicketTierVisibility(event.visibility, tier) ===
    EVENT_VISIBILITY.PRIVATE
    ? 'hidden'
    : 'locked';
}

/**
 * Per-request memo of vetted status, keyed on the live ctx so it lives for
 * one Convex function call. List and batch reads ask once per
 * (caller, organizer) however many events share that organizer.
 */
const vettedAccessCache = new WeakMap<
  AccessCtx,
  Map<string, Promise<PurchaseAccess>>
>();

function resolveVettedAccessCached(
  ctx: AccessCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
): Promise<PurchaseAccess> {
  let perCtx = vettedAccessCache.get(ctx);
  if (perCtx === undefined) {
    perCtx = new Map();
    vettedAccessCache.set(ctx, perCtx);
  }
  const key = `${userId}:${organizerId}`;
  let cached = perCtx.get(key);
  if (cached === undefined) {
    cached = resolvePurchaseAccessForUser(ctx, userId, organizerId);
    perCtx.set(key, cached);
  }
  return cached;
}

/**
 * The caller's vetted access for the event's organizer. Reuses an event-level
 * purchase answer when it already settles the question: on a non-public event
 * that answer is the vetted answer; on a public event `open_access` says
 * nothing about vetting, so the trust ladder runs.
 */
async function resolveVettedAccess(
  ctx: AccessCtx,
  userId: Id<'users'> | null,
  event: Pick<Doc<'events'>, 'visibility' | 'organizerId'>,
  eventPurchaseAccess: PurchaseAccess | undefined,
): Promise<PurchaseAccess> {
  if (userId === null) {
    return {allowed: false};
  }
  if (eventPurchaseAccess !== undefined) {
    if (eventPurchaseAccess.allowed) {
      if (eventPurchaseAccess.source !== 'open_access') {
        return eventPurchaseAccess;
      }
    } else if (event.visibility !== EVENT_VISIBILITY.PUBLIC) {
      return eventPurchaseAccess;
    }
  }
  return resolveVettedAccessCached(ctx, userId, event.organizerId);
}

export interface EventTicketTierAccess {
  /** Every tier with its access for this caller, in event order. */
  readonly tiers: ReadonlyArray<{
    tier: EventTicketTier;
    access: TicketTierAccess;
  }>;
  /** Vetted access, when some tier needed it; `null` when none did. */
  readonly vettedAccess: PurchaseAccess | null;
  /** Access for a tier id; `undefined` when the event has no such tier. */
  accessFor(tierId: TicketTierId): TicketTierAccess | undefined;
  /** Tiers the caller may see, in event order. */
  visibleTiers(): EventTicketTier[];
  /**
   * Visible tiers the caller may not buy, whatever the event gate says. For
   * the buyer-facing list use `listLockedTicketTierIds`.
   */
  lockedTierIds(): TicketTierId[];
  /** Whether the caller may see the tier (unknown ids are not visible). */
  isVisible(tierId: TicketTierId): boolean;
  /** Whether the caller may buy the tier (unknown ids are not buyable). */
  isBuyable(tierId: TicketTierId): boolean;
}

function buildEventTicketTierAccess(
  event: Doc<'events'>,
  vettedAccess: PurchaseAccess | null,
  vetted: boolean = vettedAccess?.allowed === true,
): EventTicketTierAccess {
  const tiers = resolveEventTicketTiers(event).map((tier) => ({
    tier,
    access: getTicketTierAccess(event, tier, vetted),
  }));
  const byId = new Map(tiers.map((entry) => [entry.tier.id, entry.access]));
  return {
    tiers,
    vettedAccess,
    accessFor: (tierId) => byId.get(tierId),
    visibleTiers: () =>
      tiers
        .filter((entry) => entry.access !== 'hidden')
        .map((entry) => entry.tier),
    lockedTierIds: () =>
      tiers
        .filter((entry) => entry.access === 'locked')
        .map((entry) => entry.tier.id),
    isVisible: (tierId) => {
      const access = byId.get(tierId);
      return access !== undefined && access !== 'hidden';
    },
    isBuyable: (tierId) => byId.get(tierId) === 'buyable',
  };
}

/**
 * Resolves see/locked/buy for every tier of an event for one caller. Vetted
 * status is looked up only when some tier depends on it, and at most once per
 * (caller, organizer) per request. Pass the event-level purchase access when
 * the caller already has it so non-public events need no extra lookup.
 *
 * Organizer surfaces (editor, management, analytics, check-in, exports,
 * scanner lists, emails, receipts) do not call this: they show every tier.
 */
export async function resolveEventTicketTierAccess(
  ctx: AccessCtx,
  userId: Id<'users'> | null,
  event: Doc<'events'>,
  options: {eventPurchaseAccess?: PurchaseAccess} = {},
): Promise<EventTicketTierAccess> {
  const needsVetting = resolveEventTicketTiers(event).some((tier) =>
    doesTierDependOnVetting(event, tier),
  );
  const vettedAccess = needsVetting
    ? await resolveVettedAccess(ctx, userId, event, options.eventPurchaseAccess)
    : null;
  return buildEventTicketTierAccess(event, vettedAccess);
}

/**
 * Tiers to show the caller as locked: visible, not buyable, and the tier
 * itself is why. Only a caller who may buy from the event gets any; when the
 * event gate already stops them (a `public_viewable` event, unvetted) the list
 * is empty and the event-level gate explains it. Hidden tiers are never here.
 */
export function listLockedTicketTierIds(
  tierAccess: EventTicketTierAccess,
  eventPurchaseAccess: PurchaseAccess,
): TicketTierId[] {
  return eventPurchaseAccess.allowed ? tierAccess.lockedTierIds() : [];
}

/**
 * Tiers a buyer-facing payload may carry for this caller. Looks up vetted
 * status only when the event has a tier an unvetted caller may not see, so
 * ordinary events cost nothing extra.
 */
export async function listTicketTiersVisibleToUser(
  ctx: AccessCtx,
  userId: Id<'users'> | null,
  event: Doc<'events'>,
): Promise<EventTicketTier[]> {
  const tiers = resolveEventTicketTiers(event);
  if (!tiers.some((tier) => isTierHiddenFromUnvetted(event, tier))) {
    return tiers;
  }
  const vettedAccess = await resolveVettedAccess(ctx, userId, event, undefined);
  return buildEventTicketTierAccess(event, vettedAccess).visibleTiers();
}

/** Tiers an anonymous caller may see. Needs no lookup. */
export function listTicketTiersVisibleToAnonymous(
  event: Doc<'events'>,
): EventTicketTier[] {
  return buildEventTicketTierAccess(event, {allowed: false}).visibleTiers();
}

/**
 * Tiers a ticket holder's payload carries: what they may see today plus the
 * tiers of their own tickets, so they can always name what they hold without
 * learning about the event's other hidden tiers.
 */
export async function listTicketTiersForHolder(
  ctx: AccessCtx,
  userId: Id<'users'>,
  event: Doc<'events'>,
  heldTierIds: ReadonlySet<TicketTierId>,
): Promise<EventTicketTier[]> {
  const visible = new Set(
    (await listTicketTiersVisibleToUser(ctx, userId, event)).map(
      (tier) => tier.id,
    ),
  );
  return resolveEventTicketTiers(event).filter(
    (tier) => visible.has(tier.id) || heldTierIds.has(tier.id),
  );
}

export type TicketTierPurchaseDecision =
  /** May buy; `access` is the trust to record on the order. */
  | {kind: 'granted'; access: PurchaseAccessGranted}
  /** Sees the tier but may not buy it: vetted members only. */
  | {kind: 'locked'}
  /** No such tier for this caller: unknown id or a tier they may not see. */
  | {kind: 'unavailable'};

/**
 * Whether a caller who passed the event purchase gate may buy one tier. A
 * vetted-only tier on a public event records the vetted source (direct or
 * shared) as the order's trust, since that is why the purchase is allowed.
 */
export async function canPurchaseTicketTier(
  ctx: AccessCtx,
  identity: CallerIdentity,
  event: Doc<'events'>,
  tierId: TicketTierId,
  eventPurchaseAccess: PurchaseAccessGranted,
): Promise<TicketTierPurchaseDecision> {
  const tier = resolveEventTicketTiers(event).find(
    (candidate) => candidate.id === tierId,
  );
  if (!tier) {
    return {kind: 'unavailable'};
  }
  if (!doesTierDependOnVetting(event, tier)) {
    return {kind: 'granted', access: eventPurchaseAccess};
  }
  const vettedAccess = await resolveVettedAccess(
    ctx,
    identity.type === 'user' ? identity.userId : null,
    event,
    eventPurchaseAccess,
  );
  if (vettedAccess.allowed) {
    return {kind: 'granted', access: vettedAccess};
  }
  return getTicketTierAccess(event, tier, false) === 'hidden'
    ? {kind: 'unavailable'}
    : {kind: 'locked'};
}

/**
 * Primary stock left in the tiers `includeTier` accepts, under the rules of
 * `getRemainingPrimaryInventory` (see `EventInventory.remainingInTiers`).
 */
export type RemainingInTiers = (
  includeTier: (tierId: TicketTierId) => boolean,
) => number;

/**
 * Whether the event is sold out for this caller: no primary stock is left in
 * any tier they can see, buyable or locked. Hidden tiers do not count, so a
 * caller who cannot see a tier gets the answer they would get if it did not
 * exist. A caller who sees every tier gets the event-wide answer.
 */
export function isEventSoldOutForCaller(
  tierAccess: Pick<EventTicketTierAccess, 'isVisible'>,
  remainingInTiers: RemainingInTiers,
): boolean {
  return remainingInTiers((tierId) => tierAccess.isVisible(tierId)) === 0;
}

/**
 * Whether resale is open to this caller for a listed ticket: the event is sold
 * out for them and they may buy the ticket's tier. Without a tier (an alert
 * job scheduled before listings passed one), they must be able to buy every
 * tier. The event gate (`canPurchaseEvent`) is checked separately.
 */
export function isResaleOpenForCaller(
  tierAccess: EventTicketTierAccess,
  remainingInTiers: RemainingInTiers,
  tierId: TicketTierId | undefined,
): boolean {
  const canBuyListedTier =
    tierId === undefined
      ? tierAccess.tiers.every((entry) => entry.access === 'buyable')
      : tierAccess.isBuyable(tierId);
  return (
    canBuyListedTier && isEventSoldOutForCaller(tierAccess, remainingInTiers)
  );
}

/**
 * `isResaleOpenForCaller` for a vetted and for an unvetted buyer, from the
 * event alone, with no lookups. When the two agree, every buyer past the event
 * gate gets the same answer and nobody's vetted status needs resolving; only
 * when they differ does the answer depend on who the buyer is.
 */
export function getResaleOpenByVettedStatus(
  event: Doc<'events'>,
  remainingInTiers: RemainingInTiers,
  tierId: TicketTierId | undefined,
): {vetted: boolean; unvetted: boolean} {
  const openFor = (vetted: boolean) =>
    isResaleOpenForCaller(
      buildEventTicketTierAccess(event, null, vetted),
      remainingInTiers,
      tierId,
    );
  return {vetted: openFor(true), unvetted: openFor(false)};
}
