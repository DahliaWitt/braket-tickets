import type {Doc, Id} from '../../_generated/dataModel';
import {EVENT_VISIBILITY} from '@shared/domain/event-visibility';
import type {EventTicketTier} from '@shared/domain/ticket-tier';
import type {CallerIdentity} from '../caller_identity';
import {
  authzUserId,
  listOneHopSharedAccessOrganizers,
  organizerScope,
} from '../authz';
import {throwUnauthorized} from '../errors';
import {
  resolveEventTicketTiers,
  type EventTicketTierSource,
} from '../events/ticket_tiers';
import {type AccessCtx, canWithFallback} from './permissions';

export type PurchaseAccess =
  | {allowed: true; source: 'open_access'}
  | {allowed: true; source: 'direct'}
  | {allowed: true; source: 'shared'; viaOrganizerId: Id<'organizers'>}
  | {allowed: false};

export type PurchaseAccessGranted = Extract<PurchaseAccess, {allowed: true}>;

/**
 * True for `'public'` events only.
 * Used in purchase flows to bypass the community vetting gate.
 */
export function isOpenAccess(event: Doc<'events'>): boolean {
  return event.visibility === EVENT_VISIBILITY.PUBLIC;
}

/**
 * Whether a caller can purchase tickets for an event.
 *
 * Resolution order:
 * 1. Public events (visibility=public) -> open_access
 * 2. Guest callers cannot purchase gated events -> denied
 * 3. Direct membership/role in the event's organizer -> direct
 * 4. Membership in a one-hop trusted organizer -> shared
 * 5. Otherwise -> denied
 */
export async function canPurchaseEvent(
  ctx: AccessCtx,
  identity: CallerIdentity,
  event: Doc<'events'>,
): Promise<PurchaseAccess> {
  return canPurchaseEventForUser(
    ctx,
    identity.type === 'user' ? identity.userId : null,
    event,
  );
}

/**
 * Whether the current user-or-guest caller can purchase tickets for an event.
 *
 * Use this from read-model queries that only have an optional authenticated
 * user id. Mutations/actions that already resolved a full CallerIdentity should
 * call `canPurchaseEvent`.
 */
export async function canPurchaseEventForUser(
  ctx: AccessCtx,
  userId: Id<'users'> | null,
  event: Doc<'events'>,
): Promise<PurchaseAccess> {
  if (isOpenAccess(event)) {
    return {allowed: true, source: 'open_access'};
  }

  if (userId === null) {
    return {allowed: false};
  }

  return resolvePurchaseAccessForUser(ctx, userId, event.organizerId);
}

/**
 * Resolve purchase access for an authenticated user against an organizer.
 *
 * This is the core trust-ladder resolution shared by `canPurchaseEvent` after
 * open-access and guest checks, and by trust-link read models.
 */
export async function resolvePurchaseAccessForUser(
  ctx: AccessCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
): Promise<PurchaseAccess> {
  if (
    await canWithFallback(
      ctx,
      authzUserId(userId),
      'event:purchase',
      organizerScope(organizerId),
    )
  ) {
    return {allowed: true, source: 'direct'};
  }

  const trustedOrganizers = await listOneHopSharedAccessOrganizers(
    ctx,
    organizerId,
  );
  for (const trustedOrg of trustedOrganizers) {
    if (
      await canWithFallback(
        ctx,
        authzUserId(userId),
        'event:purchase',
        organizerScope(trustedOrg._id),
      )
    ) {
      return {allowed: true, source: 'shared', viaOrganizerId: trustedOrg._id};
    }
  }

  return {allowed: false};
}

/**
 * Narrows an event purchase grant to one of the event's tiers. A tier with a
 * `visibility` is vetted-only: on a `public` event, where the grant is
 * `open_access`, the caller must clear the same trust ladder a private event
 * uses, and the result names that real source. Guests are never vetted. A
 * tier never widens its event, so any other grant comes back unchanged.
 */
export async function canPurchaseTicketTier(
  ctx: AccessCtx,
  identity: CallerIdentity,
  event: Pick<Doc<'events'>, 'organizerId'>,
  tier: Pick<EventTicketTier, 'visibility'> | undefined,
  eventAccess: PurchaseAccessGranted,
): Promise<PurchaseAccess> {
  return canPurchaseTicketTierForUser(
    ctx,
    identity.type === 'user' ? identity.userId : null,
    event,
    tier,
    eventAccess,
  );
}

/**
 * `canPurchaseTicketTier` for read-model queries that only have an optional
 * authenticated user id. `null` is an anonymous or guest caller.
 */
export async function canPurchaseTicketTierForUser(
  ctx: AccessCtx,
  userId: Id<'users'> | null,
  event: Pick<Doc<'events'>, 'organizerId'>,
  tier: Pick<EventTicketTier, 'visibility'> | undefined,
  eventAccess: PurchaseAccessGranted,
): Promise<PurchaseAccess> {
  if (eventAccess.source !== 'open_access' || tier?.visibility === undefined) {
    return eventAccess;
  }
  if (userId === null) {
    return {allowed: false};
  }
  return resolvePurchaseAccessForUser(ctx, userId, event.organizerId);
}

const VETTED_ONLY_TIER = {
  visibility: EVENT_VISIBILITY.PUBLIC_VIEWABLE,
} as const;

/**
 * Narrows an event purchase grant to the event's resale tickets. On a
 * `public` event with at least one vetted-only tier, resale is for vetted
 * buyers only, on every tier, so the tier gate runs as if each tier were
 * vetted-only. A denied grant, a grant that is not `open_access`, or an event
 * with no vetted-only tier comes back unchanged without a trust lookup.
 * Resale checkout, resale alerts and the event page's resale fields all
 * decide here.
 */
export async function canPurchaseResaleForUser(
  ctx: AccessCtx,
  userId: Id<'users'> | null,
  event: Pick<Doc<'events'>, 'organizerId'> & EventTicketTierSource,
  eventAccess: PurchaseAccess,
): Promise<PurchaseAccess> {
  if (
    !eventAccess.allowed ||
    !resolveEventTicketTiers(event).some(
      (tier) => tier.visibility !== undefined,
    )
  ) {
    return eventAccess;
  }
  return canPurchaseTicketTierForUser(
    ctx,
    userId,
    event,
    VETTED_ONLY_TIER,
    eventAccess,
  );
}

/**
 * Require purchase access and return the granted access details.
 * Throws on denial.
 */
export async function requireEventPurchase(
  ctx: AccessCtx,
  identity: CallerIdentity,
  event: Doc<'events'>,
): Promise<PurchaseAccessGranted> {
  const access = await canPurchaseEvent(ctx, identity, event);
  if (!access.allowed) {
    throwUnauthorized();
  }
  return access;
}
