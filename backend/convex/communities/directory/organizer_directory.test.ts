import {convexTest} from '../../setup.testing';
import {describe, expect, it} from 'vitest';
import {api} from '../../_generated/api';
import type {Id} from '../../_generated/dataModel';
import {auditLog} from '../../lib/audit_log';
import {addMember, addTrustLink} from '../../lib/authz';
import {insertSeedApplicationsOnly} from '../../testing/applications';
import {insertSeedOrganizer} from '../../testing/communities';
import {insertSeedUsers} from '../../testing/users';
import {
  GLOBAL_SEARCH_CANDIDATE_LIMIT,
  SMALL_COMMUNITY_EXACT_SCAN_LIMIT,
  searchCommunityMembers,
} from '../../lib/users/community_members';

const LARGE_COMMUNITY_SEED_TIMEOUT_MS = 120000;

async function seedRootAdmin(
  t: ReturnType<typeof convexTest>,
  userId: Id<'users'>,
) {
  await t.mutation(api.testing.users.setRootAdminStatus, {
    userId,
    isRootAdmin: true,
  });
}

async function seedCommunityAdmin(
  t: ReturnType<typeof convexTest>,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
) {
  await t.mutation(api.testing.communities.seedCommunityAdmin, {
    userId,
    organizerId,
    grantedBy: userId,
  });
}

async function addOrganizerMember(
  t: ReturnType<typeof convexTest>,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
) {
  await t.run(async (ctx) => {
    await addMember(ctx, userId, organizerId);
  });
}

async function seedTrustLink(
  t: ReturnType<typeof convexTest>,
  trustingOrganizerId: Id<'organizers'>,
  trustedOrganizerId: Id<'organizers'>,
) {
  await t.run(async (ctx) => {
    await addTrustLink(ctx, trustingOrganizerId, trustedOrganizerId);
  });
}

