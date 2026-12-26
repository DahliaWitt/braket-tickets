/**
 * Unified access-decision module.
 *
 * Every authorization check in the application should route through this
 * module. It consolidates event, community, and platform permission checks
 * into a single surface so callers never need to reason about scope fallback,
 * trust-link traversal, or visibility semantics directly.
 *
 * Implementation details:
 * - Scoped permission checks fall back to global scope for root_admin coverage.
 * - Purchase access resolves the full trust ladder: open_access -> direct -> shared -> denied.
 * - Visibility helpers in this module resolve the `visibility` enum and event lifecycle.
 *
 * Performance notes:
 *
 * On read-only `QueryCtx`, `getUserPermissionSnapshot` loads all effective
 * permissions for a user in one indexed `authz.getUserPermissions` component
 * query (memoized per `(QueryCtx, userId)` via WeakMap, falling back to
 * per-scope `authz.can` if the 1000-row cap is reached). Every `isPlatformAdmin`,
 * `canWithFallback`, `canViewCommunity`, `canModifyEventForRestrictedView`, and
 * direct `resolvePurchaseAccessForUser` check in that query resolves from that
 * single snapshot in O(1) memory with 0 extra `authz.can` hops:
 *
 *  - unvetted user (K = 0), any number of events/orgs: 1 component query total
 *    (0 trust-link lookups, 0 `authz.can`).
 *  - root_admin or direct member: 1 component query total.
 *  - vetted member (K <= 5 orgs) checking other communities: 1 permission
 *    snapshot + K inverted trust-link queries (`getObjectRelations`) total for
 *    the entire query, independent of event/community count C.
 *  - vetted member (K > 5 orgs) or truncated incoming trust query: 1 snapshot
 *    + 1 forward `getSubjectRelations` per checked organizer, 0 `authz.can`.
 *
 * On `MutationCtx`, all caches are bypassed so mid-mutation role, membership,
 * and trust-link writes take effect immediately.
 *
 * Naming convention:
 *
 * can* functions: canViewEvent, canEditEvent, canPurchaseEvent, etc.
 * require* functions: requireViewEvent, requireEditEvent, requireEventPurchase, etc.
 * Both use verb-first ordering (canViewX, requireViewX) for consistency.
 * requireEventPurchase is the exception — it returns PurchaseAccessGranted,
 * so the noun-first name distinguishes it from the void-returning require* functions.
 */

import type {Doc, Id} from '../_generated/dataModel';
import {internalQuery} from '../_generated/server';
import {v} from 'convex/values';
import {EVENT_VISIBILITY} from '@shared/domain/event-visibility';
import {
  authzUserId,
  getEffectivePermissionsForScopeAndGlobal,
  isCommunityAdmin,
  isCommunityMember,
  listOneHopTrustingAccessOrganizers,
  listUserOrganizerIdsByRoles,
  organizerScope,
} from './authz';
import {
  derivePublicationStatus,
  isPublishedCommunity,
} from './community_status';
import {throwNotFound, throwUnauthorized} from './errors';
import {requireUser} from './auth_identity';
import {
  type AccessCtx,
  buildUserPermissionSnapshot,
  canWithFallback,
  isPlatformAdminCached,
} from './access/permissions';
import {resolvePurchaseAccessForUser} from './access/purchase';

// Re-export canonical publication-status helpers so callers already importing
// them from `lib/access.ts` keep working. Single source lives in
// `lib/community_status.ts`.
export {derivePublicationStatus, isPublishedCommunity};
export {
  canPurchaseEvent,
  canPurchaseEventForUser,
  canPurchaseResaleForUser,
  canPurchaseTicketTier,
  canPurchaseTicketTierForUser,
  isOpenAccess,
  requireEventPurchase,
  resolvePurchaseAccessForUser,
  type PurchaseAccess,
  type PurchaseAccessGranted,
} from './access/purchase';
export {
  isOrderOwnedByIdentity,
  requireGuestCheckoutAccess,
} from './orders/access';

