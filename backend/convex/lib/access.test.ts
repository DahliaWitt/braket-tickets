/// <reference types="vite/client" />
import {ConvexError} from 'convex/values';
import type {CommunityPublicationStatus} from '@shared/domain/community-publication-status';
import type {EventStatus} from '@shared/domain/event-status';
import type {EventVisibility} from '@shared/domain/event-visibility';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {api, internal} from '../_generated/api';
import type {Doc, Id} from '../_generated/dataModel';
import {convexTest} from '../setup.testing';
import {
  addMember,
  addTrustLink,
  authz,
  authzUserId,
  grantCommunityAdminMembership,
  revokeCommunityAdminRole,
} from './authz';
import {
  canCreateEvent,
  canEditEvent,
  canManageCommunity,
  canManageEvent,
  canViewCommunityMembers,
  canScanEvent,
  canViewCommunity,
  canViewEvent,
  canViewEventRoster,
  filterViewableEvents,
  hasEventStaffAccess,
  isPlatformAdmin,
  requireEditEvent,
  requireManageCommunity,
  requirePlatformAdmin,
  resolveCheckInAccess,
} from './access';

// ---------------------------------------------------------------------------
// Seed helpers
// ---------------------------------------------------------------------------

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
  // withVetting: false => organizer with no vetting questions (production doesn't allow
  // this on published orgs, but access.ts tests visibility still controls access).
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

