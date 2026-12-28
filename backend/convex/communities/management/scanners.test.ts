import {fixedPriceTiers} from '../../testing/tier_fixtures';
import {convexTest} from '../../setup.testing';
import {describe, it, expect} from 'vitest';
import {api} from '../../_generated/api';
import type {Id} from '../../_generated/dataModel';
import {authz} from '../../lib/authz';
import {ErrorMessages} from '../../lib/errors';
import {
  GLOBAL_SEARCH_CANDIDATE_LIMIT,
  SMALL_COMMUNITY_EXACT_SCAN_LIMIT,
} from '../../lib/users/community_members';
import {insertSeedUsers} from '../../testing/users';

let uniqueSuffixCounter = 0;
function uniqueSuffix(): string {
  uniqueSuffixCounter += 1;
  return `${Date.now()}-${uniqueSuffixCounter}`;
}

describe('community_scanners', () => {
  async function setupTestData() {
    const t = convexTest();
    const rootAdminId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Root Admin',
      email: 'root@test.com',
    });
    await t.run(async (ctx) =>
      authz.assignRole(ctx, rootAdminId, 'root_admin'),
    );
    const orgId = await t.mutation(api.testing.communities.seedOrganizer, {
      name: 'Test Org',
    });
    const scannerId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Scanner User',
      email: 'scanner@test.com',
    });
    return {t, rootAdminId, orgId, scannerId};
  }

  describe('hasAnyAssignment', () => {
    it('returns true for a scanner user', async () => {
      const {t, rootAdminId, orgId, scannerId} = await setupTestData();
      const asAdmin = t.withIdentity({subject: rootAdminId});

      await asAdmin.mutation(api.communities.scanners.grant, {
        userId: scannerId,
        organizerId: orgId,
      });

      const asScanner = t.withIdentity({subject: scannerId});
      const hasAssignment = await asScanner.query(
        api.communities.scanners.hasAnyAssignment,
        {},
      );
      expect(hasAssignment).toBe(true);
    });

    it('returns true for a community admin with no explicit scanner assignment', async () => {
      const {t, rootAdminId, orgId} = await setupTestData();
      const communityAdminId = await t.mutation(
        api.testing.users.createUserDirectly,
        {
          name: 'Community Admin',
          email: 'cadmin@test.com',
        },
      );
      const asRoot = t.withIdentity({subject: rootAdminId});
      await asRoot.mutation(api.communities.admins.grant, {
        userId: communityAdminId,
        organizerId: orgId,
      });

      const asAdmin = t.withIdentity({subject: communityAdminId});
      const hasAssignment = await asAdmin.query(
        api.communities.scanners.hasAnyAssignment,
        {},
      );
      expect(hasAssignment).toBe(true);
    });

    it('returns false for a user with no scanner access', async () => {
      const {t, scannerId} = await setupTestData();
      const asScanner = t.withIdentity({subject: scannerId});

      const hasAssignment = await asScanner.query(
        api.communities.scanners.hasAnyAssignment,
        {},
      );
      expect(hasAssignment).toBe(false);
    });
  });

  describe('myScannerEvents', () => {
    it('shows a published event only after the scanner gets access', async () => {
      const {t, rootAdminId, orgId, scannerId} = await setupTestData();
      const asAdmin = t.withIdentity({subject: rootAdminId});
      const eventId = await asAdmin.mutation(api.events.management.create, {
        title: 'Test Event',
        date: '2030-06-15T18:00:00.000Z',
        ticketTiers: fixedPriceTiers(0),
        totalTickets: 100,
        organizerId: orgId,
        status: 'published',
        visibility: 'public',
      });

      const asScanner = t.withIdentity({subject: scannerId});
      const listEvents = () =>
        asScanner.query(api.communities.scanners.myScannerEvents, {});
      expect(await listEvents()).toEqual([]);

      await asAdmin.mutation(api.communities.scanners.grant, {
        userId: scannerId,
        organizerId: orgId,
      });

      expect(await listEvents()).toMatchObject([
        {_id: eventId, title: 'Test Event'},
      ]);
    });

    it('only returns published events (draft and cancelled excluded)', async () => {
      const {t, rootAdminId, orgId, scannerId} = await setupTestData();
      const asAdmin = t.withIdentity({subject: rootAdminId});

      await t.mutation(api.testing.events.seedEvent, {
        title: 'Active Event',
        date: '2026-06-15',
        price: 1000,
        totalTickets: 100,
        organizerId: orgId,
        status: 'published',
        visibility: 'public',
      });
      await t.mutation(api.testing.events.seedEvent, {
        title: 'Cancelled Event',
        date: '2026-06-16',
        price: 1000,
        totalTickets: 100,
        organizerId: orgId,
        status: 'cancelled',
        visibility: 'public',
      });
      await t.mutation(api.testing.events.seedEvent, {
        title: 'Draft Event',
        date: '2026-06-17',
        price: 1000,
        totalTickets: 100,
        organizerId: orgId,
        status: 'draft',
        visibility: 'public',
      });

      await asAdmin.mutation(api.communities.scanners.grant, {
        userId: scannerId,
        organizerId: orgId,
      });

      const asScanner = t.withIdentity({subject: scannerId});
      const events = await asScanner.query(
        api.communities.scanners.myScannerEvents,
        {},
      );
      expect(events).toHaveLength(1);
      expect(events[0].title).toBe('Active Event');
    });

    it('does not include events from unassigned communities', async () => {
      const {t, rootAdminId, orgId, scannerId} = await setupTestData();
      const asAdmin = t.withIdentity({subject: rootAdminId});

      const orgB = await t.mutation(api.testing.communities.seedOrganizer, {
        name: 'Org B',
      });

      await t.mutation(api.testing.events.seedEvent, {
        title: 'Org A Event',
        date: '2026-06-15',
        price: 1000,
        totalTickets: 100,
        organizerId: orgId,
        status: 'published',
        visibility: 'public',
      });
      await t.mutation(api.testing.events.seedEvent, {
        title: 'Org B Event',
        date: '2026-06-16',
        price: 1000,
        totalTickets: 100,
        organizerId: orgB,
        status: 'published',
        visibility: 'public',
      });

      // Only assign scanner to Org A
      await asAdmin.mutation(api.communities.scanners.grant, {
        userId: scannerId,
        organizerId: orgId,
      });

      const asScanner = t.withIdentity({subject: scannerId});
      const events = await asScanner.query(
        api.communities.scanners.myScannerEvents,
        {},
      );
      expect(events).toHaveLength(1);
      expect(events[0].title).toBe('Org A Event');
    });

    it('excludes draft events even for community admins (intentional — draft events are not scannable)', async () => {
      const {t, rootAdminId, orgId} = await setupTestData();
      const communityAdminId = await t.mutation(
        api.testing.users.createUserDirectly,
        {
          name: 'Community Admin',
          email: 'cadmin@test.com',
        },
      );

      const asRoot = t.withIdentity({subject: rootAdminId});
      await asRoot.mutation(api.communities.admins.grant, {
        userId: communityAdminId,
        organizerId: orgId,
      });
      await t.mutation(api.testing.events.seedEvent, {
        title: 'Draft Event',
        date: '2026-06-15',
        price: 1000,
        totalTickets: 100,
        organizerId: orgId,
        status: 'draft',
        visibility: 'public',
      });

      const asAdmin = t.withIdentity({subject: communityAdminId});
      const events = await asAdmin.query(
        api.communities.scanners.myScannerEvents,
        {},
      );
      // Community admin MUST NOT see draft events in the scanner list —
      // QR codes cannot be issued against unpublished events.
      expect(events).toEqual([]);
    });

    it('returns events for community admin without scanner assignment', async () => {
      const {t, rootAdminId, orgId} = await setupTestData();
      const communityAdminId = await t.mutation(
        api.testing.users.createUserDirectly,
        {
          name: 'Community Admin',
          email: 'cadmin@test.com',
        },
      );

      const asRoot = t.withIdentity({subject: rootAdminId});
      await asRoot.mutation(api.communities.admins.grant, {
        userId: communityAdminId,
        organizerId: orgId,
      });
      await t.mutation(api.testing.events.seedEvent, {
        title: 'Admin Visible Event',
        date: '2026-06-15',
        price: 1000,
        totalTickets: 100,
        organizerId: orgId,
        status: 'published',
        visibility: 'public',
      });

      const asAdmin = t.withIdentity({subject: communityAdminId});
      const events = await asAdmin.query(
        api.communities.scanners.myScannerEvents,
        {},
      );
      expect(events).toHaveLength(1);
      expect(events[0].title).toBe('Admin Visible Event');
    });

    it('includes events from multiple assigned communities', async () => {
      const {t, rootAdminId, orgId, scannerId} = await setupTestData();
      const asAdmin = t.withIdentity({subject: rootAdminId});

      const orgB = await t.mutation(api.testing.communities.seedOrganizer, {
        name: 'Org B',
      });

      await t.mutation(api.testing.events.seedEvent, {
        title: 'Org A Event',
        date: '2026-06-15',
        price: 1000,
        totalTickets: 100,
        organizerId: orgId,
        status: 'published',
        visibility: 'public',
      });
      await t.mutation(api.testing.events.seedEvent, {
        title: 'Org B Event',
        date: '2026-06-16',
        price: 1000,
        totalTickets: 100,
        organizerId: orgB,
        status: 'published',
        visibility: 'public',
      });

      await asAdmin.mutation(api.communities.scanners.grant, {
        userId: scannerId,
        organizerId: orgId,
      });
      await asAdmin.mutation(api.communities.scanners.grant, {
        userId: scannerId,
        organizerId: orgB,
      });

      const asScanner = t.withIdentity({subject: scannerId});
      const events = await asScanner.query(
        api.communities.scanners.myScannerEvents,
        {},
      );
      expect(events).toHaveLength(2);
      const titles = events.map((e: {title: string}) => e.title);
      expect(titles).toContain('Org A Event');
      expect(titles).toContain('Org B Event');
    });
  });

  describe('grant — authz ordering', () => {
    it('unauthorized caller targeting existing scanner throws FORBIDDEN (no role-membership leak)', async () => {
      // Regression: the idempotent short-circuit previously ran BEFORE the authz gate,
      // letting an unauthorized caller distinguish "target already has scanner role"
      // (null return) from "does not" (FORBIDDEN throw).
      const {t, rootAdminId, orgId, scannerId} = await setupTestData();
      const asAdmin = t.withIdentity({subject: rootAdminId});

      await asAdmin.mutation(api.communities.scanners.grant, {
        userId: scannerId,
        organizerId: orgId,
      });

      const outsiderId = await t.mutation(
        api.testing.users.createUserDirectly,
        {
          name: 'Outsider',
          email: 'outsider-scan-grant@test.com',
        },
      );
      const asOutsider = t.withIdentity({subject: outsiderId});

      await expect(
        asOutsider.mutation(api.communities.scanners.grant, {
          userId: scannerId,
          organizerId: orgId,
        }),
      ).rejects.toThrow(ErrorMessages.UNAUTHORIZED);
    });

    it('authorized idempotent grant writes no new audit log row', async () => {
      const {t, rootAdminId, orgId, scannerId} = await setupTestData();
      const asAdmin = t.withIdentity({subject: rootAdminId});

      await asAdmin.mutation(api.communities.scanners.grant, {
        userId: scannerId,
        organizerId: orgId,
      });

      const logsBefore = await t.run(async (ctx) =>
        ctx.db.query('adminAuditLogs').collect(),
      );

      const result = await asAdmin.mutation(api.communities.scanners.grant, {
        userId: scannerId,
        organizerId: orgId,
      });
      expect(result).toBeNull();

      const logsAfter = await t.run(async (ctx) =>
        ctx.db.query('adminAuditLogs').collect(),
      );
      expect(logsAfter).toHaveLength(logsBefore.length);
    });

    it('rejects explicit scanner grants for community admins', async () => {
      const {t, rootAdminId, orgId} = await setupTestData();
      const communityAdminId = await t.mutation(
        api.testing.users.createUserDirectly,
        {
          name: 'Community Admin',
          email: 'scanner-admin@test.com',
        },
      );
      const asRoot = t.withIdentity({subject: rootAdminId});
      await asRoot.mutation(api.communities.admins.grant, {
        userId: communityAdminId,
        organizerId: orgId,
      });

      await expect(
        asRoot.mutation(api.communities.scanners.grant, {
          userId: communityAdminId,
          organizerId: orgId,
        }),
      ).rejects.toThrow(/already an admin/i);
    });
  });

  describe('revoke — authz ordering', () => {
    it('unauthorized caller targeting existing scanner throws FORBIDDEN (no role-membership leak)', async () => {
      // Regression: previously the "is target a scanner?" state read ran BEFORE the
      // authz gate, so an unauthorized caller saw a null return (target has role)
      // vs. a FORBIDDEN throw (target does not).
      const {t, rootAdminId, orgId, scannerId} = await setupTestData();
      const asAdmin = t.withIdentity({subject: rootAdminId});

      await asAdmin.mutation(api.communities.scanners.grant, {
        userId: scannerId,
        organizerId: orgId,
      });

      const outsiderId = await t.mutation(
        api.testing.users.createUserDirectly,
        {
          name: 'Outsider',
          email: 'outsider-scan-revoke@test.com',
        },
      );
      const asOutsider = t.withIdentity({subject: outsiderId});

      await expect(
        asOutsider.mutation(api.communities.scanners.revoke, {
          userId: scannerId,
          organizerId: orgId,
        }),
      ).rejects.toThrow(ErrorMessages.UNAUTHORIZED);
    });

    it('authorized idempotent revoke writes no new audit log row', async () => {
      const {t, rootAdminId, orgId, scannerId} = await setupTestData();
      const asAdmin = t.withIdentity({subject: rootAdminId});

      const logsBefore = await t.run(async (ctx) =>
        ctx.db.query('adminAuditLogs').collect(),
      );

      // scannerId has never been granted; revoke should be a no-op.
      const result = await asAdmin.mutation(api.communities.scanners.revoke, {
        userId: scannerId,
        organizerId: orgId,
      });
      expect(result).toBeNull();

      const logsAfter = await t.run(async (ctx) =>
        ctx.db.query('adminAuditLogs').collect(),
      );
      expect(logsAfter).toHaveLength(logsBefore.length);
    });
  });

  describe('searchGrantCandidates', () => {
    async function addDirectoryMember(
      t: ReturnType<typeof convexTest>,
      args: {name: string; email: string; organizerId: Id<'organizers'>},
    ): Promise<Id<'users'>> {
      const userId = await t.mutation(api.testing.users.createUserDirectly, {
        name: args.name,
        email: args.email,
      });
      // Approved application is the production path that grants community
      // membership in authz (see testing/applications.ts insertSeedApplication).
      await t.mutation(api.testing.applications.seedApplication, {
        userId,
        organizerId: args.organizerId,
        status: 'approved',
        answers: {},
      });
      return userId;
    }

    it('matches community members by name and by email prefix, scoped to the organizer directory', async () => {
      const {t, rootAdminId, orgId} = await setupTestData();
      const suffix = uniqueSuffix();

      const otherOrgId = await t.mutation(
        api.testing.communities.seedOrganizer,
        {name: 'Other Org'},
      );

      const nameMatchId = await addDirectoryMember(t, {
        name: `Searchable NameMatch ${suffix}`,
        email: `namematch-${suffix}@test.com`,
        organizerId: orgId,
      });
      const emailMatchId = await addDirectoryMember(t, {
        name: `Unrelated Person ${suffix}`,
        email: `emailprefix-${suffix}@test.com`,
        organizerId: orgId,
      });
      // Matching name, but only a member of a DIFFERENT community's directory.
      const wrongOrgMatchId = await addDirectoryMember(t, {
        name: `Searchable NameMatch ${suffix} Elsewhere`,
        email: `elsewhere-${suffix}@test.com`,
        organizerId: otherOrgId,
      });

      const asAdmin = t.withIdentity({subject: rootAdminId});

      const nameResults = await asAdmin.query(
        api.communities.scanners.searchGrantCandidates,
        {organizerId: orgId, searchTerm: `Searchable NameMatch ${suffix}`},
      );
      expect(nameResults.searchCapped).toBe(false);
      expect(nameResults.results.map((row) => row.userId)).toContain(
        nameMatchId,
      );
      expect(nameResults.results.map((row) => row.userId)).not.toContain(
        wrongOrgMatchId,
      );

      const emailResults = await asAdmin.query(
        api.communities.scanners.searchGrantCandidates,
        {organizerId: orgId, searchTerm: `emailprefix-${suffix}`},
      );
      expect(emailResults.searchCapped).toBe(false);
      expect(emailResults.results.map((row) => row.userId)).toEqual([
        emailMatchId,
      ]);
    });

    it('returns empty results for empty or whitespace-only searchTerm', async () => {
      const {t, rootAdminId, orgId} = await setupTestData();
      const suffix = uniqueSuffix();
      await addDirectoryMember(t, {
        name: `Directory Member ${suffix}`,
        email: `blank-search-${suffix}@test.com`,
        organizerId: orgId,
      });
      const asAdmin = t.withIdentity({subject: rootAdminId});

      const empty = await asAdmin.query(
        api.communities.scanners.searchGrantCandidates,
        {organizerId: orgId, searchTerm: ''},
      );
      expect(empty).toEqual({results: [], searchCapped: false});

      const whitespace = await asAdmin.query(
        api.communities.scanners.searchGrantCandidates,
        {organizerId: orgId, searchTerm: '   '},
      );
      expect(whitespace).toEqual({results: [], searchCapped: false});
    });

    it('does not error for a searchTerm longer than 100 characters', async () => {
      const {t, rootAdminId, orgId} = await setupTestData();
      const asAdmin = t.withIdentity({subject: rootAdminId});

      const longTerm = 'a'.repeat(500);
      await expect(
        asAdmin.query(api.communities.scanners.searchGrantCandidates, {
          organizerId: orgId,
          searchTerm: longTerm,
        }),
      ).resolves.toEqual({results: [], searchCapped: false});
    });

    it('denies a plain member with no manage permission', async () => {
      const {t, orgId} = await setupTestData();
      const memberId = await t.mutation(api.testing.users.createUserDirectly, {
        name: 'Plain Member',
        email: 'plain-member-search@test.com',
      });
      await t.run(async (ctx) =>
        authz.assignRole(ctx, memberId, 'member', {
          type: 'organizer',
          id: orgId as string,
        }),
      );

      const asMember = t.withIdentity({subject: memberId});
      await expect(
        asMember.query(api.communities.scanners.searchGrantCandidates, {
          organizerId: orgId,
          searchTerm: 'anything',
        }),
      ).rejects.toThrow(ErrorMessages.UNAUTHORIZED);
    });

    it('denies a scanner (no manage permission)', async () => {
      const {t, rootAdminId, orgId, scannerId} = await setupTestData();
      const asAdmin = t.withIdentity({subject: rootAdminId});
      await asAdmin.mutation(api.communities.scanners.grant, {
        userId: scannerId,
        organizerId: orgId,
      });

      const asScanner = t.withIdentity({subject: scannerId});
      await expect(
        asScanner.query(api.communities.scanners.searchGrantCandidates, {
          organizerId: orgId,
          searchTerm: 'anything',
        }),
      ).rejects.toThrow(ErrorMessages.UNAUTHORIZED);
    });

    it('denies an admin of a different community', async () => {
      const {t, rootAdminId, orgId} = await setupTestData();
      const otherOrgId = await t.mutation(
        api.testing.communities.seedOrganizer,
        {name: 'Other Org For Denial'},
      );
      const otherAdminId = await t.mutation(
        api.testing.users.createUserDirectly,
        {
          name: 'Other Community Admin',
          email: 'other-admin-search@test.com',
        },
      );
      const asRoot = t.withIdentity({subject: rootAdminId});
      await asRoot.mutation(api.communities.admins.grant, {
        userId: otherAdminId,
        organizerId: otherOrgId,
      });

      const asOtherAdmin = t.withIdentity({subject: otherAdminId});
      await expect(
        asOtherAdmin.query(api.communities.scanners.searchGrantCandidates, {
          organizerId: orgId,
          searchTerm: 'anything',
        }),
      ).rejects.toThrow(ErrorMessages.UNAUTHORIZED);
    });

    it('succeeds for a community admin of the target community', async () => {
      const {t, rootAdminId, orgId} = await setupTestData();
      const suffix = uniqueSuffix();
      const communityAdminId = await t.mutation(
        api.testing.users.createUserDirectly,
        {
          name: 'Community Admin',
          email: `search-cadmin-${suffix}@test.com`,
        },
      );
      const asRoot = t.withIdentity({subject: rootAdminId});
      await asRoot.mutation(api.communities.admins.grant, {
        userId: communityAdminId,
        organizerId: orgId,
      });

      const memberId = await addDirectoryMember(t, {
        name: `Admin Findable ${suffix}`,
        email: `admin-findable-${suffix}@test.com`,
        organizerId: orgId,
      });

      const asAdmin = t.withIdentity({subject: communityAdminId});
      const response = await asAdmin.query(
        api.communities.scanners.searchGrantCandidates,
        {organizerId: orgId, searchTerm: `Admin Findable ${suffix}`},
      );
      expect(response.searchCapped).toBe(false);
      expect(response.results.map((row) => row.userId)).toContain(memberId);
    });

    it('caps results at 10 and flags searchCapped even when 11+ members match', async () => {
      const {t, rootAdminId, orgId} = await setupTestData();
      const suffix = uniqueSuffix();
      const term = `CapTest ${suffix}`;

      for (let i = 0; i < 11; i++) {
        await addDirectoryMember(t, {
          name: `${term} Member ${i}`,
          email: `cap-test-${suffix}-${i}@test.com`,
          organizerId: orgId,
        });
      }

      const asAdmin = t.withIdentity({subject: rootAdminId});
      const response = await asAdmin.query(
        api.communities.scanners.searchGrantCandidates,
        {organizerId: orgId, searchTerm: term},
      );

      expect(response.results).toHaveLength(10);
      expect(response.searchCapped).toBe(true);
    });

    it(
      'flags searchCapped when a broad search is cut short in a large community',
      {timeout: 120_000},
      async () => {
        const {t, rootAdminId, orgId} = await setupTestData();
        await t.mutation(
          api.testing.communities.seedOrganizerMemberRolesAtScale,
          {
            organizerId: orgId,
            count: SMALL_COMMUNITY_EXACT_SCAN_LIMIT + 10,
          },
        );
        await t.run(async (ctx) => {
          await insertSeedUsers(
            ctx,
            Array.from(
              {length: GLOBAL_SEARCH_CANDIDATE_LIMIT + 60},
              (_, index) => ({
                name: `Sam Outside ${index}`,
                email: `sam-outside-${String(index).padStart(4, '0')}@x.test`,
              }),
            ),
          );
        });
        const targetMemberId = await addDirectoryMember(t, {
          name: 'Sam Z',
          email: 'sam_z@x.test',
          organizerId: orgId,
        });

        const asAdmin = t.withIdentity({subject: rootAdminId});
        const broad = await asAdmin.query(
          api.communities.scanners.searchGrantCandidates,
          {organizerId: orgId, searchTerm: 'sam'},
        );
        expect(broad).toEqual(
          expect.objectContaining({
            searchCapped: true,
          }),
        );

        const exact = await asAdmin.query(
          api.communities.scanners.searchGrantCandidates,
          {organizerId: orgId, searchTerm: 'sam_z@x.test'},
        );
        expect(exact).toEqual(
          expect.objectContaining({
            searchCapped: false,
            results: [expect.objectContaining({userId: targetMemberId})],
          }),
        );
      },
    );
  });
});