// Shared types

export type EventAnalyticsAccess =
  | {authorized: true; isDoorStaff: boolean}
  | {authorized: false; isDoorStaff: false};

export type CheckInAccess = {
  canScan: boolean;
  isEditor: boolean;
};

export type UserOrganizerApproval =
  | {organizer: Doc<'organizers'>; source: 'direct'}
  | {
      organizer: Doc<'organizers'>;
      source: 'shared';
      viaOrganizer: Doc<'organizers'>;
    };

type EventVisibilityOrganizer = Pick<
  Doc<'organizers'>,
  '_id' | 'status'
> | null;

type EventViewOptions = {
  organizer?: EventVisibilityOrganizer;
};

/**
 * True for `'public_viewable'` and `'public'` events.
 * Used in RLS read rules and availability queries to allow unauthenticated access.
 */
export function isPubliclyVisible(event: Doc<'events'>): boolean {
  return (
    event.visibility === EVENT_VISIBILITY.PUBLIC_VIEWABLE ||
    event.visibility === EVENT_VISIBILITY.PUBLIC
  );
}

// Private helpers

async function loadEventOrganizer(
  ctx: AccessCtx,
  event: Doc<'events'>,
  options?: EventViewOptions,
): Promise<EventVisibilityOrganizer> {
  if (options?.organizer !== undefined) {
    return options.organizer;
  }
  return ctx.db.get('organizers', event.organizerId);
}

function requiresScopedEventView(
  event: Doc<'events'>,
  organizer: EventVisibilityOrganizer,
): boolean {
  return (
    event.status !== 'published' ||
    organizer === null ||
    !isPublishedCommunity(organizer)
  );
}

// Event access

/**
 * Whether a user (or anonymous visitor) can view an event.
 *
 * This is the single source of truth for event read access:
 * - Draft, cancelled, orphaned, and draft-community events are readable only by
 *   organizers who can modify the event (event:manage/edit) — community admins,
 *   and root admins via the global fallback. Members and door-staff scanners are
 *   intentionally excluded, mirroring the lifecycle gates in canViewEventRoster
 *   and canScanEvent, which deny scanners on non-published events. Gating on a
 *   modify permission (rather than a dedicated "view" permission) keeps this
 *   robust: members/scanners never hold manage/edit, so no stale grant can
 *   reopen access to unpublished/cancelled events.
 * - Published public/public_viewable events in live communities are readable by everyone.
 * - Published private events in live communities require purchase eligibility.
 */
export async function canViewEvent(
  ctx: AccessCtx,
  userId: Id<'users'> | null,
  event: Doc<'events'>,
  options?: EventViewOptions,
): Promise<boolean> {
  const organizer = await loadEventOrganizer(ctx, event, options);
  if (
    event.status === 'published' &&
    organizer &&
    isPublishedCommunity(organizer)
  ) {
    if (isPubliclyVisible(event)) return true;

    if (userId !== null) {
      const purchaseAccess = await resolvePurchaseAccessForUser(
        ctx,
        userId,
        event.organizerId,
      );
      if (purchaseAccess.allowed) return true;
    }
  }

  if (userId !== null && requiresScopedEventView(event, organizer)) {
    return canModifyEventForRestrictedView(ctx, userId, event);
  }
  return false;
}

/**
 * Whether a user has organizer-level rights to view an event that is not
 * publicly viewable (draft, cancelled, orphaned, or in an unpublished
 * community). Restricted to those who can modify the event — community admins
 * and root admins (via the global fallback).
 *
 * Deliberately checks event:manage/edit rather than roster/scan: a door-staff
 * scanner's read access ends when an event leaves published state (see
 * canViewEventRoster / canScanEvent), so it must not see unpublished or
 * cancelled events here either. Regular members hold neither manage nor edit
 * and are therefore denied.
 */