async function loadOrganizer(
  t: ReturnType<typeof convexTest>,
  organizerId: Id<'organizers'>,
): Promise<Doc<'organizers'>> {
  return t.run(async (ctx) => {
    const organizer = await ctx.db.get('organizers', organizerId);
    if (!organizer) throw new Error('Expected seeded organizer');
    return organizer;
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

async function assignCommunityAdmin(
  t: ReturnType<typeof convexTest>,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
): Promise<void> {
  await t.run(async (ctx) => {
    await authz.assignRole(ctx, authzUserId(userId), 'community_admin', {
      type: 'organizer',
      id: organizerId as string,
    });
  });
}

async function assignCommunityScanner(
  t: ReturnType<typeof convexTest>,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
): Promise<void> {
  await t.run(async (ctx) => {
    await authz.assignRole(ctx, authzUserId(userId), 'community_scanner', {
      type: 'organizer',
      id: organizerId as string,
    });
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

beforeEach(() => {
  process.env['IS_TEST'] = 'true';
});

// ---------------------------------------------------------------------------
// canViewEvent
// ---------------------------------------------------------------------------

describe('canViewEvent', () => {
  it('anonymous CAN view public published event', async () => {
    const t = convexTest();
    const orgId = await createOrganizer(t, 'Org');
    const eventId = await createEvent(t, orgId, {visibility: 'public'});
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canViewEvent(ctx, null, event))).toBe(true);
  });

  it('anonymous CAN view public_viewable published event', async () => {
    const t = convexTest();
    const orgId = await createOrganizer(t, 'Org');
    const eventId = await createEvent(t, orgId, {
      visibility: 'public_viewable',
    });
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canViewEvent(ctx, null, event))).toBe(true);
  });

  it('anonymous CANNOT view private published event', async () => {
    const t = convexTest();
    const orgId = await createOrganizer(t, 'Org');
    const eventId = await createEvent(t, orgId, {visibility: 'private'});
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canViewEvent(ctx, null, event))).toBe(false);
  });

  it('authenticated non-member CANNOT view private published event', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Visitor');
    const orgId = await createOrganizer(t, 'Org');
    const eventId = await createEvent(t, orgId, {
      visibility: 'private',
      status: 'published',
    });
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canViewEvent(ctx, userId, event))).toBe(false);
  });

  it('scanner without membership CANNOT view private published event', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Scanner');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityScanner(t, userId, orgId);
    const eventId = await createEvent(t, orgId, {
      visibility: 'private',
      status: 'published',
    });
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canViewEvent(ctx, userId, event))).toBe(false);
  });

  it('member CAN view private published event', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Member');
    const orgId = await createOrganizer(t, 'Org');
    await assignMember(t, userId, orgId);
    const eventId = await createEvent(t, orgId, {
      visibility: 'private',
      status: 'published',
    });
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canViewEvent(ctx, userId, event))).toBe(true);
  });

  it('trusted member CAN view private published event through one-hop shared access', async () => {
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
      status: 'published',
    });
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canViewEvent(ctx, userId, event))).toBe(true);
  });

  it('anonymous CANNOT view public cancelled event', async () => {
    const t = convexTest();
    const orgId = await createOrganizer(t, 'Org');
    const eventId = await createEvent(t, orgId, {
      visibility: 'public',
      status: 'cancelled',
    });
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canViewEvent(ctx, null, event))).toBe(false);
  });

  it('anonymous CANNOT view private draft event', async () => {
    const t = convexTest();
    const orgId = await createOrganizer(t, 'Org');
    const eventId = await createEvent(t, orgId, {
      visibility: 'private',
      status: 'draft',
    });
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canViewEvent(ctx, null, event))).toBe(false);
  });

  it('authenticated non-member CANNOT view private draft event', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Visitor');
    const orgId = await createOrganizer(t, 'Org');
    const eventId = await createEvent(t, orgId, {
      visibility: 'private',
      status: 'draft',
    });
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canViewEvent(ctx, userId, event))).toBe(false);
  });

  it('member CANNOT view private draft event', async () => {
    // Regression: restricted-visibility events are gated on event:manage/edit,
    // which a vetted `member` does not hold, so a member can never see its
    // community's unpublished (draft) events. Before the fix the branch checked
    // `event:view`, which `member` carried, leaking draft/cancelled detail.
    const t = convexTest();
    const userId = await createUser(t, 'Member');
    const orgId = await createOrganizer(t, 'Org');
    await assignMember(t, userId, orgId);
    const eventId = await createEvent(t, orgId, {
      visibility: 'private',
      status: 'draft',
    });
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canViewEvent(ctx, userId, event))).toBe(false);
  });

  it('scanner CANNOT view private draft event', async () => {
    // Regression: a door-staff `community_scanner` holds neither
    // event:manage nor event:edit. It is already denied a published *private*
    // event and must not gain access to the strictly-less-public draft.
    // Mirrors the lifecycle gate in canScanEvent/canViewEventRoster.
    const t = convexTest();
    const userId = await createUser(t, 'Scanner');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityScanner(t, userId, orgId);
    const eventId = await createEvent(t, orgId, {
      visibility: 'private',
      status: 'draft',
    });
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canViewEvent(ctx, userId, event))).toBe(false);
  });

  it('member CANNOT view orphaned event (organizer missing)', async () => {
    // The restricted-visibility branch also fires when the organizer doc is
    // gone (organizer === null). A member of the (former) community must not
    // read a published event whose organizer no longer resolves.
    const t = convexTest();
    const userId = await createUser(t, 'Member');
    const orgId = await createOrganizer(t, 'Org');
    await assignMember(t, userId, orgId);
    const eventId = await createEvent(t, orgId, {
      visibility: 'public',
      status: 'published',
    });
    const event = await loadEvent(t, eventId);

    expect(
      await t.run((ctx) => canViewEvent(ctx, userId, event, {organizer: null})),
    ).toBe(false);
  });

  it('scanner CANNOT view orphaned event (organizer missing)', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Scanner');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityScanner(t, userId, orgId);
    const eventId = await createEvent(t, orgId, {
      visibility: 'public',
      status: 'published',
    });
    const event = await loadEvent(t, eventId);

    expect(
      await t.run((ctx) => canViewEvent(ctx, userId, event, {organizer: null})),
    ).toBe(false);
  });

  it('admin CAN view orphaned event (organizer missing)', async () => {
    // Community admins retain restricted-view access via event:manage even when
    // the organizer doc no longer resolves.
    const t = convexTest();
    const userId = await createUser(t, 'Admin');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityAdmin(t, userId, orgId);
    const eventId = await createEvent(t, orgId, {
      visibility: 'public',
      status: 'published',
    });
    const event = await loadEvent(t, eventId);

    expect(
      await t.run((ctx) => canViewEvent(ctx, userId, event, {organizer: null})),
    ).toBe(true);
  });

  it('member CANNOT view cancelled event', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Member');
    const orgId = await createOrganizer(t, 'Org');
    await assignMember(t, userId, orgId);
    const eventId = await createEvent(t, orgId, {
      visibility: 'private',
      status: 'cancelled',
    });
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canViewEvent(ctx, userId, event))).toBe(false);
  });

  it('scanner CANNOT view cancelled event', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Scanner');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityScanner(t, userId, orgId);
    const eventId = await createEvent(t, orgId, {
      visibility: 'private',
      status: 'cancelled',
    });
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canViewEvent(ctx, userId, event))).toBe(false);
  });

  it('admin CAN view draft event', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Admin');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityAdmin(t, userId, orgId);
    const eventId = await createEvent(t, orgId, {
      visibility: 'private',
      status: 'draft',
    });
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canViewEvent(ctx, userId, event))).toBe(true);
  });

  it('root admin CAN view draft event via global fallback', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Root');
    const orgId = await createOrganizer(t, 'Org');
    await assignRootAdmin(t, userId);
    const eventId = await createEvent(t, orgId, {
      visibility: 'private',
      status: 'draft',
    });
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canViewEvent(ctx, userId, event))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// canViewEventRoster
// ---------------------------------------------------------------------------

