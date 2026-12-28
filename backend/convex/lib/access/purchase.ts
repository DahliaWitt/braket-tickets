import {pruneNull} from 'convex-helpers';
import type {Doc, Id} from '../../_generated/dataModel';
import type {QueryCtx} from '../../_generated/server';
import {EVENT_VISIBILITY} from '@shared/domain/event-visibility';
import {
  hasVettedOnlyTier,
  type EventTicketTier,
} from '@shared/domain/ticket-tier';
import type {CallerIdentity} from '../caller_identity';
import {
  authz,
  authzUserId,
  listDirectTrustedOrganizers,
  listOneHopSharedAccessOrganizers,
  organizerScope,
  paginateTrustingOrganizerIds,
} from '../authz';
import {batchGetDocuments} from '../batch_utils';
import {logger} from '../logger';
import {assertTrustLinkLimit} from '../trust_links';
import {throwUnauthorized} from '../errors';
import {
  resolveEventTicketTiers,
  type EventTicketTierSource,
} from '../events/ticket_tiers';
import {
  type AccessCtx,
  canWithFallback,
  getUserPermissionSnapshot,
  memoizeOnQueryCtx,
} from './permissions';

/**
 * Maximum direct organizer memberships for which query-time shared purchase
 * resolution builds an inverted trust map (`O(1 + K)` component RPCs across
 * the entire query instead of `O(1 + C)` when dashboard batches span 30+
 * communities). Above this threshold we use forward trust lookup (`O(1)` per
 * checked organizer, 0 `authz.can` hops).
 */
export const INVERTED_TRUST_MAX_DIRECT_ORGS = 5;
export const INVERTED_TRUST_MAX_INCOMING_LINKS = 500;

type InvertedTrustIndex =
  | {
      readonly truncated: false;
      readonly sharedViaByTrustingOrgId: ReadonlyMap<
        Id<'organizers'>,
        Id<'organizers'>
      >;
    }
  | {readonly truncated: true};

const purchaseAccessCache = new WeakMap<
  QueryCtx,
  Map<string, Promise<PurchaseAccess>>
>();

const invertedTrustIndexCache = new WeakMap<
  QueryCtx,
  Map<string, Promise<InvertedTrustIndex>>
>();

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

function normalizeSortedOrganizerIds(
  ctx: AccessCtx,
  rawIds: Iterable<string>,
): Id<'organizers'>[] {
  return [
    ...new Set(
      pruneNull([...rawIds].map((id) => ctx.db.normalizeId('organizers', id))),
    ),
  ].sort();
}

async function listLiveOrganizerIds(
  ctx: AccessCtx,
  rawIds: Iterable<string>,
): Promise<Id<'organizers'>[]> {
  const ids = normalizeSortedOrganizerIds(ctx, rawIds);
  if (ids.length === 0) return [];
  const organizersById = await batchGetDocuments(ctx, 'organizers', ids);
  return ids.filter((id) => organizersById.has(id));
}

function loadInvertedTrustIndex(
  ctx: AccessCtx,
  userId: Id<'users'>,
  directOrgIds: ReadonlySet<Id<'organizers'>>,
): Promise<InvertedTrustIndex> {
  return memoizeOnQueryCtx(
    invertedTrustIndexCache,
    ctx,
    authzUserId(userId),
    async () => {
      const liveDirectOrgIds = await listLiveOrganizerIds(ctx, directOrgIds);
      if (liveDirectOrgIds.length === 0) {
        return {truncated: false, sharedViaByTrustingOrgId: new Map()};
      }

      const incomingPerOrg = await Promise.all(
        liveDirectOrgIds.map((trustedOrgId) =>
          paginateTrustingOrganizerIds(ctx, trustedOrgId, {
            cursor: null,
            numItems: INVERTED_TRUST_MAX_INCOMING_LINKS,
          }),
        ),
      );

      const sharedViaByTrustingOrgId = new Map<
        Id<'organizers'>,
        Id<'organizers'>
      >();
      for (const [index, trustedOrgId] of liveDirectOrgIds.entries()) {
        const incomingPage = incomingPerOrg[index]!;
        if (!incomingPage.isDone) {
          logger.warn(
            'authz',
            `Community ${trustedOrgId} has >${INVERTED_TRUST_MAX_INCOMING_LINKS} incoming trust links; falling back to one trust lookup per community.`,
          );
          return {truncated: true};
        }
        for (const relation of incomingPage.page) {
          const trustingOrgId = ctx.db.normalizeId(
            'organizers',
            relation.trustingOrganizerId,
          );
          if (
            trustingOrgId !== null &&
            !sharedViaByTrustingOrgId.has(trustingOrgId)
          ) {
            sharedViaByTrustingOrgId.set(trustingOrgId, trustedOrgId);
          }
        }
      }

      return {truncated: false, sharedViaByTrustingOrgId};
    },
  );
}