async function canModifyEventForRestrictedView(
  ctx: AccessCtx,
  userId: Id<'users'>,
  event: Doc<'events'>,
): Promise<boolean> {
  const uid = authzUserId(userId);
  const scope = organizerScope(event.organizerId);
  if (await canWithFallback(ctx, uid, 'event:manage', scope)) {
    return true;
  }
  return canWithFallback(ctx, uid, 'event:edit', scope);
}

export async function filterViewableEvents(
  ctx: AccessCtx,
  userId: Id<'users'> | null,
  events: ReadonlyArray<Doc<'events'>>,
  options?: {
    /** Optional extra predicate on each event's organizer (e.g. public directory eligibility). */
    organizerPredicate?: (organizer: Doc<'organizers'>) => boolean;
  },
): Promise<Doc<'events'>[]> {
  const uniqueOrganizerIds = [
    ...new Set(events.map((event) => event.organizerId)),
  ];
  const organizers = await Promise.all(
    uniqueOrganizerIds.map((organizerId) =>
      ctx.db.get('organizers', organizerId),
    ),
  );
  const organizerById = new Map(
    uniqueOrganizerIds.map((organizerId, index) => [
      organizerId,
      organizers[index] ?? null,
    ]),
  );

  const organizerPredicate = options?.organizerPredicate;
  const decisions = await Promise.all(
    events.map(async (event) => {
      const organizer = organizerById.get(event.organizerId) ?? null;
      if (
        organizerPredicate &&
        (organizer === null || !organizerPredicate(organizer))
      ) {
        return false;
      }
      return canViewEvent(ctx, userId, event, {organizer});
    }),
  );

  return events.filter((_, index) => decisions[index]);
}

/**
 * Whether a user can view the event roster (attendee list).
 *
 * - Event managers can always see the roster.
 * - Roster-scoped users (scanners) can see it only for published events.
 */
export async function canViewEventRoster(
  ctx: AccessCtx,
  userId: Id<'users'>,
  event: Doc<'events'>,
): Promise<boolean> {
  if (
    await canWithFallback(
      ctx,
      authzUserId(userId),
      'event:manage',
      organizerScope(event.organizerId),
    )
  ) {
    return true;
  }
  if (
    (await canWithFallback(
      ctx,
      authzUserId(userId),
      'event:roster',
      organizerScope(event.organizerId),
    )) &&
    event.status === 'published'
  ) {
    return true;
  }
  return false;
}

export async function canCreateEvent(
  ctx: AccessCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
): Promise<boolean> {
  return canWithFallback(
    ctx,
    authzUserId(userId),
    'event:create',
    organizerScope(organizerId),
  );
}

export async function canEditEvent(
  ctx: AccessCtx,
  userId: Id<'users'>,
  event: Doc<'events'>,
): Promise<boolean> {
  return canWithFallback(
    ctx,
    authzUserId(userId),
    'event:edit',
    organizerScope(event.organizerId),
  );
}

export async function canManageEvent(
  ctx: AccessCtx,
  userId: Id<'users'>,
  event: Doc<'events'>,
): Promise<boolean> {
  return canWithFallback(
    ctx,
    authzUserId(userId),
    'event:manage',
    organizerScope(event.organizerId),
  );
}

/**
 * The scan rule shared by `canScanEvent` and `resolveCheckInAccess`, which
 * differ only in how they look up a permission.
 *
 * - Event managers can scan any status (handles pre-publish dry runs and
 *   post-cancellation cleanups authorized by an admin).
 * - Scanner-scoped users can scan only published events. Draft and cancelled
 *   events are not scannable by non-admin scanners.
 */
async function isScanAllowed(
  event: Doc<'events'>,
  hasPermission: (
    permission: 'event:manage' | 'event:scan',
  ) => boolean | Promise<boolean>,
): Promise<boolean> {
  if (await hasPermission('event:manage')) return true;
  return event.status === 'published' && (await hasPermission('event:scan'));
}

/**
 * Whether a user can scan (check in) tickets at an event.
 *
 * Mirrors `canViewEventRoster` so the read and write boundaries for door
 * staff stay aligned on the same lifecycle gate.
 */