describe('canViewEventRoster', () => {
  it('scanner DENIED on draft event', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Scanner');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityScanner(t, userId, orgId);
    const eventId = await createEvent(t, orgId, {status: 'draft'});
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canViewEventRoster(ctx, userId, event))).toBe(
      false,
    );
  });

  it('scanner ALLOWED on published event', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Scanner');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityScanner(t, userId, orgId);
    const eventId = await createEvent(t, orgId, {status: 'published'});
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canViewEventRoster(ctx, userId, event))).toBe(
      true,
    );
  });

  it('admin ALLOWED on any status', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Admin');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityAdmin(t, userId, orgId);

    for (const status of ['draft', 'published', 'cancelled'] as const) {
      const eventId = await createEvent(t, orgId, {status});
      const event = await loadEvent(t, eventId);
      expect(await t.run((ctx) => canViewEventRoster(ctx, userId, event))).toBe(
        true,
      );
    }
  });

  it('member DENIED roster access', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Member');
    const orgId = await createOrganizer(t, 'Org');
    await assignMember(t, userId, orgId);
    const eventId = await createEvent(t, orgId, {status: 'published'});
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canViewEventRoster(ctx, userId, event))).toBe(
      false,
    );
  });

  it('scanner DENIED on cancelled event', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Scanner');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityScanner(t, userId, orgId);
    const eventId = await createEvent(t, orgId, {status: 'cancelled'});
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canViewEventRoster(ctx, userId, event))).toBe(
      false,
    );
  });
});

// ---------------------------------------------------------------------------
// canViewCommunity
// ---------------------------------------------------------------------------

describe('canViewCommunity', () => {
  it('anonymous CAN view non-draft public-directory community', async () => {
    const t = convexTest();
    const orgId = await createOrganizer(t, 'Public Org', {
      status: 'published',
      isPublicDirectory: true,
    });
    const organizer = await loadOrganizer(t, orgId);

    expect(await t.run((ctx) => canViewCommunity(ctx, null, organizer))).toBe(
      true,
    );
  });

  it('anonymous CANNOT view draft community', async () => {
    const t = convexTest();
    const orgId = await createOrganizer(t, 'Draft Org', {status: 'draft'});
    const organizer = await loadOrganizer(t, orgId);

    expect(await t.run((ctx) => canViewCommunity(ctx, null, organizer))).toBe(
      false,
    );
  });

  it('anonymous CANNOT view isPublicDirectory:false community', async () => {
    const t = convexTest();
    const orgId = await createOrganizer(t, 'Hidden Org', {
      status: 'published',
      isPublicDirectory: false,
    });
    const organizer = await loadOrganizer(t, orgId);

    expect(await t.run((ctx) => canViewCommunity(ctx, null, organizer))).toBe(
      false,
    );
  });

  it('community admin CAN view draft community', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Admin');
    const orgId = await createOrganizer(t, 'Draft Org', {status: 'draft'});
    await assignCommunityAdmin(t, userId, orgId);
    const organizer = await loadOrganizer(t, orgId);

    expect(await t.run((ctx) => canViewCommunity(ctx, userId, organizer))).toBe(
      true,
    );
  });
});

// ---------------------------------------------------------------------------
// isPlatformAdmin
// ---------------------------------------------------------------------------

describe('isPlatformAdmin', () => {
  it('root_admin returns true', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Root');
    await assignRootAdmin(t, userId);

    expect(await t.run((ctx) => isPlatformAdmin(ctx, userId))).toBe(true);
  });

  it('community_admin returns false', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Admin');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityAdmin(t, userId, orgId);

    expect(await t.run((ctx) => isPlatformAdmin(ctx, userId))).toBe(false);
  });

  it('regular user returns false', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Regular');

    expect(await t.run((ctx) => isPlatformAdmin(ctx, userId))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// requirePlatformAdmin
// ---------------------------------------------------------------------------

describe('requirePlatformAdmin', () => {
  it('does not throw for root admin', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Root');
    await assignRootAdmin(t, userId);

    // t.run returns null for void handlers; assert it does not reject.
    await expect(
      t.run((ctx) => requirePlatformAdmin(ctx, userId)),
    ).resolves.toBeNull();
  });

  it('throws for non-admin', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Regular');

    await expect(
      t.run((ctx) => requirePlatformAdmin(ctx, userId)),
    ).rejects.toBeInstanceOf(ConvexError);
  });
});

// ---------------------------------------------------------------------------
// require variants that throw
// ---------------------------------------------------------------------------

