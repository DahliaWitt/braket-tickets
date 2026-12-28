/// <reference types="vite/client" />
import {ConvexError} from 'convex/values';
import type {CommunityPublicationStatus} from '@shared/domain/community-publication-status';
import type {EventStatus} from '@shared/domain/event-status';
import type {EventVisibility} from '@shared/domain/event-visibility';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {api} from '../_generated/api';
import type {Doc, Id} from '../_generated/dataModel';
import {convexTest} from '../setup.testing';
import {
  addMember,
  addTrustLink,
  authz,
  authzUserId,
  organizerScope,
  removeMember,
  removeTrustLink,
} from './authz';
import type {CallerIdentity} from './caller_identity';
import {canViewCommunity, isPlatformAdmin} from './access';
import {USER_PERMISSIONS_SNAPSHOT_CAP} from './access/permissions';
import {
  canPurchaseEvent,
  INVERTED_TRUST_MAX_DIRECT_ORGS,
  INVERTED_TRUST_MAX_INCOMING_LINKS,
  requireEventPurchase,
  resolvePurchaseAccessForUser,
} from './access/purchase';
import {loadBatchEventAvailability} from '../events/_impl/availability';

let userCounter = 0;

async function createUser(
  t: ReturnType<typeof convexTest>,
  name: string,
): Promise<Id<'users'>> {
  userCounter += 1;
  return t.mutation(api.testing.users.createUserDirectly, {
    name,
    email: `${name.toLowerCase().replace(/\s+/g, '.')}.${userCounter}@test.example`,
  });
}

async function createOrganizer(
  t: ReturnType<typeof convexTest>,
  name: string,
  options: {
    withVetting?: boolean;
    status?: CommunityPublicationStatus;
    isPublicDirectory?: boolean;
  } = {},
): Promise<Id<'organizers'>> {
  if (options.withVetting === false) {
    return t.mutation(api.testing.communities.seedOrganizerNoVetting, {name});
  }
  return t.mutation(api.testing.communities.seedOrganizer, {
    name,
    vettingQuestions: options.withVetting
      ? [
          {
            id: 'q1',
            question: 'Why join?',
            type: 'text' as const,
            required: true,
          },
        ]
      : undefined,
    status: options.status,
    isPublicDirectory: options.isPublicDirectory,
  });
}

async function createEvent(
  t: ReturnType<typeof convexTest>,
  organizerId: Id<'organizers'>,
  overrides: {
    visibility?: EventVisibility;
    status?: EventStatus;
  } = {},
): Promise<Id<'events'>> {
  return t.mutation(api.testing.events.seedEvent, {
    title: 'Test Event',
    organizerId,
    status: overrides.status ?? 'published',
    date: '2030-12-15',
    price: 1000,
    totalTickets: 100,
    visibility: overrides.visibility ?? 'private',
  });
}

async function loadEvent(
  t: ReturnType<typeof convexTest>,
  eventId: Id<'events'>,
): Promise<Doc<'events'>> {
  return t.run(async (ctx) => {
    const event = await ctx.db.get('events', eventId);
    if (!event) throw new Error('Expected seeded event');
    return event;
  });
}

async function assignRootAdmin(
  t: ReturnType<typeof convexTest>,
  userId: Id<'users'>,
): Promise<void> {
  await t.run(async (ctx) => {
    await authz.assignRole(ctx, authzUserId(userId), 'root_admin');
  });
}

async function assignMember(
  t: ReturnType<typeof convexTest>,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
): Promise<void> {
  await t.run(async (ctx) => {
    await addMember(ctx, userId, organizerId);
  });
}

function userIdentity(userId: Id<'users'>): CallerIdentity {
  return {type: 'user', userId, email: 'test@example.com'};
}

function guestIdentity(): CallerIdentity {
  return {
    type: 'guest',
    guestSessionId: 'placeholder_guest_session_id' as Id<'guest_sessions'>,
    email: 'guest@example.com',
    guestOwnerKey: 'guest-owner-key',
  };
}

