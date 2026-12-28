import {beforeEach, describe, expect, it} from 'vitest';
import {api} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import {convexTest} from '../setup.testing';
import {
  addMember,
  addTrustLink,
  authz,
  authzUserId,
  countOrganizerMembers,
  hasDirectTrustedOrganizers,
  listOrganizerMembers,
  listDirectTrustedOrganizers,
  listDirectTrustingOrganizers,
  paginateOrganizerMembers,
  paginateTrustingOrganizerIds,
  removeMember,
  removeTrustLink,
} from './authz';

let userCounter = 0;

/**
 * Per-test timeout for cases that seed >500 member roles (crossing a full
 * pagination page boundary in `listOrganizerMembers`). Each `addMember`
 * round-trips through authz + shardedCounter in convex-test.
 */
const MULTI_PAGE_SEED_TEST_TIMEOUT_MS = 120000;

/**
 * Seed `count` member-role assignments on an organizer via the dedicated
 * `api.testing.communities` helper. Avoids creating `count` real user documents
 * when a test only needs to exercise the member-cap threshold, and keeps role
 * assignment out of the test file per `backend/convex/testing/AGENTS.md`.
 */
async function seedMembers(
  t: ReturnType<typeof convexTest>,
  organizerId: Id<'organizers'>,
  count: number,
): Promise<void> {
  await t.mutation(api.testing.communities.seedOrganizerMemberRolesAtScale, {
    organizerId,
    count,
  });
}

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
): Promise<Id<'organizers'>> {
  return t.mutation(api.testing.communities.seedOrganizer, {name});
}

