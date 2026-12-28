import {convexTest} from '../../setup.testing';
import {afterEach, beforeEach, describe, it, expect, vi} from 'vitest';
import {api} from '../../_generated/api';
import type {Doc, Id} from '../../_generated/dataModel';
import type {MutationCtx} from '../../_generated/server';
import {addMember, authz} from '../../lib/authz';

type OrganizerInsert = Omit<
  Doc<'organizers'>,
  '_id' | '_creationTime' | 'isPublicDirectory'
> &
  Partial<Pick<Doc<'organizers'>, 'isPublicDirectory'>>;

async function insertOrganizer(
  ctx: MutationCtx,
  organizer: OrganizerInsert,
): Promise<Id<'organizers'>> {
  // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- helper preserves historical test fixture semantics while supplying the required schema field
  return await ctx.db.insert('organizers', {
    isPublicDirectory: false,
    ...organizer,
  });
}

// The limiter starts its window at a random moment. With the clock still,
// the window cannot end halfway through a test.
beforeEach(() => {
  vi.useFakeTimers({toFake: ['Date']});
});
afterEach(() => {
  vi.useRealTimers();
});

describe('community_admins rate limiting', () => {
  /**
   * Seed a caller user with community admin access to the given organizer.
   * Returns the caller ID and an authenticated test client.
   */
  async function setupCallerAsAdmin(
    t: ReturnType<typeof convexTest>,
    orgId: Id<'organizers'>,
    email = 'caller@test.com',
  ) {
    const callerId = await t.run(async (ctx) =>
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- intentionally minimal user without email for authz/query testing; createUserDirectly requires email
      ctx.db.insert('users', {email}),
    );
    await t.run(async (ctx) => {
      await authz.assignRole(ctx, callerId, 'community_admin', {
        type: 'organizer',
        id: orgId,
      });
      await addMember(ctx, callerId, orgId);
    });
    return {callerId, asCaller: t.withIdentity({subject: callerId})};
  }

  it('grant: rate limited after 10 unique targets in one window', async () => {
    const t = convexTest();

    const orgId = await t.run(async (ctx) =>
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- intentionally minimal organizer for test setup; seedOrganizer enforces slug/vetting validation not needed here
      insertOrganizer(ctx, {name: 'Test Community'}),
    );
    const {asCaller} = await setupCallerAsAdmin(t, orgId);

    // Create 11 target users
    const targetIds = await t.run(async (ctx) => {
      const ids: Id<'users'>[] = [];
      for (let i = 0; i < 11; i++) {
        // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- intentionally minimal user without email for authz/query testing; createUserDirectly requires email
        ids.push(
          await ctx.db.insert('users', {email: `target-admin-${i}@test.com`}),
        );
      }
      return ids;
    });

    // First 10 grants consume the full rate limit budget
    for (let i = 0; i < 10; i++) {
      await asCaller.mutation(api.communities.admins.grant, {
        userId: targetIds[i],
        organizerId: orgId,
      });
    }

    // 11th grant exceeds the limit
    await expect(
      asCaller.mutation(api.communities.admins.grant, {
        userId: targetIds[10],
        organizerId: orgId,
      }),
    ).rejects.toThrow(/RateLimited/);
  });

  it('grant: idempotent no-ops do not consume rate-limit budget', async () => {
    // Rate-limit fires only on real role changes. A fully-granted target is a
    // pure no-op; repeated calls return null without touching the limiter, so
    // operators can safely retry a grant without burning budget. See BRA-384
    // for the broader discussion on spam protection at this layer.
    const t = convexTest();

    const orgId = await t.run(async (ctx) =>
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- intentionally minimal organizer for test setup; seedOrganizer enforces slug/vetting validation not needed here
      insertOrganizer(ctx, {name: 'Test Community'}),
    );
    const {asCaller} = await setupCallerAsAdmin(t, orgId);

    const targetId = await t.run(async (ctx) =>
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- intentionally minimal user without email for authz/query testing; createUserDirectly requires email
      ctx.db.insert('users', {email: 'idempotent-admin@test.com'}),
    );

    // First call grants the role (consumes 1 of 10 budget).
    await asCaller.mutation(api.communities.admins.grant, {
      userId: targetId,
      organizerId: orgId,
    });

    // 30 further idempotent calls — all return null, none throw rate-limit.
    // If rate-limit fired on no-ops, the 11th of these would reject.
    for (let i = 0; i < 30; i++) {
      const result = await asCaller.mutation(api.communities.admins.grant, {
        userId: targetId,
        organizerId: orgId,
      });
      expect(result).toBeNull();
    }
  });

  it('revoke: rate limited after 10 revocations in one window', async () => {
    const t = convexTest();

    const orgId = await t.run(async (ctx) =>
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- intentionally minimal organizer for test setup; seedOrganizer enforces slug/vetting validation not needed here
      insertOrganizer(ctx, {name: 'Test Community'}),
    );
    const {asCaller} = await setupCallerAsAdmin(t, orgId);

    // Create 11 target admin rows. Caller's own row remains so the last-admin
    // guard never fires (caller is always present throughout).
    const targetIds = await t.run(async (ctx) => {
      const ids: Id<'users'>[] = [];
      for (let i = 0; i < 11; i++) {
        // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- intentionally minimal user without email for authz/query testing; createUserDirectly requires email
        const userId = await ctx.db.insert('users', {
          email: `revoke-target-${i}@test.com`,
        });
        await authz.assignRole(ctx, userId, 'community_admin', {
          type: 'organizer',
          id: orgId,
        });
        await addMember(ctx, userId, orgId);
        ids.push(userId);
      }
      return ids;
    });

    // First 10 revocations consume the full budget
    for (let i = 0; i < 10; i++) {
      await asCaller.mutation(api.communities.admins.revoke, {
        userId: targetIds[i],
        organizerId: orgId,
      });
    }

    // 11th revocation exceeds the limit
    await expect(
      asCaller.mutation(api.communities.admins.revoke, {
        userId: targetIds[10],
        organizerId: orgId,
      }),
    ).rejects.toThrow(/RateLimited/);
  });

  it('revoke: idempotent no-ops do not consume rate-limit budget', async () => {
    // Rate-limit fires only on real role removals. Revoking a non-admin is a
    // pure no-op; repeated calls return null without touching the limiter.
    // See BRA-384 for the broader discussion on spam protection at this layer.
    const t = convexTest();

    const orgId = await t.run(async (ctx) =>
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- intentionally minimal organizer for test setup; seedOrganizer enforces slug/vetting validation not needed here
      insertOrganizer(ctx, {name: 'Test Community'}),
    );
    const {asCaller} = await setupCallerAsAdmin(t, orgId);

    // Target user who is NOT an admin — revoke returns null without rate-limit consume.
    const targetId = await t.run(async (ctx) =>
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- intentionally minimal user without email for authz/query testing; createUserDirectly requires email
      ctx.db.insert('users', {email: 'nonexistent-admin@test.com'}),
    );

    // 30 idempotent calls — all return null, none throw rate-limit.
    for (let i = 0; i < 30; i++) {
      const result = await asCaller.mutation(api.communities.admins.revoke, {
        userId: targetId,
        organizerId: orgId,
      });
      expect(result).toBeNull();
    }
  });
});