beforeEach(() => {
  process.env['IS_TEST'] = 'true';
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('canPurchaseEvent', () => {
  it('guest CAN purchase open-access event', async () => {
    const t = convexTest();
    const orgId = await createOrganizer(t, 'Org', {withVetting: true});
    const eventId = await createEvent(t, orgId, {visibility: 'public'});
    const event = await loadEvent(t, eventId);

    const result = await t.run((ctx) =>
      canPurchaseEvent(ctx, guestIdentity(), event),
    );
    expect(result).toEqual({allowed: true, source: 'open_access'});
  });

  it('guest CANNOT purchase private event from organizer without vetting questions', async () => {
    const t = convexTest();
    const orgId = await createOrganizer(t, 'Org', {withVetting: false});
    const eventId = await createEvent(t, orgId, {visibility: 'private'});
    const event = await loadEvent(t, eventId);

    const result = await t.run((ctx) =>
      canPurchaseEvent(ctx, guestIdentity(), event),
    );
    expect(result).toEqual({allowed: false});
  });

  it('guest CANNOT purchase private vetted event', async () => {
    const t = convexTest();
    const orgId = await createOrganizer(t, 'Org', {withVetting: true});
    const eventId = await createEvent(t, orgId, {visibility: 'private'});
    const event = await loadEvent(t, eventId);

    const result = await t.run((ctx) =>
      canPurchaseEvent(ctx, guestIdentity(), event),
    );
    expect(result).toEqual({allowed: false});
  });

  it('guest CANNOT purchase public_viewable event', async () => {
    const t = convexTest();
    const orgId = await createOrganizer(t, 'Org', {withVetting: true});
    const eventId = await createEvent(t, orgId, {
      visibility: 'public_viewable',
    });
    const event = await loadEvent(t, eventId);

    const result = await t.run((ctx) =>
      canPurchaseEvent(ctx, guestIdentity(), event),
    );
    expect(result).toEqual({allowed: false});
  });

  it('member CAN purchase private vetted event (direct)', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Member');
    const orgId = await createOrganizer(t, 'Org', {withVetting: true});
    await assignMember(t, userId, orgId);
    const eventId = await createEvent(t, orgId, {visibility: 'private'});
    const event = await loadEvent(t, eventId);

    const result = await t.run((ctx) =>
      canPurchaseEvent(ctx, userIdentity(userId), event),
    );
    expect(result).toEqual({allowed: true, source: 'direct'});
  });

  it('member CAN purchase public_viewable event (direct)', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Member');
    const orgId = await createOrganizer(t, 'Org', {withVetting: true});
    await assignMember(t, userId, orgId);
    const eventId = await createEvent(t, orgId, {
      visibility: 'public_viewable',
    });
    const event = await loadEvent(t, eventId);

    const result = await t.run((ctx) =>
      canPurchaseEvent(ctx, userIdentity(userId), event),
    );
    expect(result).toEqual({allowed: true, source: 'direct'});
  });

  it('trusted member CAN purchase via shared access with viaOrganizerId', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Trusted Member');
    const trustingOrgId = await createOrganizer(t, 'Trusting Org', {
      withVetting: true,
    });
    const trustedOrgId = await createOrganizer(t, 'Trusted Org', {
      withVetting: true,
    });

    await assignMember(t, userId, trustedOrgId);
    await t.run(async (ctx) => {
      await addTrustLink(ctx, trustingOrgId, trustedOrgId);
    });

    const eventId = await createEvent(t, trustingOrgId, {
      visibility: 'private',
    });
    const event = await loadEvent(t, eventId);

    const result = await t.run((ctx) =>
      canPurchaseEvent(ctx, userIdentity(userId), event),
    );
    expect(result).toEqual({
      allowed: true,
      source: 'shared',
      viaOrganizerId: trustedOrgId,
    });
  });

  it('non-member CANNOT purchase private vetted event', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Outsider');
    const orgId = await createOrganizer(t, 'Org', {withVetting: true});
    const eventId = await createEvent(t, orgId, {visibility: 'private'});
    const event = await loadEvent(t, eventId);

    const result = await t.run((ctx) =>
      canPurchaseEvent(ctx, userIdentity(userId), event),
    );
    expect(result).toEqual({allowed: false});
  });

  it('two-hop trust does NOT grant purchase access', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Chain Member');
    const orgA = await createOrganizer(t, 'Org A', {withVetting: true});
    const orgB = await createOrganizer(t, 'Org B', {withVetting: true});
    const orgC = await createOrganizer(t, 'Org C', {withVetting: true});

    await assignMember(t, userId, orgC);
    await t.run(async (ctx) => {
      await addTrustLink(ctx, orgA, orgB);
      await addTrustLink(ctx, orgB, orgC);
    });

    const eventId = await createEvent(t, orgA, {visibility: 'private'});
    const event = await loadEvent(t, eventId);

    const result = await t.run((ctx) =>
      canPurchaseEvent(ctx, userIdentity(userId), event),
    );
    expect(result).toEqual({allowed: false});
  });

  it('root admin CAN purchase private vetted event (direct via global fallback)', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Root');
    const orgId = await createOrganizer(t, 'Org', {withVetting: true});
    await assignRootAdmin(t, userId);
    const eventId = await createEvent(t, orgId, {visibility: 'private'});
    const event = await loadEvent(t, eventId);

    const result = await t.run((ctx) =>
      canPurchaseEvent(ctx, userIdentity(userId), event),
    );
    expect(result).toEqual({allowed: true, source: 'direct'});
  });
});