export async function canScanEvent(
  ctx: AccessCtx,
  userId: Id<'users'>,
  event: Doc<'events'>,
): Promise<boolean> {
  return isScanAllowed(event, (permission) =>
    canWithFallback(
      ctx,
      authzUserId(userId),
      permission,
      organizerScope(event.organizerId),
    ),
  );
}

/**
 * Resolve scan and editor access for a door check-in or revert from one fresh
 * parallel read of the user's `organizer:<id>` and `'global'` permissions.
 *
 * `canScanEvent` and `canEditEvent` would make several serialized component
 * queries here, because mutations bypass the permission snapshot. Reading only
 * two scopes also keeps other communities out of the mutation's OCC read set.
 *
 * Falls back to `canScanEvent` and `canEditEvent` at the row cap.
 */
export async function resolveCheckInAccess(
  ctx: AccessCtx,
  userId: Id<'users'>,
  event: Doc<'events'>,
): Promise<CheckInAccess> {
  const scope = organizerScope(event.organizerId);
  const rows = await getEffectivePermissionsForScopeAndGlobal(
    ctx,
    authzUserId(userId),
    scope,
  );
  const permissions = buildUserPermissionSnapshot(rows);

  if (permissions === null) {
    const [canScan, isEditor] = await Promise.all([
      canScanEvent(ctx, userId, event),
      canEditEvent(ctx, userId, event),
    ]);
    return {canScan, isEditor};
  }

  const hasPermission = (
    permission: 'event:manage' | 'event:scan' | 'event:edit',
  ) => permissions.isPlatformAdmin || permissions.canInScope(permission, scope);

  return {
    canScan: await isScanAllowed(event, hasPermission),
    isEditor: hasPermission('event:edit'),
  };
}

/**
 * Resolve access for event analytics and roster read models.
 *
 * Community admins and platform admins receive full analytics access. Door
 * staff with scan permission receive analytics access with PII restrictions;
 * callers use `isDoorStaff` to suppress email fields and email search.
 */
export async function resolveEventAnalyticsAccess(
  ctx: AccessCtx,
  userId: Id<'users'>,
  event: Doc<'events'> | null,
): Promise<EventAnalyticsAccess> {
  if (!event) return {authorized: false, isDoorStaff: false};

  if (await isPlatformAdmin(ctx, userId)) {
    return {authorized: true, isDoorStaff: false};
  }

  if (await canManageCommunity(ctx, userId, event.organizerId)) {
    return {authorized: true, isDoorStaff: false};
  }

  if (await canScanEvent(ctx, userId, event)) {
    return {authorized: true, isDoorStaff: true};
  }

  return {authorized: false, isDoorStaff: false};
}

// Community access

/**
 * Whether a user (or anonymous visitor) can view a community.
 *
 * - Published communities in the public directory are viewable by everyone.
 * - Otherwise requires scoped community:view permission.
 */
export async function canViewCommunity(
  ctx: AccessCtx,
  userId: Id<'users'> | null,
  organizer: Doc<'organizers'>,
): Promise<boolean> {
  if (isPublishedCommunity(organizer) && organizer.isPublicDirectory) {
    return true;
  }
  if (userId !== null) {
    return canWithFallback(
      ctx,
      authzUserId(userId),
      'community:view',
      organizerScope(organizer._id),
    );
  }
  return false;
}

/**
 * Whether a user can read a community for the public vetting flow.
 *
 * This allows authenticated callers to load published communities that are
 * accepting applications, even when they are not in the public directory.
 */
export async function canViewCommunityForVetting(
  _ctx: AccessCtx,
  userId: Id<'users'> | null,
  organizer: Pick<Doc<'organizers'>, 'status' | 'vettingQuestions'>,
): Promise<boolean> {
  if (userId === null) {
    return false;
  }

  if (!isPublishedCommunity(organizer)) {
    return false;
  }

  return (organizer.vettingQuestions?.length ?? 0) > 0;
}