describe('require variants', () => {
  it('requireEditEvent throws for unauthorized user', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Outsider');
    const orgId = await createOrganizer(t, 'Org');
    const eventId = await createEvent(t, orgId);
    const event = await loadEvent(t, eventId);

    await expect(
      t.run((ctx) => requireEditEvent(ctx, userId, event)),
    ).rejects.toBeInstanceOf(ConvexError);
  });

  it('requireEditEvent passes for community admin', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Admin');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityAdmin(t, userId, orgId);
    const eventId = await createEvent(t, orgId);
    const event = await loadEvent(t, eventId);

    // t.run returns null for void handlers; assert it does not reject.
    await expect(
      t.run((ctx) => requireEditEvent(ctx, userId, event)),
    ).resolves.toBeNull();
  });

  it('requireManageCommunity throws for regular user', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Regular');
    const orgId = await createOrganizer(t, 'Org');

    await expect(
      t.run((ctx) => requireManageCommunity(ctx, userId, orgId)),
    ).rejects.toBeInstanceOf(ConvexError);
  });
});

// ---------------------------------------------------------------------------
// hasEventStaffAccess composite
// ---------------------------------------------------------------------------

describe('hasEventStaffAccess', () => {
  it('community admin has staff access', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Admin');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityAdmin(t, userId, orgId);
    const eventId = await createEvent(t, orgId);
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => hasEventStaffAccess(ctx, userId, event))).toBe(
      true,
    );
  });

  it('scanner has staff access', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Scanner');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityScanner(t, userId, orgId);
    const eventId = await createEvent(t, orgId);
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => hasEventStaffAccess(ctx, userId, event))).toBe(
      true,
    );
  });

  it('regular member does NOT have staff access', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Member');
    const orgId = await createOrganizer(t, 'Org');
    await assignMember(t, userId, orgId);
    const eventId = await createEvent(t, orgId);
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => hasEventStaffAccess(ctx, userId, event))).toBe(
      false,
    );
  });
});

// ---------------------------------------------------------------------------
// canEditEvent / canCreateEvent / canManageEvent / canScanEvent
// ---------------------------------------------------------------------------

describe('granular event permissions', () => {
  it('community admin can create, edit, manage, scan', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Admin');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityAdmin(t, userId, orgId);
    const eventId = await createEvent(t, orgId);
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canCreateEvent(ctx, userId, orgId))).toBe(true);
    expect(await t.run((ctx) => canEditEvent(ctx, userId, event))).toBe(true);
    expect(await t.run((ctx) => canManageEvent(ctx, userId, event))).toBe(true);
    expect(await t.run((ctx) => canScanEvent(ctx, userId, event))).toBe(true);
  });

  it('scanner can scan but not create/edit/manage', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Scanner');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityScanner(t, userId, orgId);
    const eventId = await createEvent(t, orgId);
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canCreateEvent(ctx, userId, orgId))).toBe(
      false,
    );
    expect(await t.run((ctx) => canEditEvent(ctx, userId, event))).toBe(false);
    expect(await t.run((ctx) => canManageEvent(ctx, userId, event))).toBe(
      false,
    );
    expect(await t.run((ctx) => canScanEvent(ctx, userId, event))).toBe(true);
  });

  it('member cannot create/edit/manage/scan', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Member');
    const orgId = await createOrganizer(t, 'Org');
    await assignMember(t, userId, orgId);
    const eventId = await createEvent(t, orgId);
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canCreateEvent(ctx, userId, orgId))).toBe(
      false,
    );
    expect(await t.run((ctx) => canEditEvent(ctx, userId, event))).toBe(false);
    expect(await t.run((ctx) => canManageEvent(ctx, userId, event))).toBe(
      false,
    );
    expect(await t.run((ctx) => canScanEvent(ctx, userId, event))).toBe(false);
  });

  it('root admin can create/edit/manage/scan via global fallback', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Root');
    const orgId = await createOrganizer(t, 'Org');
    await assignRootAdmin(t, userId);
    const eventId = await createEvent(t, orgId);
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canCreateEvent(ctx, userId, orgId))).toBe(true);
    expect(await t.run((ctx) => canEditEvent(ctx, userId, event))).toBe(true);
    expect(await t.run((ctx) => canManageEvent(ctx, userId, event))).toBe(true);
    expect(await t.run((ctx) => canScanEvent(ctx, userId, event))).toBe(true);
  });

  it('scanner cannot scan draft events (lifecycle gate)', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Scanner');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityScanner(t, userId, orgId);
    const eventId = await createEvent(t, orgId, {status: 'draft'});
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canScanEvent(ctx, userId, event))).toBe(false);
  });

  it('scanner cannot scan cancelled events (lifecycle gate)', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Scanner');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityScanner(t, userId, orgId);
    const eventId = await createEvent(t, orgId, {status: 'cancelled'});
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canScanEvent(ctx, userId, event))).toBe(false);
  });

  it('community admin bypasses lifecycle gate on scan (draft)', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Admin');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityAdmin(t, userId, orgId);
    const eventId = await createEvent(t, orgId, {status: 'draft'});
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canScanEvent(ctx, userId, event))).toBe(true);
  });

  it('community admin bypasses lifecycle gate on scan (cancelled)', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Admin');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityAdmin(t, userId, orgId);
    const eventId = await createEvent(t, orgId, {status: 'cancelled'});
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canScanEvent(ctx, userId, event))).toBe(true);
  });

  it('root admin bypasses lifecycle gate on scan (draft) via global fallback', async () => {
    // Root admin uses a distinct code path (global-scope fallback in
    // canWithFallback) from community admin (scoped grant). Verify the
    // global-fallback branch also honors the event:manage bypass so the
    // lifecycle gate does not silently strand root admins on non-published
    // events.
    const t = convexTest();
    const userId = await createUser(t, 'Root');
    const orgId = await createOrganizer(t, 'Org');
    await assignRootAdmin(t, userId);
    const eventId = await createEvent(t, orgId, {status: 'draft'});
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canScanEvent(ctx, userId, event))).toBe(true);
  });

  it('root admin bypasses lifecycle gate on scan (cancelled) via global fallback', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Root');
    const orgId = await createOrganizer(t, 'Org');
    await assignRootAdmin(t, userId);
    const eventId = await createEvent(t, orgId, {status: 'cancelled'});
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canScanEvent(ctx, userId, event))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// resolveCheckInAccess (single-hop check-in authorization)
// ---------------------------------------------------------------------------