describe('requireEventPurchase', () => {
  it('throws on denial', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Outsider');
    const orgId = await createOrganizer(t, 'Org', {withVetting: true});
    const eventId = await createEvent(t, orgId, {visibility: 'private'});
    const event = await loadEvent(t, eventId);

    await expect(
      t.run((ctx) => requireEventPurchase(ctx, userIdentity(userId), event)),
    ).rejects.toBeInstanceOf(ConvexError);
  });

  it('returns PurchaseAccessGranted on success', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Member');
    const orgId = await createOrganizer(t, 'Org', {withVetting: true});
    await assignMember(t, userId, orgId);
    const eventId = await createEvent(t, orgId, {visibility: 'private'});
    const event = await loadEvent(t, eventId);

    const result = await t.run((ctx) =>
      requireEventPurchase(ctx, userIdentity(userId), event),
    );
    expect(result.allowed).toBe(true);
    expect(result.source).toBe('direct');
  });
});

async function runBatchAvailabilityWithCounts(
  t: ReturnType<typeof convexTest>,
  userId: Id<'users'>,
  eventIds: Id<'events'>[],
) {
  return t.withIdentity({subject: userId}).query(async (ctx) => {
    const runQuerySpy = vi.spyOn(ctx, 'runQuery');
    const dbGetSpy = vi.spyOn(ctx.db, 'get');
    const batch = await loadBatchEventAvailability(ctx, {
      eventIds,
      now: Date.now(),
    });
    const organizerGets = dbGetSpy.mock.calls.filter(
      (call) => call[0] === 'organizers',
    ).length;
    return {batch, rpcCount: runQuerySpy.mock.calls.length, organizerGets};
  });
}