export async function canViewCommunityMembers(
  ctx: AccessCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
): Promise<boolean> {
  return canWithFallback(
    ctx,
    authzUserId(userId),
    'community:members',
    organizerScope(organizerId),
  );
}

export async function canManageCommunity(
  ctx: AccessCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
): Promise<boolean> {
  return canWithFallback(
    ctx,
    authzUserId(userId),
    'community:admin',
    organizerScope(organizerId),
  );
}

/**
 * Whether a user holds a direct `'member'` role in the given community.
 *
 * Intentionally does NOT fall back to global `root_admin`: callers such as
 * `communities.admins.isMemberOf` distinguish direct community members from
 * platform admins viewing another community.
 */
export async function hasDirectCommunityMembership(
  ctx: AccessCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
): Promise<boolean> {
  return isCommunityMember(ctx, userId, organizerId);
}

/**
 * Whether a user is allowed to opt out of a community's marketing emails.
 *
 * Direct community admins cannot opt out of their own community's marketing
 * emails. Intentionally checks the direct `'community_admin'` role rather than
 * global `root_admin`.
 */
export async function canOptOutOfCommunityMarketing(
  ctx: AccessCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
): Promise<boolean> {
  return !(await isCommunityAdmin(ctx, userId, organizerId));
}

/**
 * Return organizer IDs where the user holds an explicit community-level scan
 * assignment (`community_scanner` or `community_admin`).
 *
 * Intentionally does not expand global `root_admin` to every organizer — this
 * drives scanner-specific assignment and event views.
 */
export async function listScannableCommunityIds(
  ctx: AccessCtx,
  userId: Id<'users'>,
): Promise<Id<'organizers'>[]> {
  return listUserOrganizerIdsByRoles(ctx, userId, [
    'community_scanner',
    'community_admin',
  ]);
}

/**
 * Resolve all communities a user has direct membership in or one-hop shared
 * access to through a direct membership.
 *
 * Direct memberships appear first and take precedence over shared access when
 * both exist. Trust-link fan-out across direct memberships runs in parallel.
 */
export async function listUserApprovedOrganizers(
  ctx: AccessCtx,
  userId: Id<'users'>,
): Promise<UserOrganizerApproval[]> {
  const directOrganizerIds = await listUserOrganizerIdsByRoles(ctx, userId, [
    'member',
  ]);
  if (directOrganizerIds.length === 0) {
    return [];
  }

  const directOrganizers = (
    await Promise.all(
      directOrganizerIds.map((organizerId) =>
        ctx.db.get('organizers', organizerId),
      ),
    )
  ).filter((organizer): organizer is Doc<'organizers'> => organizer !== null);

  if (directOrganizers.length === 0) {
    return [];
  }

  const approvals: UserOrganizerApproval[] = [];
  const seenOrganizerIds = new Set<Id<'organizers'>>();

  for (const organizer of directOrganizers) {
    approvals.push({organizer, source: 'direct'});
    seenOrganizerIds.add(organizer._id);
  }

  const trustingByVia = await Promise.all(
    directOrganizers.map((viaOrganizer) =>
      listOneHopTrustingAccessOrganizers(ctx, viaOrganizer._id),
    ),
  );

  for (let index = 0; index < directOrganizers.length; index += 1) {
    const viaOrganizer = directOrganizers[index]!;
    for (const organizer of trustingByVia[index]!) {
      if (seenOrganizerIds.has(organizer._id)) {
        continue;
      }
      approvals.push({organizer, source: 'shared', viaOrganizer});
      seenOrganizerIds.add(organizer._id);
    }
  }

  return approvals;
}

// Platform admin

export async function isPlatformAdmin(
  ctx: AccessCtx,
  userId: Id<'users'>,
): Promise<boolean> {
  // Route through the per-query snapshot/cache so read-only queries share one
  // component lookup across `isPlatformAdmin` and `canWithFallback` while
  // mutations always read fresh authz state.
  return isPlatformAdminCached(ctx, authzUserId(userId));
}