describe('resolveCheckInAccess', () => {
  it('grants canScan and isEditor to root_admin across published, draft, and cancelled events', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Root');
    const orgId = await createOrganizer(t, 'Org');
    await assignRootAdmin(t, userId);

    for (const status of ['published', 'draft', 'cancelled'] as const) {
      const eventId = await createEvent(t, orgId, {status});
      const event = await loadEvent(t, eventId);
      expect(
        await t.run((ctx) => resolveCheckInAccess(ctx, userId, event)),
      ).toEqual({canScan: true, isEditor: true});
    }
  });

  it('grants canScan and isEditor to community_admin across event statuses, scoped to their community', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Admin');
    const orgId = await createOrganizer(t, 'Org');
    const otherOrgId = await createOrganizer(t, 'Other Org');
    await assignCommunityAdmin(t, userId, orgId);

    for (const status of ['published', 'draft', 'cancelled'] as const) {
      const eventId = await createEvent(t, orgId, {status});
      const event = await loadEvent(t, eventId);
      expect(
        await t.run((ctx) => resolveCheckInAccess(ctx, userId, event)),
      ).toEqual({canScan: true, isEditor: true});
    }

    const otherEventId = await createEvent(t, otherOrgId, {
      status: 'published',
    });
    const otherEvent = await loadEvent(t, otherEventId);
    expect(
      await t.run((ctx) => resolveCheckInAccess(ctx, userId, otherEvent)),
    ).toEqual({canScan: false, isEditor: false});
  });

  it('enforces published-only lifecycle gate for community_scanner and denies members', async () => {
    const t = convexTest();
    const scannerId = await createUser(t, 'Scanner');
    const memberId = await createUser(t, 'Member');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityScanner(t, scannerId, orgId);
    await assignMember(t, memberId, orgId);

    const publishedEvent = await loadEvent(
      t,
      await createEvent(t, orgId, {status: 'published'}),
    );
    const draftEvent = await loadEvent(
      t,
      await createEvent(t, orgId, {status: 'draft'}),
    );
    const cancelledEvent = await loadEvent(
      t,
      await createEvent(t, orgId, {status: 'cancelled'}),
    );

    expect(
      await t.run((ctx) =>
        resolveCheckInAccess(ctx, scannerId, publishedEvent),
      ),
    ).toEqual({canScan: true, isEditor: false});
    expect(
      await t.run((ctx) => resolveCheckInAccess(ctx, scannerId, draftEvent)),
    ).toEqual({canScan: false, isEditor: false});
    expect(
      await t.run((ctx) =>
        resolveCheckInAccess(ctx, scannerId, cancelledEvent),
      ),
    ).toEqual({canScan: false, isEditor: false});
    expect(
      await t.run((ctx) => resolveCheckInAccess(ctx, memberId, publishedEvent)),
    ).toEqual({canScan: false, isEditor: false});
  });

  it('blocks a scanner with a scoped event:scan deny', async () => {
    const t = convexTest();
    const orgId = await createOrganizer(t, 'Org');
    const event = await loadEvent(
      t,
      await createEvent(t, orgId, {status: 'published'}),
    );
    const scannerId = await createUser(t, 'Denied Scanner');
    await assignCommunityScanner(t, scannerId, orgId);
    await t.run(async (ctx) => {
      await authz.denyPermission(ctx, authzUserId(scannerId), 'event:scan', {
        type: 'organizer',
        id: orgId as string,
      });
    });

    expect(
      await t.run((ctx) => resolveCheckInAccess(ctx, scannerId, event)),
    ).toEqual({canScan: false, isEditor: false});
  });

  it('keeps scan access but not editor access for an admin with a scoped event:edit deny', async () => {
    const t = convexTest();
    const orgId = await createOrganizer(t, 'Org');
    const event = await loadEvent(
      t,
      await createEvent(t, orgId, {status: 'published'}),
    );
    const adminId = await createUser(t, 'No Edit Admin');
    await assignCommunityAdmin(t, adminId, orgId);
    await t.run(async (ctx) => {
      await authz.denyPermission(ctx, authzUserId(adminId), 'event:edit', {
        type: 'organizer',
        id: orgId as string,
      });
    });

    expect(
      await t.run((ctx) => resolveCheckInAccess(ctx, adminId, event)),
    ).toEqual({canScan: true, isEditor: false});
  });

  it('lets a global event:* deny override scoped community_admin grants', async () => {
    const t = convexTest();
    const orgId = await createOrganizer(t, 'Org');
    const event = await loadEvent(
      t,
      await createEvent(t, orgId, {status: 'published'}),
    );
    const adminId = await createUser(t, 'Globally Denied Admin');
    await assignCommunityAdmin(t, adminId, orgId);
    await t.run(async (ctx) => {
      await authz.denyPermission(ctx, authzUserId(adminId), 'event:*');
    });

    expect(
      await t.run((ctx) => resolveCheckInAccess(ctx, adminId, event)),
    ).toEqual({canScan: false, isEditor: false});
  });

  it('honors a scoped event:* grant on a draft event', async () => {
    const t = convexTest();
    const orgId = await createOrganizer(t, 'Org');
    const event = await loadEvent(
      t,
      await createEvent(t, orgId, {status: 'draft'}),
    );
    const userId = await createUser(t, 'Wildcard User');
    await t.run(async (ctx) => {
      await authz.grantPermission(ctx, authzUserId(userId), 'event:*', {
        type: 'organizer',
        id: orgId as string,
      });
    });

    expect(
      await t.run((ctx) => resolveCheckInAccess(ctx, userId, event)),
    ).toEqual({canScan: true, isEditor: true});
  });

  it('falls back to canScanEvent/canEditEvent when a permission slice hits the 1000-row cap', async () => {
    const t = convexTest();
    const scannerId = await createUser(t, 'Capped Scanner');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityScanner(t, scannerId, orgId);

    const publishedEvent = await loadEvent(
      t,
      await createEvent(t, orgId, {status: 'published'}),
    );
    const draftEvent = await loadEvent(
      t,
      await createEvent(t, orgId, {status: 'draft'}),
    );

    const truncatedRows = Array.from({length: 1000}, (_, index) => ({
      permission: 'community:view',
      effect: 'allow',
      scopeKey: `organizer:other-${index}`,
      sources: ['role:member'],
    }));

    const withCappedPermissionSlice = (
      ctx: Parameters<typeof resolveCheckInAccess>[0],
    ): Parameters<typeof resolveCheckInAccess>[0] => ({
      ...ctx,
      runQuery: ((
        query: Parameters<typeof ctx.runQuery>[0],
        ...rest: unknown[]
      ) => {
        const firstArg = rest[0];
        if (
          typeof firstArg === 'object' &&
          firstArg !== null &&
          'scopeKey' in firstArg
        ) {
          return Promise.resolve(truncatedRows);
        }
        return (
          ctx.runQuery as (q: unknown, ...args: unknown[]) => Promise<unknown>
        )(query, ...rest);
      }) as typeof ctx.runQuery,
    });

    expect(
      await t.run((ctx) =>
        resolveCheckInAccess(
          withCappedPermissionSlice(ctx),
          scannerId,
          publishedEvent,
        ),
      ),
    ).toEqual({canScan: true, isEditor: false});
    expect(
      await t.run((ctx) =>
        resolveCheckInAccess(
          withCappedPermissionSlice(ctx),
          scannerId,
          draftEvent,
        ),
      ),
    ).toEqual({canScan: false, isEditor: false});
  });
});