describe('Users and direct community member listing', () => {
  it('rejects unauthenticated user lookup', async () => {
    const t = convexTest();

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Lookup User',
      email: 'lookup@example.com',
    })) as Id<'users'>;

    await expect(
      t.query(api.users.profile.get, {
        id: userId,
      }),
    ).rejects.toThrow('Unauthenticated');
  });

  it('findByExactEmailForAdmin resolves existing non-member users for community team management', async () => {
    const t = convexTest();

    const adminId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Community Admin',
      email: 'team-admin@example.com',
    })) as Id<'users'>;
    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Team Management Community',
      },
    )) as Id<'organizers'>;
    await seedCommunityAdmin(t, adminId, organizerId);

    const targetId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Existing Non Member',
      email: 'existing-non-member@example.com',
    })) as Id<'users'>;

    const asAdmin = t.withIdentity({subject: adminId});
    const result = await asAdmin.query(
      api.users.profile.findByExactEmailForAdmin,
      {
        email: ' Existing-Non-Member@Example.com ',
        organizerId,
      },
    );

    expect(result?._id).toBe(targetId);
    expect(Object.keys(result ?? {}).sort()).toEqual(['_id', 'email']);
  });

  it('findByExactEmailForAdmin denies callers who cannot manage the organizer', async () => {
    const t = convexTest();

    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Private Team Management Community',
      },
    )) as Id<'organizers'>;
    const outsiderId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Outsider',
      email: 'team-outsider@example.com',
    })) as Id<'users'>;
    await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Existing User',
      email: 'existing-user@example.com',
    });

    const asOutsider = t.withIdentity({subject: outsiderId});
    await expect(
      asOutsider.query(api.users.profile.findByExactEmailForAdmin, {
        email: 'existing-user@example.com',
        organizerId,
      }),
    ).rejects.toThrow('Unauthorized');
  });

  it('finds a member in a small community even when unrelated global users exceed the candidate window', async () => {
    const t = convexTest();
    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Small Community Exact Search',
      },
    )) as Id<'organizers'>;

    // Seed more unrelated global users than GLOBAL_SEARCH_CANDIDATE_LIMIT sharing
    // the prefix and sorting before the member.
    await t.run(async (ctx) => {
      await insertSeedUsers(
        ctx,
        Array.from(
          {length: GLOBAL_SEARCH_CANDIDATE_LIMIT + 25},
          (_, index) => ({
            name: `Outside Directory ${index}`,
            email: `bound-org-${String(index).padStart(4, '0')}@example.com`,
          }),
        ),
      );
    });

    const scopedMemberId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Scoped Directory Trailing',
        email: 'bound-org-9999@example.com',
      },
    )) as Id<'users'>;
    await t.mutation(api.testing.applications.seedApplication, {
      userId: scopedMemberId,
      organizerId,
      status: 'approved',
      answers: {},
    });

    const search = await t.run((ctx) =>
      searchCommunityMembers(ctx, organizerId, 'bound-org-'),
    );
    expect(search.results.map((row) => row.user._id)).toEqual([scopedMemberId]);
    expect(search.searchCapped).toBe(false);
  });

  it(
    'flags searchCapped loudly on broad prefix searches in large communities while still resolving exact emails',
    async () => {
      const t = convexTest();
      const adminId = (await t.mutation(api.testing.users.createUserDirectly, {
        name: 'Large Search Admin',
        email: 'large-search-admin@example.com',
      })) as Id<'users'>;
      const organizerId = (await t.mutation(
        api.testing.communities.seedOrganizer,
        {
          name: 'Large Community Search',
        },
      )) as Id<'organizers'>;
      await seedCommunityAdmin(t, adminId, organizerId);

      // Push the community above SMALL_COMMUNITY_EXACT_SCAN_LIMIT via synthetic
      // members, and add >GLOBAL_SEARCH_CANDIDATE_LIMIT users sharing `cap-`.
      await t.mutation(
        api.testing.communities.seedOrganizerMemberRolesAtScale,
        {
          organizerId,
          count: SMALL_COMMUNITY_EXACT_SCAN_LIMIT + 5,
        },
      );
      await t.run(async (ctx) => {
        await insertSeedUsers(
          ctx,
          Array.from(
            {length: GLOBAL_SEARCH_CANDIDATE_LIMIT + 10},
            (_, index) => ({
              name: `Global Cap ${index}`,
              email: `cap-${String(index).padStart(4, '0')}@example.com`,
            }),
          ),
        );
      });

      const trailingMemberId = (await t.mutation(
        api.testing.users.createUserDirectly,
        {
          name: 'Trailing Cap Member',
          email: 'cap-9999@example.com',
        },
      )) as Id<'users'>;
      await addOrganizerMember(t, trailingMemberId, organizerId);

      const asAdmin = t.withIdentity({subject: adminId});

      // Broad prefix hits global window in a >500-member community -> loud flag.
      const broad = await asAdmin.query(api.users.profile.searchMembers, {
        organizerId,
        search: 'cap-',
      });
      expect(broad.searchCapped).toBe(true);

      // Exact email always resolves O(1) without capping.
      const exact = await asAdmin.query(api.users.profile.searchMembers, {
        organizerId,
        search: 'cap-9999@example.com',
      });
      expect(exact.results.map((row) => row.user._id)).toEqual([
        trailingMemberId,
      ]);
      expect(exact.searchCapped).toBe(false);
    },
    LARGE_COMMUNITY_SEED_TIMEOUT_MS,
  );

  it('lists active members with their latest application snapshot', async () => {
    const t = convexTest();
    const adminId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Admin',
      email: 'admin-lwa@example.com',
    })) as Id<'users'>;
    await seedRootAdmin(t, adminId);

    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Test Community',
      },
    )) as Id<'organizers'>;

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Applicant',
      email: 'applicant-lwa@example.com',
    })) as Id<'users'>;

    await t.mutation(api.testing.applications.seedApplication, {
      userId,
      organizerId,
      status: 'pending',
      answers: {whyJoin: 'Test'},
    });
    await addOrganizerMember(t, userId, organizerId);

    const admin = t.withIdentity({subject: adminId});
    const results = await admin.query(api.users.profile.listWithApplications, {
      paginationOpts: {numItems: 10, cursor: null},
      organizerId,
    });

    const applicantRow = results.page.find((r) => r.user._id === userId);
    expect(applicantRow).toBeDefined();
    expect(applicantRow?.application?.status).toBe('pending');
    expect(applicantRow?.communityAccessSource).toBe('direct_member');
  });

  it('excludes application-only pending, rejected, and revoked applicants from the member list', async () => {
    const t = convexTest();
    const adminId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Admin',
      email: 'admin-member-directory@example.com',
    })) as Id<'users'>;
    await seedRootAdmin(t, adminId);

    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Member Directory Community',
      },
    )) as Id<'organizers'>;

    const approvedMemberId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Approved Directory Member',
        email: 'approved-directory-member@example.com',
      },
    )) as Id<'users'>;
    const pendingApplicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Pending Directory Applicant',
        email: 'pending-directory-applicant@example.com',
      },
    )) as Id<'users'>;
    const rejectedApplicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Rejected Directory Applicant',
        email: 'rejected-directory-applicant@example.com',
      },
    )) as Id<'users'>;
    const revokedApplicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Revoked Directory Applicant',
        email: 'revoked-directory-applicant@example.com',
      },
    )) as Id<'users'>;

    await t.mutation(api.testing.applications.seedApplication, {
      userId: approvedMemberId,
      organizerId,
      status: 'approved',
      answers: {},
    });
    await t.mutation(api.testing.applications.seedApplication, {
      userId: pendingApplicantId,
      organizerId,
      status: 'pending',
      answers: {},
    });
    await t.mutation(api.testing.applications.seedApplication, {
      userId: rejectedApplicantId,
      organizerId,
      status: 'rejected',
      answers: {},
    });
    await t.mutation(api.testing.applications.seedApplication, {
      userId: revokedApplicantId,
      organizerId,
      status: 'revoked',
      answers: {},
    });

    const admin = t.withIdentity({subject: adminId});
    const results = await admin.query(api.users.profile.listWithApplications, {
      paginationOpts: {numItems: 10, cursor: null},
      organizerId,
    });

    const rowIds = results.page.map((row) => row.user._id);
    expect(rowIds).toEqual([approvedMemberId]);
  });

  it('revokes membership', async () => {
    const t = convexTest();
    const adminId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Admin',
      email: 'admin-revoke@example.com',
    })) as Id<'users'>;
    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Test Community',
      },
    )) as Id<'organizers'>;
    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Member',
      email: 'member-revoke@example.com',
    })) as Id<'users'>;
    const applicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId,
        organizerId,
        status: 'approved',
        answers: {},
      },
    )) as Id<'applications'>;
    await seedRootAdmin(t, adminId);
    await addOrganizerMember(t, userId, organizerId);

    const admin = t.withIdentity({subject: adminId});
    await admin.mutation(api.users.profile.revokeMembership, {
      userId,
      organizerId,
    });

    const [application, organizerApplications] = await t.run(async (ctx) =>
      Promise.all([
        ctx.db.get(applicationId),
        ctx.db
          .query('applications')
          .withIndex('by_user_status', (q) =>
            q.eq('userId', userId).eq('status', 'revoked'),
          )
          .collect(),
      ]),
    );
    expect(application?.status).toBe('revoked');
    expect(
      organizerApplications.some((entry) => entry.organizerId === organizerId),
    ).toBe(true);

    const logs = await t.run(async (ctx) => auditLog.list(ctx, organizerId));
    expect(logs.length).toBe(1);
    expect(logs[0].actorRef).toBe(adminId);
    expect(logs[0].type).toBe('user.revoke');
  });

  it('inserts a revoked row when the latest organizer application is no longer approved', async () => {
    const t = convexTest();
    const adminId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Admin',
      email: 'admin-latest-status@example.com',
    })) as Id<'users'>;
    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Latest Status Community',
      },
    )) as Id<'organizers'>;
    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Member With History',
      email: 'member-with-history@example.com',
    })) as Id<'users'>;
    const approvedApplicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId,
        organizerId,
        status: 'approved',
        answers: {version: 1},
      },
    )) as Id<'applications'>;
    const rejectedApplicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId,
        organizerId,
        status: 'rejected',
        answers: {version: 2},
      },
    )) as Id<'applications'>;

    await seedRootAdmin(t, adminId);
    await addOrganizerMember(t, userId, organizerId);

    const admin = t.withIdentity({subject: adminId});
    await admin.mutation(api.users.profile.revokeMembership, {
      userId,
      organizerId,
    });

    const organizerApplications = await t.run(async (ctx) =>
      ctx.db
        .query('applications')
        .withIndex('by_user_and_organizer', (q) =>
          q.eq('userId', userId).eq('organizerId', organizerId),
        )
        .collect(),
    );

    const approvedApplication = organizerApplications.find(
      (application) => application._id === approvedApplicationId,
    );
    const rejectedApplication = organizerApplications.find(
      (application) => application._id === rejectedApplicationId,
    );
    const revokedApplications = organizerApplications.filter(
      (application) => application.status === 'revoked',
    );

    expect(approvedApplication?.status).toBe('approved');
    expect(rejectedApplication?.status).toBe('rejected');
    expect(revokedApplications).toHaveLength(1);
    expect(revokedApplications[0]?.processedBy).toBe(adminId);
  });

  it('revokes the existing organizer application even when the user has more than 100 applications', async () => {
    const t = convexTest();
    const adminId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Admin',
      email: 'admin-deephistory@example.com',
    })) as Id<'users'>;
    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Deep History Community',
      },
    )) as Id<'organizers'>;
    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Deep History Member',
      email: 'deep-history-member@example.com',
    })) as Id<'users'>;
    const applicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId,
        organizerId,
        status: 'approved',
        answers: {},
      },
    )) as Id<'applications'>;

    await t.run(async (ctx) => {
      for (let index = 0; index < 100; index += 1) {
        const otherOrganizerId = await insertSeedOrganizer(ctx, {
          name: `Other Community ${index}`,
          isPublicDirectory: true,
        });
        await insertSeedApplicationsOnly(ctx, [
          {
            userId,
            organizerId: otherOrganizerId,
            status: 'approved',
            answers: {},
          },
        ]);
      }
    });

    await seedRootAdmin(t, adminId);
    await addOrganizerMember(t, userId, organizerId);

    const admin = t.withIdentity({subject: adminId});
    await admin.mutation(api.users.profile.revokeMembership, {
      userId,
      organizerId,
    });

    const organizerApplications = await t.run(async (ctx) =>
      ctx.db
        .query('applications')
        .withIndex('by_organizer_status', (q) =>
          q.eq('organizerId', organizerId),
        )
        .collect(),
    );

    expect(organizerApplications).toHaveLength(1);
    expect(organizerApplications[0]?._id).toBe(applicationId);
    expect(organizerApplications[0]?.status).toBe('revoked');
  });

  it('returns current community admin organizer ids in users.current', async () => {
    const t = convexTest();

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Role User',
      email: 'roles@example.com',
    })) as Id<'users'>;
    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Org',
      },
    )) as Id<'organizers'>;
    await seedCommunityAdmin(t, userId, organizerId);

    const asUser = t.withIdentity({subject: userId});
    const result = await asUser.query(api.users.profile.current, {});

    expect(result).not.toBeNull();
    expect(result?.communityAdminOrganizerIds).toEqual([organizerId]);
  });

  it('lists users with applications (latest only)', async () => {
    const t = convexTest();
    const adminId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Admin',
      email: 'admin-latest@example.com',
    })) as Id<'users'>;
    await seedRootAdmin(t, adminId);

    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Test Community',
      },
    )) as Id<'organizers'>;

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Applicant',
      email: 'applicant-latest@example.com',
    })) as Id<'users'>;

    await t.mutation(api.testing.applications.seedApplication, {
      userId,
      organizerId,
      status: 'pending',
      answers: {whyJoin: 'Old'},
    });

    const latestAppId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId,
        organizerId,
        status: 'approved',
        answers: {whyJoin: 'New'},
      },
    )) as Id<'applications'>;

    const admin = t.withIdentity({subject: adminId});
    const results = await admin.query(api.users.profile.listWithApplications, {
      paginationOpts: {numItems: 10, cursor: null},
      organizerId,
    });

    const applicantRow = results.page.find((r) => r.user._id === userId);
    expect(applicantRow).toBeDefined();
    expect(applicantRow?.application).toEqual({
      _id: latestAppId,
      status: 'approved',
    });

    const searchResult = await admin.query(api.users.profile.searchMembers, {
      organizerId,
      search: 'applicant-latest@example.com',
    });
    expect(searchResult.results[0]?.application).toEqual({
      _id: latestAppId,
      status: 'approved',
    });
  });

  it('lists direct members under ours and trusted-community members under shared, refusing untrusted communities', async () => {
    const t = convexTest();
    const adminId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Community Admin',
      email: 'cadmin-magic@example.com',
    })) as Id<'users'>;

    const targetOrgId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Target Community',
      },
    )) as Id<'organizers'>;
    await seedCommunityAdmin(t, adminId, targetOrgId);

    const trustedOrgId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Trusted Community',
      },
    )) as Id<'organizers'>;
    const untrustedOrgId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Untrusted Community',
      },
    )) as Id<'organizers'>;

    const approvedMemberId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Approved Member',
        email: 'approved-member-magic@example.com',
      },
    )) as Id<'users'>;
    const magicMemberId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Magic Member',
        email: 'magic-member@example.com',
      },
    )) as Id<'users'>;
    const sharedOnlyMemberId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Shared Only Member',
        email: 'shared-only-member@example.com',
      },
    )) as Id<'users'>;
    const untrustedMemberId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Untrusted Member',
        email: 'untrusted-member@example.com',
      },
    )) as Id<'users'>;

    await t.mutation(api.testing.applications.seedApplication, {
      userId: approvedMemberId,
      organizerId: targetOrgId,
      status: 'approved',
      answers: {},
    });

    const {linkId: magicLinkId} = await t.mutation(
      api.testing.magic_links.seedMagicLink,
      {
        createdBy: adminId,
        organizerId: targetOrgId,
        status: 'active',
        label: 'Target invite',
        token: 'target-invite-token',
      },
    );
    await t.mutation(api.testing.magic_links.seedMagicLinkRedemption, {
      magicLinkId,
      userId: magicMemberId,
    });

    await t.mutation(api.testing.applications.seedApplication, {
      userId: sharedOnlyMemberId,
      organizerId: trustedOrgId,
      status: 'approved',
      answers: {secret: 'private-to-trusted-org'},
    });
    await t.mutation(api.testing.applications.seedApplication, {
      userId: untrustedMemberId,
      organizerId: untrustedOrgId,
      status: 'approved',
      answers: {},
    });
    await seedTrustLink(t, targetOrgId, trustedOrgId);

    const asAdmin = t.withIdentity({subject: adminId});

    const ours = await asAdmin.query(api.users.profile.listWithApplications, {
      paginationOpts: {numItems: 10, cursor: null},
      organizerId: targetOrgId,
      source: 'ours',
    });
    expect(
      ours.page.find((row) => row.user._id === approvedMemberId)
        ?.communityAccessSource,
    ).toBe('approved_application');
    expect(
      ours.page.find((row) => row.user._id === magicMemberId),
    ).toMatchObject({
      communityAccessSource: 'magic_link',
      application: null,
    });
    expect(
      ours.page.find((row) => row.user._id === sharedOnlyMemberId),
    ).toBeUndefined();

    const shared = await asAdmin.query(api.users.profile.listWithApplications, {
      paginationOpts: {numItems: 10, cursor: null},
      organizerId: targetOrgId,
      source: 'shared',
      trustedOrganizerId: trustedOrgId,
    });
    expect(shared.page.map((row) => row.user._id)).toEqual([
      sharedOnlyMemberId,
    ]);
    expect(shared.page[0]).toMatchObject({
      communityAccessSource: 'shared',
      trustedViaOrganizerName: 'Trusted Community',
      // Must never leak the trusted community's private vetting answers.
      application: null,
    });

    // Requesting an untrusted organizer returns empty on both list and search.
    const untrustedList = await asAdmin.query(
      api.users.profile.listWithApplications,
      {
        paginationOpts: {numItems: 10, cursor: null},
        organizerId: targetOrgId,
        source: 'shared',
        trustedOrganizerId: untrustedOrgId,
      },
    );
    expect(untrustedList.page).toEqual([]);

    const untrustedSearch = await asAdmin.query(
      api.users.profile.searchMembers,
      {
        organizerId: targetOrgId,
        search: 'Untrusted',
        source: 'shared',
        trustedOrganizerId: untrustedOrgId,
      },
    );
    expect(untrustedSearch).toEqual({results: [], searchCapped: false});
  });

  it('paginates direct members cleanly across multiple cursor pages', async () => {
    const t = convexTest();
    const adminId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Root Admin Paged',
      email: 'root-admin-paged@example.com',
    })) as Id<'users'>;
    await seedRootAdmin(t, adminId);

    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Paged Community',
      },
    )) as Id<'organizers'>;

    const memberIds: Id<'users'>[] = [];
    for (let index = 0; index < 6; index += 1) {
      const userId = (await t.mutation(api.testing.users.createUserDirectly, {
        name: `Paged Member ${index}`,
        email: `paged-member-${index}@example.com`,
      })) as Id<'users'>;
      memberIds.push(userId);
      await addOrganizerMember(t, userId, organizerId);
    }

    const asAdmin = t.withIdentity({subject: adminId});
    const firstPage = await asAdmin.query(
      api.users.profile.listWithApplications,
      {
        paginationOpts: {numItems: 2, cursor: null},
        organizerId,
      },
    );
    const secondPage = await asAdmin.query(
      api.users.profile.listWithApplications,
      {
        paginationOpts: {numItems: 2, cursor: firstPage.continueCursor},
        organizerId,
      },
    );
    const thirdPage = await asAdmin.query(
      api.users.profile.listWithApplications,
      {
        paginationOpts: {numItems: 2, cursor: secondPage.continueCursor},
        organizerId,
      },
    );

    expect(firstPage.page).toHaveLength(2);
    expect(firstPage.isDone).toBe(false);
    expect(secondPage.page).toHaveLength(2);
    expect(secondPage.isDone).toBe(false);
    // The list ends on a full page, so there is nothing more to load.
    expect(thirdPage.page).toHaveLength(2);
    expect(thirdPage.isDone).toBe(true);
    expect(
      new Set(
        [...firstPage.page, ...secondPage.page, ...thirdPage.page].map(
          (row) => row.user._id,
        ),
      ),
    ).toEqual(new Set(memberIds));

    // Members change while both pages are open. A page fetched again with its
    // end fixed must still stop where the next page starts.
    const joinedLater = (await t.mutation(
      api.testing.users.createUserDirectly,
      {name: 'Joined Later', email: 'joined-later@example.com'},
    )) as Id<'users'>;
    await addOrganizerMember(t, joinedLater, organizerId);
    const pinnedFirstPage = await asAdmin.query(
      api.users.profile.listWithApplications,
      {
        paginationOpts: {
          numItems: 2,
          cursor: null,
          endCursor: firstPage.continueCursor,
        },
        organizerId,
      },
    );
    expect(pinnedFirstPage.page.map((row) => row.user._id)).toEqual([
      joinedLater,
      ...firstPage.page.map((row) => row.user._id),
    ]);
    expect(pinnedFirstPage.continueCursor).toBe(firstPage.continueCursor);
  });

  it('lists a revoked-application user after they regain direct access via magic link', async () => {
    const t = convexTest();
    const adminId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Community Admin 2',
      email: 'cadmin-revoked@example.com',
    })) as Id<'users'>;

    const targetOrgId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Target Community Revoked',
      },
    )) as Id<'organizers'>;
    await seedCommunityAdmin(t, adminId, targetOrgId);

    const revokedMemberId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Revoked Member',
        email: 'revoked-member@example.com',
      },
    )) as Id<'users'>;

    await t.mutation(api.testing.applications.seedApplication, {
      userId: revokedMemberId,
      organizerId: targetOrgId,
      status: 'approved',
      answers: {},
    });

    const {linkId: magicLinkId} = await t.mutation(
      api.testing.magic_links.seedMagicLink,
      {
        createdBy: adminId,
        organizerId: targetOrgId,
        status: 'active',
        label: 'Revoked target invite',
        token: 'revoked-target-invite-token',
      },
    );
    await t.mutation(api.testing.applications.seedApplication, {
      userId: revokedMemberId,
      organizerId: targetOrgId,
      status: 'revoked',
      answers: {},
    });
    await t.mutation(api.testing.magic_links.seedMagicLinkRedemption, {
      magicLinkId,
      userId: revokedMemberId,
    });

    const asAdmin = t.withIdentity({subject: adminId});
    const results = await asAdmin.query(
      api.users.profile.listWithApplications,
      {
        paginationOpts: {numItems: 10, cursor: null},
        organizerId: targetOrgId,
      },
    );

    const revokedRow = results.page.find(
      (row) => row.user._id === revokedMemberId,
    );
    expect(revokedRow?.application?.status).toBe('revoked');
    expect(revokedRow?.communityAccessSource).toBe('magic_link');
    expect(revokedRow?.trustedViaOrganizerName).toBeUndefined();
  });

  it('current does not expose emailChangeToken', async () => {
    const t = convexTest();

    const userId = await t.mutation(
      api.testing.users.seedUserWithLegacyEmailChange,
      {
        name: 'Token User',
        email: 'token@example.com',
        emailChangeToken: 'secret-token-abc',
        emailChangeTokenExpiry: Date.now() + 3600000,
      },
    );

    const asUser = t.withIdentity({subject: userId});
    const result = await asUser.query(api.users.profile.current, {});

    expect(result).not.toBeNull();
    expect(
      (result as Record<string, unknown>).emailChangeToken,
    ).toBeUndefined();
    expect(
      (result as Record<string, unknown>).emailChangeTokenExpiry,
    ).toBeUndefined();
  });

  it('get does not expose emailChangeToken (self)', async () => {
    const t = convexTest();

    const userId = await t.mutation(
      api.testing.users.seedUserWithLegacyEmailChange,
      {
        name: 'Token User Self',
        email: 'token-self@example.com',
        emailChangeToken: 'secret-self-token',
        emailChangeTokenExpiry: Date.now() + 3600000,
      },
    );

    const asUser = t.withIdentity({subject: userId});
    const result = await asUser.query(api.users.profile.get, {id: userId});

    expect(result).not.toBeNull();
    expect(
      (result as Record<string, unknown>).emailChangeToken,
    ).toBeUndefined();
    expect(
      (result as Record<string, unknown>).emailChangeTokenExpiry,
    ).toBeUndefined();
  });

  it('get does not expose emailChangeToken (admin viewing other user)', async () => {
    const t = convexTest();

    const adminId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Admin',
      email: 'admin2@example.com',
    })) as Id<'users'>;
    await seedRootAdmin(t, adminId);

    const targetUserId = await t.mutation(
      api.testing.users.seedUserWithLegacyEmailChange,
      {
        name: 'Target User',
        email: 'target@example.com',
        emailChangeToken: 'secret-admin-view-token',
        emailChangeTokenExpiry: Date.now() + 3600000,
      },
    );

    const asAdmin = t.withIdentity({subject: adminId});
    const result = await asAdmin.query(api.users.profile.get, {
      id: targetUserId,
    });

    expect(result).not.toBeNull();
    expect(
      (result as Record<string, unknown>).emailChangeToken,
    ).toBeUndefined();
    expect(
      (result as Record<string, unknown>).emailChangeTokenExpiry,
    ).toBeUndefined();
  });
});