describe('community_scanners rate limiting', () => {
  /**
   * Seed a caller user with community admin access to the given organizer
   * (community admins are the ones who can grant/revoke scanner roles).
   */
  async function setupCallerAsAdmin(
    t: ReturnType<typeof convexTest>,
    orgId: Id<'organizers'>,
    email = 'scanner-caller@test.com',
  ) {
    const callerId = await t.run(async (ctx) =>
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- intentionally minimal user without email for authz/query testing; createUserDirectly requires email
      ctx.db.insert('users', {email}),
    );
    await t.run(async (ctx) => {
      await authz.assignRole(ctx, callerId, 'community_admin', {
        type: 'organizer',
        id: orgId,
      });
      await addMember(ctx, callerId, orgId);
    });
    return {callerId, asCaller: t.withIdentity({subject: callerId})};
  }

  it('grant: rate limited after 20 unique targets in one window', async () => {
    const t = convexTest();

    const orgId = await t.run(async (ctx) =>
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- intentionally minimal organizer for test setup; seedOrganizer enforces slug/vetting validation not needed here
      insertOrganizer(ctx, {name: 'Scanner Community'}),
    );
    const {asCaller} = await setupCallerAsAdmin(t, orgId);

    // Create 21 target users
    const targetIds = await t.run(async (ctx) => {
      const ids: Id<'users'>[] = [];
      for (let i = 0; i < 21; i++) {
        ids.push(
          // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- intentionally minimal user without email for authz/query testing; createUserDirectly requires email
          await ctx.db.insert('users', {email: `target-scanner-${i}@test.com`}),
        );
      }
      return ids;
    });

    // First 20 grants consume the full budget
    for (let i = 0; i < 20; i++) {
      await asCaller.mutation(api.communities.scanners.grant, {
        userId: targetIds[i],
        organizerId: orgId,
      });
    }

    // 21st grant exceeds the limit
    await expect(
      asCaller.mutation(api.communities.scanners.grant, {
        userId: targetIds[20],
        organizerId: orgId,
      }),
    ).rejects.toThrow(/RateLimited/);
  });

  it('grant: idempotent no-ops do not consume rate-limit budget', async () => {
    // Rate-limit fires only on real role grants. A fully-granted target is a
    // pure no-op; repeated calls return null without touching the limiter.
    // See BRA-384 for the broader discussion on spam protection at this layer.
    const t = convexTest();

    const orgId = await t.run(async (ctx) =>
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- intentionally minimal organizer for test setup; seedOrganizer enforces slug/vetting validation not needed here
      insertOrganizer(ctx, {name: 'Scanner Community'}),
    );
    const {asCaller} = await setupCallerAsAdmin(t, orgId);

    const targetId = await t.run(async (ctx) =>
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- intentionally minimal user without email for authz/query testing; createUserDirectly requires email
      ctx.db.insert('users', {email: 'idempotent-scanner@test.com'}),
    );

    // First call grants the scanner role (consumes 1 of 20).
    await asCaller.mutation(api.communities.scanners.grant, {
      userId: targetId,
      organizerId: orgId,
    });

    // 50 further idempotent calls — all return null, none throw rate-limit.
    for (let i = 0; i < 50; i++) {
      const result = await asCaller.mutation(api.communities.scanners.grant, {
        userId: targetId,
        organizerId: orgId,
      });
      expect(result).toBeNull();
    }
  });

  it('revoke: rate limited after 20 revocations in one window', async () => {
    const t = convexTest();

    const orgId = await t.run(async (ctx) =>
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- intentionally minimal organizer for test setup; seedOrganizer enforces slug/vetting validation not needed here
      insertOrganizer(ctx, {name: 'Scanner Community'}),
    );
    const {asCaller} = await setupCallerAsAdmin(t, orgId);

    // Create 21 scanner rows to revoke
    const targetIds = await t.run(async (ctx) => {
      const ids: Id<'users'>[] = [];
      for (let i = 0; i < 21; i++) {
        // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- intentionally minimal user without email for authz/query testing; createUserDirectly requires email
        const userId = await ctx.db.insert('users', {
          email: `scanner-revoke-target-${i}@test.com`,
        });
        await authz.assignRole(ctx, userId, 'community_scanner', {
          type: 'organizer',
          id: orgId,
        });
        await addMember(ctx, userId, orgId);
        ids.push(userId);
      }
      return ids;
    });

    // First 20 revocations consume the full budget
    for (let i = 0; i < 20; i++) {
      await asCaller.mutation(api.communities.scanners.revoke, {
        userId: targetIds[i],
        organizerId: orgId,
      });
    }

    // 21st revocation exceeds the limit
    await expect(
      asCaller.mutation(api.communities.scanners.revoke, {
        userId: targetIds[20],
        organizerId: orgId,
      }),
    ).rejects.toThrow(/RateLimited/);
  });

  it('revoke: idempotent no-ops do not consume rate-limit budget', async () => {
    // Rate-limit fires only on real role removals. Revoking a non-scanner is
    // a pure no-op; repeated calls return null without touching the limiter.
    // See BRA-384 for the broader discussion on spam protection at this layer.
    const t = convexTest();

    const orgId = await t.run(async (ctx) =>
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- intentionally minimal organizer for test setup; seedOrganizer enforces slug/vetting validation not needed here
      insertOrganizer(ctx, {name: 'Scanner Community'}),
    );
    const {asCaller} = await setupCallerAsAdmin(t, orgId);

    // Target user who is NOT a scanner — revoke returns null without rate-limit consume.
    const targetId = await t.run(async (ctx) =>
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- intentionally minimal user without email for authz/query testing; createUserDirectly requires email
      ctx.db.insert('users', {email: 'nonexistent-scanner@test.com'}),
    );

    // 50 idempotent calls — all return null, none throw rate-limit.
    for (let i = 0; i < 50; i++) {
      const result = await asCaller.mutation(api.communities.scanners.revoke, {
        userId: targetId,
        organizerId: orgId,
      });
      expect(result).toBeNull();
    }
  });
});