// ---------------------------------------------------------------------------
// canManageCommunity / canViewCommunityMembers
// ---------------------------------------------------------------------------

describe('community permissions', () => {
  it('community admin can manage community', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Admin');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityAdmin(t, userId, orgId);

    expect(await t.run((ctx) => canManageCommunity(ctx, userId, orgId))).toBe(
      true,
    );
  });

  it('root admin can manage any community via global fallback', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Root');
    const orgId = await createOrganizer(t, 'Org');
    await assignRootAdmin(t, userId);

    expect(await t.run((ctx) => canManageCommunity(ctx, userId, orgId))).toBe(
      true,
    );
  });

  it('member cannot manage community', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Member');
    const orgId = await createOrganizer(t, 'Org');
    await assignMember(t, userId, orgId);

    expect(await t.run((ctx) => canManageCommunity(ctx, userId, orgId))).toBe(
      false,
    );
  });
});

// ---------------------------------------------------------------------------
// canViewCommunityMembers
// ---------------------------------------------------------------------------

describe('canViewCommunityMembers', () => {
  it('community admin ALLOWED', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Admin');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityAdmin(t, userId, orgId);

    expect(
      await t.run((ctx) => canViewCommunityMembers(ctx, userId, orgId)),
    ).toBe(true);
  });

  it('root admin ALLOWED', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Root');
    const orgId = await createOrganizer(t, 'Org');
    await assignRootAdmin(t, userId);

    expect(
      await t.run((ctx) => canViewCommunityMembers(ctx, userId, orgId)),
    ).toBe(true);
  });

  it('member DENIED', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Member');
    const orgId = await createOrganizer(t, 'Org');
    await assignMember(t, userId, orgId);

    expect(
      await t.run((ctx) => canViewCommunityMembers(ctx, userId, orgId)),
    ).toBe(false);
  });

  it('scanner DENIED community member list access', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Scanner');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityScanner(t, userId, orgId);

    expect(
      await t.run((ctx) => canViewCommunityMembers(ctx, userId, orgId)),
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Cross-org isolation
// ---------------------------------------------------------------------------

describe('cross-org isolation', () => {
  it('community_admin of org A CANNOT manage org B', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Admin A');
    const orgA = await createOrganizer(t, 'Org A');
    const orgB = await createOrganizer(t, 'Org B');
    await assignCommunityAdmin(t, userId, orgA);

    expect(await t.run((ctx) => canManageCommunity(ctx, userId, orgB))).toBe(
      false,
    );
  });

  it('community_admin of org A CANNOT edit event in org B', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Admin A');
    const orgA = await createOrganizer(t, 'Org A');
    const orgB = await createOrganizer(t, 'Org B');
    await assignCommunityAdmin(t, userId, orgA);
    const eventId = await createEvent(t, orgB);
    const event = await loadEvent(t, eventId);

    expect(await t.run((ctx) => canEditEvent(ctx, userId, event))).toBe(false);
  });

  it('community_admin of org A CANNOT view members of org B', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Admin A');
    const orgA = await createOrganizer(t, 'Org A');
    const orgB = await createOrganizer(t, 'Org B');
    await assignCommunityAdmin(t, userId, orgA);

    expect(
      await t.run((ctx) => canViewCommunityMembers(ctx, userId, orgB)),
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Internal query exports
// ---------------------------------------------------------------------------

describe('internal query exports', () => {
  it('_isEventAdmin reflects canManageEvent', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Admin');
    const orgId = await createOrganizer(t, 'Org');
    await assignCommunityAdmin(t, userId, orgId);
    const eventId = await createEvent(t, orgId);

    expect(
      await t.query(internal.lib.access._isEventAdmin, {userId, eventId}),
    ).toBe(true);
  });

  it('_isEventAdmin returns false for unauthorized user', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Regular');
    const orgId = await createOrganizer(t, 'Org');
    const eventId = await createEvent(t, orgId);

    expect(
      await t.query(internal.lib.access._isEventAdmin, {userId, eventId}),
    ).toBe(false);
  });

  it('_isRootAdmin reflects isPlatformAdmin', async () => {
    const t = convexTest();
    const rootId = await createUser(t, 'Root');
    const regularId = await createUser(t, 'Regular');
    await assignRootAdmin(t, rootId);

    expect(
      await t.query(internal.lib.access._isRootAdmin, {userId: rootId}),
    ).toBe(true);
    expect(
      await t.query(internal.lib.access._isRootAdmin, {userId: regularId}),
    ).toBe(false);
  });

  it('_isCommunityAdminOrRoot reflects canManageCommunity', async () => {
    const t = convexTest();
    const rootId = await createUser(t, 'Root');
    const adminId = await createUser(t, 'Admin');
    const orgId = await createOrganizer(t, 'Org');
    await assignRootAdmin(t, rootId);
    await assignCommunityAdmin(t, adminId, orgId);

    expect(
      await t.query(internal.lib.access._isCommunityAdminOrRoot, {
        userId: rootId,
        organizerId: orgId,
      }),
    ).toBe(true);
    expect(
      await t.query(internal.lib.access._isCommunityAdminOrRoot, {
        userId: adminId,
        organizerId: orgId,
      }),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// QueryCtx memoization & MutationCtx freshness for restricted views / admin
// ---------------------------------------------------------------------------

describe('restricted view and platform admin caching boundaries', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('resolves restricted-event views and community list visibility from one QueryCtx permission snapshot with 0 authz.can calls', async () => {
    const t = convexTest();
    const outsiderId = await createUser(t, 'Outsider');
    const adminId = await createUser(t, 'Org Admin');
    const org1 = await createOrganizer(t, 'Org 1', {isPublicDirectory: false});
    const org2 = await createOrganizer(t, 'Org 2', {isPublicDirectory: false});
    await assignCommunityAdmin(t, adminId, org1);

    const draft1 = await loadEvent(
      t,
      await createEvent(t, org1, {status: 'draft', visibility: 'private'}),
    );
    const draft2 = await loadEvent(
      t,
      await createEvent(t, org1, {status: 'draft', visibility: 'public'}),
    );
    const cancelled = await loadEvent(
      t,
      await createEvent(t, org2, {status: 'cancelled', visibility: 'public'}),
    );
    const restrictedEvents = [draft1, draft2, cancelled];

    const canSpy = vi.spyOn(authz, 'can');
    const permsSpy = vi.spyOn(authz, 'getUserPermissions');

    const outsiderVisible = await t.query((ctx) =>
      filterViewableEvents(ctx, outsiderId, restrictedEvents),
    );
    expect(outsiderVisible).toEqual([]);
    expect(permsSpy).toHaveBeenCalledTimes(1);
    expect(canSpy).toHaveBeenCalledTimes(0);

    canSpy.mockClear();
    permsSpy.mockClear();
    const adminVisible = await t.query((ctx) =>
      filterViewableEvents(ctx, adminId, restrictedEvents),
    );
    expect(adminVisible.map((e) => e._id)).toEqual([draft1._id, draft2._id]);
    expect(permsSpy).toHaveBeenCalledTimes(1);
    expect(canSpy).toHaveBeenCalledTimes(0);

    canSpy.mockClear();
    permsSpy.mockClear();
    const adminCommunities = await t
      .withIdentity({subject: adminId})
      .query(api.communities.list.list, {});
    expect(adminCommunities.map((c) => c._id)).toEqual([org1]);
    expect(permsSpy).toHaveBeenCalledTimes(1);
    expect(canSpy).toHaveBeenCalledTimes(0);
  });

  it('bypasses platform-admin and restricted-view caches inside a single mutation', async () => {
    const t = convexTest();
    const actorId = await createUser(t, 'Actor');
    const targetId = await createUser(t, 'Target');
    const orgId = await createOrganizer(t, 'Org');
    const draftEvent = await loadEvent(
      t,
      await createEvent(t, orgId, {status: 'draft', visibility: 'private'}),
    );

    const states = await t.mutation(async (ctx) => {
      const check = async () => ({
        isAdmin: await isPlatformAdmin(ctx, targetId),
        canViewDraft: await canViewEvent(ctx, targetId, draftEvent),
      });

      const initial = await check();
      await authz.assignRole(ctx, authzUserId(targetId), 'root_admin');
      const afterRootGrant = await check();
      await authz.revokeRole(ctx, authzUserId(targetId), 'root_admin');
      const afterRootRevoke = await check();

      await grantCommunityAdminMembership(ctx, targetId, orgId, {actorId});
      const afterOrgAdminGrant = await canViewEvent(ctx, targetId, draftEvent);
      await revokeCommunityAdminRole(ctx, targetId, orgId, {actorId});
      const afterOrgAdminRevoke = await canViewEvent(ctx, targetId, draftEvent);

      return {
        initial,
        afterRootGrant,
        afterRootRevoke,
        afterOrgAdminGrant,
        afterOrgAdminRevoke,
      };
    });

    expect(states).toEqual({
      initial: {isAdmin: false, canViewDraft: false},
      afterRootGrant: {isAdmin: true, canViewDraft: true},
      afterRootRevoke: {isAdmin: false, canViewDraft: false},
      afterOrgAdminGrant: true,
      afterOrgAdminRevoke: false,
    });
  });
});