export async function requirePlatformAdmin(
  ctx: AccessCtx,
  userId: Id<'users'>,
): Promise<void> {
  if (!(await isPlatformAdmin(ctx, userId))) {
    throwUnauthorized();
  }
}

// Composite: event staff access

/**
 * Whether a user has any staff-level access to an event.
 * True if the user can edit, view the roster, or scan the event.
 *
 * Implementation dedupes the `event:manage` and lifecycle-gate probes that
 * `canViewEventRoster` and `canScanEvent` each perform independently. We
 * short-circuit on `event:manage` first (bypasses lifecycle gate for both
 * roster and scan), then `event:edit` (no lifecycle gate), then — only if
 * the event is `published` — run roster and scan in parallel. This keeps
 * behavior identical to the three-function OR chain while cutting the
 * worst-case authz query count on denial paths.
 */
export async function hasEventStaffAccess(
  ctx: AccessCtx,
  userId: Id<'users'>,
  event: Doc<'events'>,
): Promise<boolean> {
  const scope = organizerScope(event.organizerId);
  const uid = authzUserId(userId);

  if (await canWithFallback(ctx, uid, 'event:manage', scope)) {
    return true;
  }
  if (await canWithFallback(ctx, uid, 'event:edit', scope)) {
    return true;
  }
  if (event.status !== 'published') {
    return false;
  }
  const [canRoster, canScan] = await Promise.all([
    canWithFallback(ctx, uid, 'event:roster', scope),
    canWithFallback(ctx, uid, 'event:scan', scope),
  ]);
  return canRoster || canScan;
}

// Require variants (throw on denial)

export async function requireViewEvent(
  ctx: AccessCtx,
  userId: Id<'users'> | null,
  event: Doc<'events'>,
): Promise<void> {
  if (!(await canViewEvent(ctx, userId, event))) {
    throwUnauthorized();
  }
}

export async function requireViewEventRoster(
  ctx: AccessCtx,
  userId: Id<'users'>,
  event: Doc<'events'>,
): Promise<void> {
  if (!(await canViewEventRoster(ctx, userId, event))) {
    throwUnauthorized();
  }
}

export async function requireCreateEvent(
  ctx: AccessCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
): Promise<void> {
  if (!(await canCreateEvent(ctx, userId, organizerId))) {
    throwUnauthorized();
  }
}

export async function requireEditEvent(
  ctx: AccessCtx,
  userId: Id<'users'>,
  event: Doc<'events'>,
): Promise<void> {
  if (!(await canEditEvent(ctx, userId, event))) {
    throwUnauthorized();
  }
}

/**
 * Require the caller to be allowed to reassign an event into a destination community.
 *
 * IMPORTANT: this is only the destination-community gate. Callers must still
 * separately require edit access on the source event (scoped to the source organizer).
 *
 * We intentionally require destination community admin rights (not just event:create)
 * because cross-community reassignment is a tenant-boundary operation.
 */
export async function requireReassignEventOrganizer(
  ctx: AccessCtx,
  userId: Id<'users'>,
  destinationOrganizerId: Id<'organizers'>,
): Promise<void> {
  await requireManageCommunity(ctx, userId, destinationOrganizerId);
}

export async function requireManageEvent(
  ctx: AccessCtx,
  userId: Id<'users'>,
  event: Doc<'events'>,
): Promise<void> {
  if (!(await canManageEvent(ctx, userId, event))) {
    throwUnauthorized();
  }
}

export async function requireScanEvent(
  ctx: AccessCtx,
  userId: Id<'users'>,
  event: Doc<'events'>,
): Promise<void> {
  if (!(await canScanEvent(ctx, userId, event))) {
    throwUnauthorized();
  }
}

export async function requireViewCommunity(
  ctx: AccessCtx,
  userId: Id<'users'> | null,
  organizer: Doc<'organizers'>,
): Promise<void> {
  if (!(await canViewCommunity(ctx, userId, organizer))) {
    throwUnauthorized();
  }
}