describe('convex/lib/authz', () => {
  beforeEach(() => {
    process.env['IS_TEST'] = 'true';
  });

  it('adds and checks organizer membership via member role', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Member');
    const organizerId = await createOrganizer(t, 'Organizer');

    await t.run(async (ctx) => {
      await addMember(ctx, userId, organizerId);
    });

    const hasMemberRole = await t.run(async (ctx) =>
      authz.hasRole(ctx, authzUserId(userId), 'member', {
        type: 'organizer',
        id: organizerId as string,
      }),
    );
    expect(hasMemberRole).toBe(true);
  });

  it('removes organizer membership via member role', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Member');
    const organizerId = await createOrganizer(t, 'Organizer');

    await t.run(async (ctx) => {
      await addMember(ctx, userId, organizerId);
      await removeMember(ctx, userId, organizerId);
    });

    const hasMemberRole = await t.run(async (ctx) =>
      authz.hasRole(ctx, authzUserId(userId), 'member', {
        type: 'organizer',
        id: organizerId as string,
      }),
    );
    expect(hasMemberRole).toBe(false);
  });

  it('adds and removes trust links', async () => {
    const t = convexTest();
    const trustingOrgId = await createOrganizer(t, 'Trusting');
    const trustedOrgId = await createOrganizer(t, 'Trusted');

    await t.run(async (ctx) => {
      await addTrustLink(ctx, trustingOrgId, trustedOrgId);
    });

    const trustedOrganizers = await t.run(async (ctx) =>
      listDirectTrustedOrganizers(ctx, trustingOrgId),
    );
    expect(trustedOrganizers.map((relation) => relation.objectId)).toEqual([
      trustedOrgId,
    ]);

    await t.run(async (ctx) => {
      await removeTrustLink(ctx, trustingOrgId, trustedOrgId);
    });

    const trustedOrganizersAfterRemoval = await t.run(async (ctx) =>
      listDirectTrustedOrganizers(ctx, trustingOrgId),
    );
    expect(trustedOrganizersAfterRemoval).toEqual([]);
  });

  it('lists trusting organizers for a trusted organizer', async () => {
    const t = convexTest();
    const trustingOrgA = await createOrganizer(t, 'Trusting A');
    const trustingOrgB = await createOrganizer(t, 'Trusting B');
    const trustedOrgId = await createOrganizer(t, 'Trusted');

    await t.run(async (ctx) => {
      await addTrustLink(ctx, trustingOrgA, trustedOrgId);
      await addTrustLink(ctx, trustingOrgB, trustedOrgId);
    });

    const trustingOrganizers = await t.run(async (ctx) =>
      listDirectTrustingOrganizers(ctx, trustedOrgId),
    );

    expect(
      new Set(trustingOrganizers.map((relation) => relation.subjectId)),
    ).toEqual(new Set([trustingOrgA, trustingOrgB]));
  });

  it('lists organizer members as user ID strings', async () => {
    const t = convexTest();
    const firstUserId = await createUser(t, 'First');
    const secondUserId = await createUser(t, 'Second');
    const organizerId = await createOrganizer(t, 'Organizer');

    await t.run(async (ctx) => {
      await addMember(ctx, firstUserId, organizerId);
      await addMember(ctx, secondUserId, organizerId);
    });

    const memberIds = await t.run(async (ctx) =>
      listOrganizerMembers(ctx, organizerId),
    );
    expect(new Set(memberIds)).toEqual(
      new Set([firstUserId as string, secondUserId as string]),
    );
  });

  it('paginates organizer members without scanning other communities', async () => {
    const t = convexTest();
    const targetOrg = await createOrganizer(t, 'Target Org');
    const otherOrg = await createOrganizer(t, 'Other Org');
    const targetUsers = await Promise.all([
      createUser(t, 'Member A'),
      createUser(t, 'Member B'),
      createUser(t, 'Member C'),
    ]);
    const otherUser = await createUser(t, 'Other Member');

    await t.run(async (ctx) => {
      for (const userId of targetUsers) {
        await addMember(ctx, userId, targetOrg);
      }
      await addMember(ctx, otherUser, otherOrg);
    });

    const collected: string[] = [];
    let cursor: string | null = null;
    while (true) {
      const page: Awaited<ReturnType<typeof paginateOrganizerMembers>> =
        await t.run((ctx) =>
          paginateOrganizerMembers(ctx, targetOrg, {cursor, numItems: 2}),
        );
      collected.push(...page.page.map((entry) => entry.userId));
      if (page.isDone) break;
      cursor = page.continueCursor;
    }

    expect(new Set(collected)).toEqual(new Set(targetUsers));
    expect(collected).toHaveLength(3);
  });

  it('paginates trusting organizers and checks hasDirectTrustedOrganizers', async () => {
    const t = convexTest();
    const trustingA = await createOrganizer(t, 'Trusting A');
    const trustingB = await createOrganizer(t, 'Trusting B');
    const trustingC = await createOrganizer(t, 'Trusting C');
    const trustedOrg = await createOrganizer(t, 'Trusted');

    expect(
      await t.run((ctx) => hasDirectTrustedOrganizers(ctx, trustingA)),
    ).toBe(false);

    await t.run(async (ctx) => {
      await addTrustLink(ctx, trustingA, trustedOrg);
      await addTrustLink(ctx, trustingB, trustedOrg);
      await addTrustLink(ctx, trustingC, trustedOrg);
    });

    expect(
      await t.run((ctx) => hasDirectTrustedOrganizers(ctx, trustingA)),
    ).toBe(true);
    expect(
      await t.run((ctx) => hasDirectTrustedOrganizers(ctx, trustedOrg)),
    ).toBe(false);

    const collected: Id<'organizers'>[] = [];
    let cursor: string | null = null;
    while (true) {
      const page: Awaited<ReturnType<typeof paginateTrustingOrganizerIds>> =
        await t.run((ctx) =>
          paginateTrustingOrganizerIds(ctx, trustedOrg, {cursor, numItems: 2}),
        );
      collected.push(...page.page.map((row) => row.trustingOrganizerId));
      if (page.isDone) break;
      cursor = page.continueCursor;
    }

    expect(new Set(collected)).toEqual(
      new Set([trustingA, trustingB, trustingC]),
    );
  });

  it(
    'enumerates and counts across multiple authz pages without throwing or clamping',
    async () => {
      const t = convexTest();
      const organizerId = await createOrganizer(t, 'Large Org');
      // 505 crosses the 500-item internal page boundary in listOrganizerMembers.
      const memberTotal = 505;
      await seedMembers(t, organizerId, memberTotal);

      const members = await t.run((ctx) =>
        listOrganizerMembers(ctx, organizerId),
      );
      expect(members).toHaveLength(memberTotal);

      const count = await t.run((ctx) =>
        countOrganizerMembers(ctx, organizerId),
      );
      expect(count).toBe(memberTotal);
    },
    MULTI_PAGE_SEED_TEST_TIMEOUT_MS,
  );

  it('keeps membership and member count idempotent across repeated addMember and removeMember calls', async () => {
    const t = convexTest();
    const userId = await createUser(t, 'Member');
    const organizerId = await createOrganizer(t, 'Organizer');

    await t.run(async (ctx) => {
      await addMember(ctx, userId, organizerId);
      await addMember(ctx, userId, organizerId);
    });

    const memberIds = await t.run(async (ctx) =>
      listOrganizerMembers(ctx, organizerId),
    );
    expect(memberIds.filter((id) => id === authzUserId(userId))).toHaveLength(
      1,
    );
    expect(await t.run((ctx) => countOrganizerMembers(ctx, organizerId))).toBe(
      1,
    );

    await t.run(async (ctx) => {
      await removeMember(ctx, userId, organizerId);
      await removeMember(ctx, userId, organizerId);
    });
    expect(await t.run((ctx) => countOrganizerMembers(ctx, organizerId))).toBe(
      0,
    );
  });

  it('records actor attribution for membership role writes', async () => {
    const t = convexTest();
    const actorId = await createUser(t, 'Actor');
    const userId = await createUser(t, 'Member');
    const organizerId = await createOrganizer(t, 'Organizer');

    await t.run(async (ctx) => {
      await addMember(ctx, userId, organizerId, {actorId});
      await removeMember(ctx, userId, organizerId, {actorId});
    });

    const auditLog = await t.run(async (ctx) =>
      authz.getAuditLog(ctx, {
        userId: authzUserId(userId),
      }),
    );
    const auditEntries = Array.isArray(auditLog) ? auditLog : auditLog.page;

    const assignedEntries = auditEntries.filter(
      (entry) => entry.action === 'role_assigned',
    );
    const revokedEntries = auditEntries.filter(
      (entry) => entry.action === 'role_revoked',
    );

    expect(assignedEntries).toHaveLength(1);
    expect(assignedEntries[0].actorId).toBe(actorId);
    expect(assignedEntries[0].details).toMatchObject({
      role: 'member',
      scope: {type: 'organizer', id: organizerId as string},
    });

    expect(revokedEntries).toHaveLength(1);
    expect(revokedEntries[0].actorId).toBe(actorId);
    expect(revokedEntries[0].details).toMatchObject({
      role: 'member',
      scope: {type: 'organizer', id: organizerId as string},
    });
  });
});