describe('QueryCtx permission snapshot, inverted trust lookup, and MutationCtx freshness', () => {
  it('resolves multi-community availability and upcoming in O(1) / O(1 + K) RPCs with preloaded organizers', async () => {
    const t = convexTest();
    const orgA = await createOrganizer(t, 'Host Org A', {withVetting: true});
    const orgB = await createOrganizer(t, 'Trusted Org B', {withVetting: true});
    const orgC = await createOrganizer(t, 'Unrelated Org C', {
      withVetting: true,
    });
    await t.run(async (ctx) => {
      await addTrustLink(ctx, orgA, orgB);
      await addTrustLink(ctx, orgA, orgC);
      await addTrustLink(ctx, orgB, orgC);
    });

    const orgAPublic = await createEvent(t, orgA, {visibility: 'public'});
    const orgAViewable = await createEvent(t, orgA, {
      visibility: 'public_viewable',
    });
    const orgAPrivate1 = await createEvent(t, orgA, {visibility: 'private'});
    const orgAPrivate2 = await createEvent(t, orgA, {visibility: 'private'});
    const orgBPrivate = await createEvent(t, orgB, {visibility: 'private'});
    const orgCViewable = await createEvent(t, orgC, {
      visibility: 'public_viewable',
    });
    const orgCPrivate = await createEvent(t, orgC, {visibility: 'private'});
    const allEventIds = [
      orgAPublic,
      orgAViewable,
      orgAPrivate1,
      orgAPrivate2,
      orgBPrivate,
      orgCViewable,
      orgCPrivate,
    ];

    const unvettedId = await createUser(t, 'Unvetted');
    const orgBMemberId = await createUser(t, 'Org B Member');
    const rootAdminId = await createUser(t, 'Root Admin');
    await assignMember(t, orgBMemberId, orgB);
    await assignRootAdmin(t, rootAdminId);

    const canSpy = vi.spyOn(authz, 'can');
    const permsSpy = vi.spyOn(authz, 'getUserPermissions');

    // Unvetted (K = 0): 1 component RPC, 0 trust queries, 3 organizer reads (1 per org).
    const unvetted = await runBatchAvailabilityWithCounts(
      t,
      unvettedId,
      allEventIds,
    );
    expect(unvetted.rpcCount).toBe(1);
    expect(unvetted.organizerGets).toBe(3);
    expect(unvetted.batch[orgAPublic]?.purchaseAccess).toEqual({
      allowed: true,
      source: 'open_access',
    });
    expect(unvetted.batch[orgAViewable]?.purchaseAccess).toEqual({
      allowed: false,
    });
    expect(unvetted.batch[orgCViewable]?.purchaseAccess).toEqual({
      allowed: false,
    });
    expect([
      unvetted.batch[orgAPrivate1],
      unvetted.batch[orgAPrivate2],
      unvetted.batch[orgBPrivate],
      unvetted.batch[orgCPrivate],
    ]).toEqual([null, null, null, null]);

    // Vetted orgB member (K = 1): 2 RPCs (snapshot + inverted orgB).
    const vetted = await runBatchAvailabilityWithCounts(
      t,
      orgBMemberId,
      allEventIds,
    );
    expect(vetted.rpcCount).toBe(2);
    expect(vetted.batch[orgBPrivate]?.purchaseAccess).toEqual({
      allowed: true,
      source: 'direct',
    });
    for (const id of [orgAViewable, orgAPrivate1, orgAPrivate2]) {
      expect(vetted.batch[id]?.purchaseAccess).toEqual({
        allowed: true,
        source: 'shared',
        viaOrganizerId: orgB,
      });
    }
    expect(vetted.batch[orgCViewable]?.purchaseAccess).toEqual({
      allowed: false,
    });
    expect(vetted.batch[orgCPrivate]).toBeNull();

    // Root admin: 1 RPC total, direct access to every non-public event.
    const root = await runBatchAvailabilityWithCounts(
      t,
      rootAdminId,
      allEventIds,
    );
    expect(root.rpcCount).toBe(1);
    for (const id of [orgAPrivate1, orgBPrivate, orgCPrivate]) {
      expect(root.batch[id]?.purchaseAccess).toEqual({
        allowed: true,
        source: 'direct',
      });
    }

    // Public `upcoming` endpoint matches visibility with 1 snapshot per call.
    permsSpy.mockClear();
    const upcomingUnvetted = await t
      .withIdentity({subject: unvettedId})
      .query(api.events.public.upcoming, {});
    const upcomingVetted = await t
      .withIdentity({subject: orgBMemberId})
      .query(api.events.public.upcoming, {});
    expect(upcomingUnvetted.map((e) => e._id).sort()).toEqual(
      [orgAPublic, orgAViewable, orgCViewable].sort(),
    );
    expect(upcomingVetted.map((e) => e._id).sort()).toEqual(
      allEventIds.filter((id) => id !== orgCPrivate).sort(),
    );
    expect(permsSpy).toHaveBeenCalledTimes(2);
    expect(canSpy).toHaveBeenCalledTimes(0);
  });

  it('enforces scoped/global deny overrides and wildcard grants identically to authz.can', async () => {
    const t = convexTest();
    const orgA = await createOrganizer(t, 'Scoped Deny Org', {
      withVetting: true,
      isPublicDirectory: false,
    });
    const orgB = await createOrganizer(t, 'Wildcard Org', {withVetting: true});
    const orgC = await createOrganizer(t, 'Trusting Org', {withVetting: true});
    await t.run(async (ctx) => addTrustLink(ctx, orgC, orgB));

    const scopedDenied = await createUser(t, 'Scoped Denied');
    const globalDenied = await createUser(t, 'Global Denied');
    const wildcardUser = await createUser(t, 'Wildcard User');
    await assignMember(t, scopedDenied, orgA);
    await assignMember(t, globalDenied, orgA);
    await t.run(async (ctx) => {
      await authz.denyPermission(
        ctx,
        authzUserId(scopedDenied),
        'event:*',
        organizerScope(orgA),
      );
      await authz.denyPermission(
        ctx,
        authzUserId(globalDenied),
        'event:purchase',
      );
      await authz.grantPermission(
        ctx,
        authzUserId(wildcardUser),
        'event:*',
        organizerScope(orgB),
      );
    });

    const orgADoc = await t.run(async (ctx) => {
      const org = await ctx.db.get('organizers', orgA);
      if (!org) throw new Error('Expected orgA');
      return org;
    });

    const results = await t.query(async (ctx) => ({
      scopedDenyPurchase: await resolvePurchaseAccessForUser(
        ctx,
        scopedDenied,
        orgA,
      ),
      scopedDenyViewCommunity: await canViewCommunity(
        ctx,
        scopedDenied,
        orgADoc,
      ),
      globalDenyPurchase: await resolvePurchaseAccessForUser(
        ctx,
        globalDenied,
        orgA,
      ),
      wildcardDirect: await resolvePurchaseAccessForUser(
        ctx,
        wildcardUser,
        orgB,
      ),
      wildcardShared: await resolvePurchaseAccessForUser(
        ctx,
        wildcardUser,
        orgC,
      ),
    }));

    expect(results).toEqual({
      scopedDenyPurchase: {allowed: false},
      scopedDenyViewCommunity: true,
      globalDenyPurchase: {allowed: false},
      wildcardDirect: {allowed: true, source: 'direct'},
      wildcardShared: {allowed: true, source: 'shared', viaOrganizerId: orgB},
    });
  });

  it('excludes deleted trusted organizers and picks deterministic viaOrganizerId on both inverted and forward paths', async () => {
    const t = convexTest();
    const invertedUser = await createUser(t, 'Inverted Member');
    const forwardUser = await createUser(t, 'Forward Member');
    const targetDeletedOnly = await createOrganizer(t, 'Deleted Only Host', {
      withVetting: true,
    });
    const targetLive = await createOrganizer(t, 'Live Host', {
      withVetting: true,
    });

    const orgs: Id<'organizers'>[] = [];
    for (let i = 0; i < INVERTED_TRUST_MAX_DIRECT_ORGS + 1; i++) {
      const orgId = await createOrganizer(t, `Trusted Org ${i}`, {
        withVetting: true,
      });
      orgs.push(orgId);
      await assignMember(t, forwardUser, orgId);
    }

    const deletedOrg = orgs[0]!;
    const liveOrg1 = orgs[1]!;
    const liveOrg2 = orgs[2]!;
    await assignMember(t, invertedUser, deletedOrg);
    await assignMember(t, invertedUser, liveOrg1);
    await assignMember(t, invertedUser, liveOrg2);

    await t.run(async (ctx) => {
      await addTrustLink(ctx, targetDeletedOnly, deletedOrg);
      await addTrustLink(ctx, targetLive, deletedOrg);
      await addTrustLink(ctx, targetLive, liveOrg1);
      await addTrustLink(ctx, targetLive, liveOrg2);
    });
    await t.mutation(api.testing.communities.deleteOrganizerLeavingTrustLinks, {
      organizerId: deletedOrg,
    });

    const expectedVia = [liveOrg1, liveOrg2].sort()[0]!;
    const canSpy = vi.spyOn(authz, 'can');

    const invertedResults = await t.query(async (ctx) => ({
      deletedOnly: await resolvePurchaseAccessForUser(
        ctx,
        invertedUser,
        targetDeletedOnly,
      ),
      live: await resolvePurchaseAccessForUser(ctx, invertedUser, targetLive),
    }));
    expect(invertedResults).toEqual({
      deletedOnly: {allowed: false},
      live: {allowed: true, source: 'shared', viaOrganizerId: expectedVia},
    });

    // Forward path (K > INVERTED_TRUST_MAX_DIRECT_ORGS): 1 snapshot + 1 getSubjectRelations = 2 RPCs.
    const forwardOutcome = await t.query(async (ctx) => {
      const runQuerySpy = vi.spyOn(ctx, 'runQuery');
      const live = await resolvePurchaseAccessForUser(
        ctx,
        forwardUser,
        targetLive,
      );
      const rpcCountForLive = runQuerySpy.mock.calls.length;
      const deletedOnly = await resolvePurchaseAccessForUser(
        ctx,
        forwardUser,
        targetDeletedOnly,
      );
      return {live, deletedOnly, rpcCountForLive};
    });
    expect(forwardOutcome).toEqual({
      live: {allowed: true, source: 'shared', viaOrganizerId: expectedVia},
      deletedOnly: {allowed: false},
      rpcCountForLive: 2,
    });
    expect(canSpy).toHaveBeenCalledTimes(0);
  });

  it('falls back cleanly when getUserPermissions hits its cap or inverted trust spans multiple pages', async () => {
    const t = convexTest();
    const hostOrg = await createOrganizer(t, 'Host Org', {withVetting: true});
    const trustedOrg = await createOrganizer(t, 'Trusted Org', {
      withVetting: true,
    });
    await t.run(async (ctx) => addTrustLink(ctx, hostOrg, trustedOrg));

    const memberId = await createUser(t, 'Cap Member');
    const rootId = await createUser(t, 'Cap Root');
    await assignMember(t, memberId, trustedOrg);
    await assignRootAdmin(t, rootId);

    // 1. Multi-page inverted listObjectRelations falls back to forward listSubjectRelations (0 authz.can).
    const canSpy = vi.spyOn(authz, 'can');
    const relationCapResult = await t.query(async (ctx) => {
      const originalRunQuery = ctx.runQuery.bind(ctx);
      let intercepted = 0;
      const runQuerySpy = vi.spyOn(ctx, 'runQuery').mockImplementation(((
        funcRef,
        args,
      ) => {
        if (
          args !== null &&
          typeof args === 'object' &&
          'objectId' in args &&
          'objectType' in args
        ) {
          intercepted += 1;
          return Promise.resolve({
            page: Array.from(
              {length: INVERTED_TRUST_MAX_INCOMING_LINKS},
              (_, i) => ({
                _id: `rel_${i}`,
                subjectType: 'organizer',
                subjectId: `dummy_org_${i}`,
                relation: 'trusts',
                createdAt: 0,
              }),
            ),
            isDone: false,
            continueCursor: 'next_page',
          });
        }
        return originalRunQuery(funcRef, args);
      }) as typeof ctx.runQuery);
      const access = await resolvePurchaseAccessForUser(ctx, memberId, hostOrg);
      return {access, intercepted, rpcCount: runQuerySpy.mock.calls.length};
    });
    expect(relationCapResult).toEqual({
      access: {allowed: true, source: 'shared', viaOrganizerId: trustedOrg},
      intercepted: 1,
      rpcCount: 3,
    });
    expect(canSpy).toHaveBeenCalledTimes(0);

    // 2. getUserPermissions truncation falls back to per-scope authz.can.
    vi.spyOn(authz, 'getUserPermissions').mockResolvedValue(
      Array.from({length: USER_PERMISSIONS_SNAPSHOT_CAP}, (_, i) => ({
        permission: 'community:view',
        effect: 'allow',
        scopeKey: `organizer:dummy_${i}`,
        sources: ['member'],
      })),
    );
    const permCapResults = await t.query(async (ctx) => ({
      direct: await resolvePurchaseAccessForUser(ctx, memberId, trustedOrg),
      shared: await resolvePurchaseAccessForUser(ctx, memberId, hostOrg),
      rootAdmin: await isPlatformAdmin(ctx, rootId),
    }));
    expect(permCapResults).toEqual({
      direct: {allowed: true, source: 'direct'},
      shared: {allowed: true, source: 'shared', viaOrganizerId: trustedOrg},
      rootAdmin: true,
    });
    expect(canSpy).toHaveBeenCalled();
  });

  it('bypasses cache inside a single mutation for membership and trust-link changes without re-probing platform:admin per trust link', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Live Membership User');
    const orgA = await createOrganizer(t, 'Live Org A', {withVetting: true});
    const orgB = await createOrganizer(t, 'Live Org B', {withVetting: true});
    const orgC = await createOrganizer(t, 'Live Org C', {withVetting: true});
    await t.run(async (ctx) => addTrustLink(ctx, orgA, orgC));

    const canSpy = vi.spyOn(authz, 'can');
    const states = await t.mutation(async (ctx) => {
      canSpy.mockClear();
      const beforeGrant = await resolvePurchaseAccessForUser(ctx, userId, orgA);
      const adminProbesOnDeniedWithTrustLink = canSpy.mock.calls.filter(
        (call) => call[2] === 'platform:admin',
      ).length;

      await addMember(ctx, userId, orgA);
      const afterGrant = await resolvePurchaseAccessForUser(ctx, userId, orgA);
      await removeMember(ctx, userId, orgA);
      const afterRevoke = await resolvePurchaseAccessForUser(ctx, userId, orgA);

      await addMember(ctx, userId, orgB);
      const beforeTrust = await resolvePurchaseAccessForUser(ctx, userId, orgA);
      await addTrustLink(ctx, orgA, orgB);
      const afterTrustAdd = await resolvePurchaseAccessForUser(
        ctx,
        userId,
        orgA,
      );
      await removeTrustLink(ctx, orgA, orgB);
      const afterTrustRemove = await resolvePurchaseAccessForUser(
        ctx,
        userId,
        orgA,
      );

      return {
        adminProbesOnDeniedWithTrustLink,
        beforeGrant,
        afterGrant,
        afterRevoke,
        beforeTrust,
        afterTrustAdd,
        afterTrustRemove,
      };
    });

    expect(states).toEqual({
      adminProbesOnDeniedWithTrustLink: 1,
      beforeGrant: {allowed: false},
      afterGrant: {allowed: true, source: 'direct'},
      afterRevoke: {allowed: false},
      beforeTrust: {allowed: false},
      afterTrustAdd: {allowed: true, source: 'shared', viaOrganizerId: orgB},
      afterTrustRemove: {allowed: false},
    });
  });
});