export async function requireViewCommunityMembers(
  ctx: AccessCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
): Promise<void> {
  if (!(await canViewCommunityMembers(ctx, userId, organizerId))) {
    throwUnauthorized();
  }
}

export async function requireManageCommunity(
  ctx: AccessCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
): Promise<void> {
  if (!(await canManageCommunity(ctx, userId, organizerId))) {
    throwUnauthorized();
  }
}

export async function requireEventStaffAccess(
  ctx: AccessCtx,
  userId: Id<'users'>,
  event: Doc<'events'>,
): Promise<void> {
  if (!(await hasEventStaffAccess(ctx, userId, event))) {
    throwUnauthorized();
  }
}

// Composed load-and-authorize helpers
//
// Each combines `requireUser` + `loadEventOrThrow` + the appropriate
// `require*` gate so the "authenticate → load → authorize" preamble
// cannot drift across callers. Returns both documents so callers avoid
// redundant DB reads.

/**
 * Load an event by ID or throw NOT_FOUND.
 *
 * Canonical null-check so every caller that needs the event document
 * (and cannot meaningfully continue without it) throws the same error
 * shape. Prefer this over inline `if (!event) throw…` — it guarantees
 * the error carries the structured `{code, message}` payload that
 * clients can branch on.
 */
export async function loadEventOrThrow(
  ctx: AccessCtx,
  eventId: Id<'events'>,
): Promise<Doc<'events'>> {
  const event = await ctx.db.get('events', eventId);
  if (!event) {
    throwNotFound('Event');
  }
  return event;
}

/**
 * Load an event and require edit access.
 *
 * Throws:
 * - UNAUTHENTICATED if no session
 * - NOT_FOUND if the event does not exist
 * - UNAUTHORIZED if the caller lacks edit permission
 */
export async function requireEventForEdit(
  ctx: AccessCtx,
  eventId: Id<'events'>,
): Promise<{user: Doc<'users'>; event: Doc<'events'>}> {
  const user = await requireUser(ctx);
  const event = await loadEventOrThrow(ctx, eventId);
  await requireEditEvent(ctx, user._id, event);
  return {user, event};
}

/**
 * Load an event and require manage access.
 *
 * Same composition and error set as {@link requireEventForEdit}, but
 * gates on the manage permission instead of edit.
 */
export async function requireEventForManage(
  ctx: AccessCtx,
  eventId: Id<'events'>,
): Promise<{user: Doc<'users'>; event: Doc<'events'>}> {
  const user = await requireUser(ctx);
  const event = await loadEventOrThrow(ctx, eventId);
  await requireManageEvent(ctx, user._id, event);
  return {user, event};
}

/**
 * Load an event and require roster view access.
 *
 * Same composition as {@link requireEventForEdit} but gates on the
 * roster view permission.
 */
export async function requireEventForRoster(
  ctx: AccessCtx,
  eventId: Id<'events'>,
): Promise<{user: Doc<'users'>; event: Doc<'events'>}> {
  const user = await requireUser(ctx);
  const event = await loadEventOrThrow(ctx, eventId);
  await requireViewEventRoster(ctx, user._id, event);
  return {user, event};
}

// Internal query exports (for cross-function permission checks)

export const _isEventAdmin = internalQuery({
  args: {userId: v.id('users'), eventId: v.id('events')},
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const event = await ctx.db.get('events', args.eventId);
    if (!event) return false;
    return canManageEvent(ctx, args.userId, event);
  },
});

export const _isRootAdmin = internalQuery({
  args: {userId: v.id('users')},
  returns: v.boolean(),
  handler: async (ctx, args) => {
    return isPlatformAdmin(ctx, args.userId);
  },
});

export const _isCommunityAdminOrRoot = internalQuery({
  args: {userId: v.id('users'), organizerId: v.id('organizers')},
  returns: v.boolean(),
  handler: async (ctx, args) => {
    return canManageCommunity(ctx, args.userId, args.organizerId);
  },
});