async function resolveSharedPurchaseAccessFromSnapshot(
  ctx: AccessCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
  directPurchaseOrgIds: ReadonlySet<Id<'organizers'>>,
): Promise<PurchaseAccess> {
  // The inverted lookup never reads this organizer's outgoing links, so it can't
  // run `assertTrustLinkLimit` like the forward and mutation paths do. The public
  // trust-link mutation enforces the limit; only test seeds can exceed it.
  if (directPurchaseOrgIds.size <= INVERTED_TRUST_MAX_DIRECT_ORGS) {
    const inverted = await loadInvertedTrustIndex(
      ctx,
      userId,
      directPurchaseOrgIds,
    );
    if (!inverted.truncated) {
      const viaOrganizerId = inverted.sharedViaByTrustingOrgId.get(organizerId);
      return viaOrganizerId !== undefined
        ? {allowed: true, source: 'shared', viaOrganizerId}
        : {allowed: false};
    }
  }

  // Forward fallback for K > INVERTED_TRUST_MAX_DIRECT_ORGS or cap truncation.
  const relations = await listDirectTrustedOrganizers(ctx, organizerId);
  const trustedOrgIds = normalizeSortedOrganizerIds(
    ctx,
    relations.map((r) => r.objectId),
  );
  assertTrustLinkLimit(trustedOrgIds.length);

  const liveMatches = await listLiveOrganizerIds(
    ctx,
    trustedOrgIds.filter((id) => directPurchaseOrgIds.has(id)),
  );
  return liveMatches[0]
    ? {allowed: true, source: 'shared', viaOrganizerId: liveMatches[0]}
    : {allowed: false};
}

async function computePurchaseAccessFallback(
  ctx: AccessCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
): Promise<PurchaseAccess> {
  const uid = authzUserId(userId);
  if (
    await canWithFallback(
      ctx,
      uid,
      'event:purchase',
      organizerScope(organizerId),
    )
  ) {
    return {allowed: true, source: 'direct'};
  }

  // The direct `canWithFallback` check above already proved `userId` is not a
  // platform admin (no writes occur in between), so check scoped membership
  // directly here to avoid repeating `platform:admin` on every trusted org.
  // Sort by `_id` ascending so attribution matches the query-time snapshot path.
  const trustedOrganizers = (
    await listOneHopSharedAccessOrganizers(ctx, organizerId)
  ).sort((a, b) => (a._id < b._id ? -1 : a._id > b._id ? 1 : 0));
  for (const trustedOrg of trustedOrganizers) {
    if (
      await authz.can(
        ctx,
        uid,
        'event:purchase',
        organizerScope(trustedOrg._id),
      )
    ) {
      return {
        allowed: true,
        source: 'shared',
        viaOrganizerId: trustedOrg._id,
      };
    }
  }

  return {allowed: false};
}

/**
 * Resolve purchase access for an authenticated user against an organizer.
 *
 * This is the core trust-ladder resolution shared by `canPurchaseEvent` after
 * open-access and guest checks, and by trust-link read models.
 *
 * On read-only `QueryCtx`, resolves against the per-query single-hop
 * `UserPermissionSnapshot` (`O(1)` for root admins, direct members, and
 * unvetted users; `O(1 + K)` via inverted trust lookup for vetted non-direct
 * checks when `K <= INVERTED_TRUST_MAX_DIRECT_ORGS`, with automatic forward
 * and cap fallbacks). On `MutationCtx`, always bypasses caches so mid-mutation
 * membership and trust-link writes take effect immediately.
 */
export function resolvePurchaseAccessForUser(
  ctx: AccessCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
): Promise<PurchaseAccess> {
  return memoizeOnQueryCtx(
    purchaseAccessCache,
    ctx,
    `${userId}:${organizerId}`,
    async () => {
      const snapshot = await getUserPermissionSnapshot(
        ctx,
        authzUserId(userId),
      );
      if (snapshot === null) {
        return computePurchaseAccessFallback(ctx, userId, organizerId);
      }

      if (snapshot.isPlatformAdmin) {
        return {allowed: true, source: 'direct'};
      }

      const directPurchaseOrgIds =
        snapshot.listAllowedOrganizerIds('event:purchase');
      if (directPurchaseOrgIds.has(organizerId)) {
        return {allowed: true, source: 'direct'};
      }

      if (directPurchaseOrgIds.size === 0) {
        return {allowed: false};
      }

      return resolveSharedPurchaseAccessFromSnapshot(
        ctx,
        userId,
        organizerId,
        directPurchaseOrgIds,
      );
    },
  );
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
    !hasVettedOnlyTier(resolveEventTicketTiers(event))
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
