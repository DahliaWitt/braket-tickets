import {
  createAutoDrainConvexTest,
  restoreEnv,
  snapshotEnv,
} from '../setup.testing';
import {describe, it, expect, vi, beforeEach, afterEach} from 'vitest';
import {api} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import {addMember, authz, authzUserId, isCommunityMember} from '../lib/authz';
import {MAX_IMMEDIATE_NOTIFICATION_RECIPIENTS} from '../lib/applications/queries';
import {insertSeedApplicationsOnly} from '../testing/applications';
import {insertSeedUsers} from '../testing/users';

// Reviews can enqueue notification emails through workpool; drain those
// callbacks between tests so edge-runtime teardown has no pending console RPC.
const convexTest = createAutoDrainConvexTest();

async function createRootAdmin(
  t: ReturnType<typeof convexTest>,
  name = 'Admin',
  email?: string,
): Promise<Id<'users'>> {
  return (await t.mutation(api.testing.users.createUserDirectly, {
    name,
    email:
      email ??
      `admin-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.com`,
    isRootAdmin: true,
  })) as Id<'users'>;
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
    await addMember(ctx, userId, organizerId);
  });
}

function requiredTextQuestion(id: string) {
  return [
    {
      id,
      question: `Question ${id}`,
      type: 'text' as const,
      required: true,
    },
  ];
}

describe('applications.submit', () => {
  it('creates a pending application for authenticated user', async () => {
    const t = convexTest();

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Test User',
      email: 'test@example.com',
    })) as Id<'users'>;

    const asUser = t.withIdentity({subject: userId});

    const applicationId = await asUser.mutation(
      api.communities.applications.submit,
      {
        answers: {
          question1: 'Answer 1',
          question2: 'Answer 2',
        },
      },
    );

    const app = await t.run(async (ctx) => ctx.db.get(applicationId));
    expect(app?.userId).toBe(userId);
    expect(app?.status).toBe('pending');
    expect(app?.answers).toEqual({
      question1: 'Answer 1',
      question2: 'Answer 2',
    });
  });

  it('does not spend submit rate limit on already-member rejections', async () => {
    const t = convexTest();

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Existing Member Rate Limit',
      email: 'existing-member-rate-limit@example.com',
    })) as Id<'users'>;

    const memberOrganizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Already Joined Community',
      },
    )) as Id<'organizers'>;
    const openOrganizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Open Application Community',
        vettingQuestions: requiredTextQuestion('referral'),
      },
    )) as Id<'organizers'>;

    await t.run(async (ctx) => addMember(ctx, userId, memberOrganizerId));

    const asUser = t.withIdentity({subject: userId});
    for (let index = 0; index < 3; index += 1) {
      await expect(
        asUser.mutation(api.communities.applications.submit, {
          organizerId: memberOrganizerId,
          answers: {referral: `Already inside ${index}`},
        }),
      ).rejects.toThrow(/already a member/i);
    }

    const applicationId = await asUser.mutation(
      api.communities.applications.submit,
      {
        organizerId: openOrganizerId,
        answers: {referral: 'Different community'},
      },
    );

    expect(applicationId).toBeDefined();
  });

  it('rejects duplicate pending applications', async () => {
    const t = convexTest();

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Test User',
      email: 'test-user-si3j@test.com',
    })) as Id<'users'>;

    const asUser = t.withIdentity({subject: userId});

    // First application should succeed
    await asUser.mutation(api.communities.applications.submit, {
      answers: {question1: 'First submission'},
    });

    // Second application should fail
    await expect(
      asUser.mutation(api.communities.applications.submit, {
        answers: {question1: 'Second submission'},
      }),
    ).rejects.toThrow(/pending application/i);
  });

  it('allows pending applications for different communities', async () => {
    const t = convexTest();

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Test User',
      email: 'test-user-eqb8@test.com',
    })) as Id<'users'>;

    const organizer1Id = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Community 1',
        vettingQuestions: requiredTextQuestion('question1'),
      },
    )) as Id<'organizers'>;

    const organizer2Id = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Community 2',
        vettingQuestions: requiredTextQuestion('question1'),
      },
    )) as Id<'organizers'>;

    const asUser = t.withIdentity({subject: userId});

    // First application to community 1 should succeed
    await asUser.mutation(api.communities.applications.submit, {
      organizerId: organizer1Id,
      answers: {question1: 'Application for community 1'},
    });

    // Second application to community 2 should also succeed
    await asUser.mutation(api.communities.applications.submit, {
      organizerId: organizer2Id,
      answers: {question1: 'Application for community 2'},
    });

    // Third application to community 1 should fail (duplicate)
    await expect(
      asUser.mutation(api.communities.applications.submit, {
        organizerId: organizer1Id,
        answers: {question1: 'Another for community 1'},
      }),
    ).rejects.toThrow(/pending application/i);
  });

  it('allows resubmission after rejection', async () => {
    const t = convexTest();

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Test User',
      email: 'test-user-fbpb@test.com',
    })) as Id<'users'>;

    // Create a rejected application
    await t.mutation(api.testing.applications.seedApplication, {
      userId: userId,
      status: 'rejected',
      answers: {question1: 'Old answer'},
    });

    const asUser = t.withIdentity({subject: userId});

    // Should be able to submit new application
    const newAppId = await asUser.mutation(
      api.communities.applications.submit,
      {
        answers: {question1: 'New answer'},
      },
    );

    expect(newAppId).toBeDefined();
  });

  it('rejects unauthenticated users', async () => {
    const t = convexTest();

    await expect(
      t.mutation(api.communities.applications.submit, {
        answers: {question1: 'Answer'},
      }),
    ).rejects.toThrow('Unauthenticated');
  });

  it('validates answer string length', async () => {
    const t = convexTest();

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Test User',
      email: 'test-user-y2vn@test.com',
    })) as Id<'users'>;

    const asUser = t.withIdentity({subject: userId});

    // Create a string longer than MAX_ANSWER_STRING_LENGTH (10000)
    const longAnswer = 'x'.repeat(10001);

    await expect(
      asUser.mutation(api.communities.applications.submit, {
        answers: {question1: longAnswer},
      }),
    ).rejects.toThrow('exceeds maximum length');
  });

  it('accepts array answers', async () => {
    const t = convexTest();

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Test User',
      email: 'test-user-0mog@test.com',
    })) as Id<'users'>;

    const asUser = t.withIdentity({subject: userId});

    const applicationId = await asUser.mutation(
      api.communities.applications.submit,
      {
        answers: {
          multiSelect: ['Option A', 'Option B', 'Option C'],
          boolean: true,
          numeric: 42,
        },
      },
    );

    const app = await t.run(async (ctx) => ctx.db.get(applicationId));
    expect(app?.answers.multiSelect).toEqual([
      'Option A',
      'Option B',
      'Option C',
    ]);
    expect(app?.answers.boolean).toBe(true);
    expect(app?.answers.numeric).toBe(42);
  });

  it('validates organizer application answers against current vetting questions', async () => {
    const t = convexTest();

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Schema Matched Applicant',
      email: 'schema-matched-applicant@test.com',
    })) as Id<'users'>;
    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Typed Vetting Community',
        vettingQuestions: [
          {
            id: 'bio',
            question: 'Bio',
            type: 'long_text',
            required: true,
          },
          {
            id: 'role',
            question: 'Role',
            type: 'select',
            required: true,
            options: ['Artist', 'Fan'],
          },
          {
            id: 'interests',
            question: 'Interests',
            type: 'checkbox',
            required: true,
            options: ['Experimental', 'Ambient'],
          },
          {
            id: 'over21',
            question: 'Over 21?',
            type: 'boolean',
            required: true,
          },
        ],
      },
    )) as Id<'organizers'>;

    const asUser = t.withIdentity({subject: userId});
    const applicationId = await asUser.mutation(
      api.communities.applications.submit,
      {
        organizerId,
        answers: {
          bio: 'I help produce shows.',
          role: 'Artist',
          interests: ['Experimental'],
          over21: false,
          source: 'web',
        },
      },
    );

    const app = await t.run(async (ctx) => ctx.db.get(applicationId));
    expect(app?.answers).toMatchObject({
      bio: 'I help produce shows.',
      role: 'Artist',
      interests: ['Experimental'],
      over21: false,
      source: 'web',
    });
  });

  it('rejects organizer applications when public vetting is unavailable', async () => {
    const t = convexTest();

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Closed Community Applicant',
      email: 'closed-community-applicant@test.com',
    })) as Id<'users'>;
    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Closed Vetting Community',
        status: 'draft',
      },
    )) as Id<'organizers'>;

    const asUser = t.withIdentity({subject: userId});
    await expect(
      asUser.mutation(api.communities.applications.submit, {
        organizerId,
        answers: {'seed-default': 'Please let me in'},
      }),
    ).rejects.toThrow('Community not found');
  });

  it('rejects organizer application answers with unknown keys', async () => {
    const t = convexTest();

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Unknown Key Applicant',
      email: 'unknown-key-applicant@test.com',
    })) as Id<'users'>;
    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Strict Answer Community',
        vettingQuestions: requiredTextQuestion('known'),
      },
    )) as Id<'organizers'>;

    const asUser = t.withIdentity({subject: userId});
    await expect(
      asUser.mutation(api.communities.applications.submit, {
        organizerId,
        answers: {known: 'ok', injected: 'nope'},
      }),
    ).rejects.toThrow(/Unknown answer field.*injected/);
  });

  it('rejects empty required multi-select answers', async () => {
    const t = convexTest();

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Checkbox Applicant',
      email: 'checkbox-applicant@test.com',
    })) as Id<'users'>;
    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Checkbox Community',
        vettingQuestions: [
          {
            id: 'interests',
            question: 'Interests',
            type: 'checkbox',
            required: true,
            options: ['Experimental', 'Ambient'],
          },
        ],
      },
    )) as Id<'organizers'>;

    const asUser = t.withIdentity({subject: userId});
    await expect(
      asUser.mutation(api.communities.applications.submit, {
        organizerId,
        answers: {interests: []},
      }),
    ).rejects.toThrow(/Answer.*interests.*required/);
  });
});

describe('applications.getMyApplication', () => {
  it('returns the most recent application', async () => {
    const t = convexTest();

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Test User',
      email: 'test-user-ra18@test.com',
    })) as Id<'users'>;

    // Create multiple applications (simulating resubmissions after rejection)
    await t.mutation(api.testing.applications.seedApplication, {
      userId,
      status: 'rejected',
      answers: {q: 'Old'},
    });

    // Insert newer application
    const latestAppId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId,
        status: 'pending',
        answers: {q: 'New'},
      },
    )) as Id<'applications'>;

    const asUser = t.withIdentity({subject: userId});
    const result = await asUser.query(
      api.communities.applications.getMyApplication,
      {},
    );

    expect(result?._id).toBe(latestAppId);
    expect(result?.status).toBe('pending');
    expect(result?.answers.q).toBe('New');
  });

  it('returns null for unauthenticated user', async () => {
    const t = convexTest();

    const result = await t.query(
      api.communities.applications.getMyApplication,
      {},
    );
    expect(result).toBeNull();
  });

  it('returns null when user has no applications', async () => {
    const t = convexTest();

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Test User',
      email: 'test-user-e0s4@test.com',
    })) as Id<'users'>;

    const asUser = t.withIdentity({subject: userId});
    const result = await asUser.query(
      api.communities.applications.getMyApplication,
      {},
    );

    expect(result).toBeNull();
  });
});

describe('applications.getMyApplicationForOrganizer', () => {
  it('returns the newest organizer-specific application even with deep history', async () => {
    const t = convexTest();

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Organizer History User',
      email: 'organizer-history-user@example.com',
    })) as Id<'users'>;

    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Organizer History Community',
      },
    )) as Id<'organizers'>;

    const otherOrganizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Other History Community',
      },
    )) as Id<'organizers'>;

    const latestOrganizerApplicationId = await t.run(async (ctx) => {
      const applicationIds = await insertSeedApplicationsOnly(ctx, [
        ...Array.from({length: 105}, (_, index) => ({
          userId,
          organizerId,
          status: 'rejected' as const,
          answers: {version: index},
        })),
        {
          userId,
          organizerId,
          status: 'approved',
          answers: {version: 105},
        },
      ]);
      return applicationIds[105];
    });

    await t.mutation(api.testing.applications.seedApplication, {
      userId,
      organizerId: otherOrganizerId,
      status: 'pending',
      answers: {version: 999},
    });

    const asUser = t.withIdentity({subject: userId});
    const result = await asUser.query(
      api.communities.applications.getMyApplicationForOrganizer,
      {
        organizerId,
      },
    );

    expect(result?._id).toBe(latestOrganizerApplicationId);
    expect(result?.organizerId).toBe(organizerId);
    expect(result?.status).toBe('approved');
    expect(result?.answers.version).toBe(105);
  });
});

describe('applications.review', () => {
  let consoleLogSpy: ReturnType<typeof vi.spyOn>;
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    consoleLogSpy = vi
      .spyOn(console, 'log')
      .mockImplementation(() => undefined);
    consoleErrorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.clearAllTimers();
    consoleLogSpy.mockRestore();
    consoleErrorSpy.mockRestore();
    vi.useRealTimers();
  });

  it('approves application without changing auth email verification', async () => {
    const t = convexTest();

    const applicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Applicant',
        email: 'applicant@example.com',
        authEmailVerified: false,
      },
    )) as Id<'users'>;

    const adminId = await createRootAdmin(t);
    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Review Community',
      },
    )) as Id<'organizers'>;

    const applicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: applicantId,
        organizerId,
        status: 'pending',
        answers: {q: 'Answer'},
      },
    )) as Id<'applications'>;

    const asAdmin = t.withIdentity({subject: adminId});

    await asAdmin.mutation(api.communities.applications.review, {
      applicationId,
      status: 'approved',
    });

    const app = await t.run(async (ctx) => ctx.db.get(applicationId));
    expect(app?.status).toBe('approved');
    expect(app?.processedBy).toBe(adminId);

    const user = await t.run(async (ctx) => ctx.db.get(applicantId));
    expect(user?.authEmailVerified).toBe(false);

    const auditLogs = await t.run(async (ctx) =>
      ctx.db.query('adminAuditLogs').collect(),
    );
    expect(auditLogs.length).toBe(1);
    expect(auditLogs[0].action).toBe('application.review');
    expect(auditLogs[0].applicationId).toBe(applicationId);
  });

  it('rejects application without clearing auth email verification history', async () => {
    const t = convexTest();

    const applicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Applicant',
        email: 'applicant@example.com',
        authEmailVerified: true,
      },
    )) as Id<'users'>;

    const adminId = await createRootAdmin(t);
    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Review Community',
      },
    )) as Id<'organizers'>;

    const applicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: applicantId,
        organizerId,
        status: 'pending',
        answers: {q: 'Answer'},
      },
    )) as Id<'applications'>;

    const asAdmin = t.withIdentity({subject: adminId});

    await asAdmin.mutation(api.communities.applications.review, {
      applicationId,
      status: 'rejected',
    });

    const app = await t.run(async (ctx) => ctx.db.get(applicationId));
    expect(app?.status).toBe('rejected');

    const user = await t.run(async (ctx) => ctx.db.get(applicantId));
    expect(user?.authEmailVerified).toBe(true);
  });

  it('rejects reviewing an application outside the pending state', async () => {
    const t = convexTest();

    const adminId = await createRootAdmin(t);
    const applicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Applicant',
        email: 'applicant-gmwr@test.com',
      },
    )) as Id<'users'>;

    const approvedApplicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: applicantId,
        status: 'approved',
        answers: {},
      },
    )) as Id<'applications'>;

    const asAdmin = t.withIdentity({subject: adminId});

    await expect(
      asAdmin.mutation(api.communities.applications.review, {
        applicationId: approvedApplicationId,
        status: 'rejected',
      }),
    ).rejects.toThrow(/only pending applications/i);
  });

  it('rejects non-admin users', async () => {
    const t = convexTest();

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Regular User',
      email: 'regular-user-0kq2@test.com',
    })) as Id<'users'>;

    const applicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: userId,
        status: 'pending',
        answers: {},
      },
    )) as Id<'applications'>;

    const asUser = t.withIdentity({subject: userId});

    await expect(
      asUser.mutation(api.communities.applications.review, {
        applicationId,
        status: 'approved',
      }),
    ).rejects.toThrow('Unauthorized');
  });

  it('rejects when application not found', async () => {
    const t = convexTest();

    const adminId = await createRootAdmin(t);

    // Create and delete an application to get a valid but non-existent ID
    const tempAppId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: adminId,
        status: 'pending',
        answers: {},
      },
    )) as Id<'applications'>;
    await t.mutation(api.testing.applications.deleteApplication, {
      applicationId: tempAppId,
    });

    const asAdmin = t.withIdentity({subject: adminId});

    await expect(
      asAdmin.mutation(api.communities.applications.review, {
        applicationId: tempAppId,
        status: 'approved',
      }),
    ).rejects.toThrow('Application not found');
  });

  it('requires authentication', async () => {
    const t = convexTest();

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'User',
      email: 'user-3ot4@test.com',
    })) as Id<'users'>;

    const applicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: userId,
        status: 'pending',
        answers: {},
      },
    )) as Id<'applications'>;

    await expect(
      t.mutation(api.communities.applications.review, {
        applicationId,
        status: 'approved',
      }),
    ).rejects.toThrow('Unauthenticated');
  });

  // Regression: community admins (non-root) go through organizer-scoped
  // authorization (via access.ts). The important path here is that the review
  // still succeeds with scoped permission checks and no root_admin role.
  it('allows a community admin (non-root) to approve an application in their community', async () => {
    const t = convexTest();

    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Test Community',
        email: 'org@example.com',
      },
    )) as Id<'organizers'>;

    const communityAdminId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Community Admin',
        email: 'cadmin@example.com',
      },
    )) as Id<'users'>;
    await assignCommunityAdmin(t, communityAdminId, organizerId);

    const applicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Applicant',
        email: 'applicant@example.com',
      },
    )) as Id<'users'>;

    const applicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: applicantId,
        organizerId,
        status: 'pending',
        answers: {q: 'Answer'},
      },
    )) as Id<'applications'>;

    const asCommunityAdmin = t.withIdentity({subject: communityAdminId});

    await asCommunityAdmin.mutation(api.communities.applications.review, {
      applicationId,
      status: 'approved',
    });

    const app = await t.run(async (ctx) => ctx.db.get(applicationId));
    expect(app?.status).toBe('approved');
    expect(app?.organizerId).toBe(organizerId);
    expect(app?.processedBy).toBe(communityAdminId);

    // Audit log canary: insertAdminAuditLog also runs through RLS-wrapped ctx,
    // so a regression in the auth path would surface here too.
    const auditLogs = await t.run(async (ctx) =>
      ctx.db.query('adminAuditLogs').collect(),
    );
    expect(auditLogs.length).toBe(1);
    expect(auditLogs[0].action).toBe('application.review');
    expect(auditLogs[0].applicationId).toBe(applicationId);
  });
});

describe('applications.revoke', () => {
  it('revokes an approved application', async () => {
    const t = convexTest();

    const applicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Applicant',
        email: 'applicant-oi8m@test.com',
      },
    )) as Id<'users'>;

    const adminId = await createRootAdmin(t);

    const applicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: applicantId,
        status: 'approved',
        answers: {q: 'Answer'},
      },
    )) as Id<'applications'>;

    const asAdmin = t.withIdentity({subject: adminId});

    await asAdmin.mutation(api.communities.applications.revoke, {
      applicationId,
    });

    const app = await t.run(async (ctx) => ctx.db.get(applicationId));
    expect(app?.status).toBe('revoked');
    expect(app?.processedBy).toBe(adminId);

    const auditLogs = await t.run(async (ctx) =>
      ctx.db.query('adminAuditLogs').collect(),
    );
    expect(auditLogs.length).toBe(1);
    expect(auditLogs[0].action).toBe('application.revoke');
  });

  it('rejects non-admin users', async () => {
    const t = convexTest();

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Regular User',
      email: 'regular-user-h1y9@test.com',
    })) as Id<'users'>;

    const applicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: userId,
        status: 'approved',
        answers: {},
      },
    )) as Id<'applications'>;

    const asUser = t.withIdentity({subject: userId});

    await expect(
      asUser.mutation(api.communities.applications.revoke, {applicationId}),
    ).rejects.toThrow('Unauthorized');
  });

  it('rejects when application not found', async () => {
    const t = convexTest();

    const adminId = await createRootAdmin(t);

    const tempAppId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: adminId,
        status: 'pending',
        answers: {},
      },
    )) as Id<'applications'>;
    await t.mutation(api.testing.applications.deleteApplication, {
      applicationId: tempAppId,
    });

    const asAdmin = t.withIdentity({subject: adminId});

    await expect(
      asAdmin.mutation(api.communities.applications.revoke, {
        applicationId: tempAppId,
      }),
    ).rejects.toThrow('Application not found');
  });

  // Regression: same RLS bypass requirement as review — revoke still needs to
  // update the application and audit log through the RLS-wrapped mutation path.
  it('allows a community admin (non-root) to revoke an application in their community', async () => {
    const t = convexTest();

    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Test Community',
        email: 'org@example.com',
      },
    )) as Id<'organizers'>;

    const communityAdminId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Community Admin',
        email: 'cadmin@example.com',
      },
    )) as Id<'users'>;
    await assignCommunityAdmin(t, communityAdminId, organizerId);

    const applicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Applicant',
        email: 'applicant-qlkt@test.com',
        authEmailVerified: true,
      },
    )) as Id<'users'>;

    const applicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: applicantId,
        organizerId,
        status: 'approved',
        answers: {q: 'Answer'},
      },
    )) as Id<'applications'>;

    const asCommunityAdmin = t.withIdentity({subject: communityAdminId});

    await asCommunityAdmin.mutation(api.communities.applications.revoke, {
      applicationId,
    });

    const app = await t.run(async (ctx) => ctx.db.get(applicationId));
    expect(app?.status).toBe('revoked');
    expect(app?.organizerId).toBe(organizerId);
    expect(app?.processedBy).toBe(communityAdminId);

    const user = await t.run(async (ctx) => ctx.db.get(applicantId));
    expect(user?.authEmailVerified).toBe(true);

    // Audit log canary: insertAdminAuditLog also runs through RLS-wrapped ctx,
    // so a regression in the auth path would surface here too.
    const auditLogs = await t.run(async (ctx) =>
      ctx.db.query('adminAuditLogs').collect(),
    );
    expect(auditLogs.length).toBe(1);
    expect(auditLogs[0].action).toBe('application.revoke');
    expect(auditLogs[0].applicationId).toBe(applicationId);
  });

  it('rejects revoking an application outside the approved state', async () => {
    const t = convexTest();

    const adminId = await createRootAdmin(t);
    const applicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Applicant',
        email: 'applicant-48sr@test.com',
      },
    )) as Id<'users'>;

    const pendingApplicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: applicantId,
        status: 'pending',
        answers: {},
      },
    )) as Id<'applications'>;

    const asAdmin = t.withIdentity({subject: adminId});

    await expect(
      asAdmin.mutation(api.communities.applications.revoke, {
        applicationId: pendingApplicationId,
      }),
    ).rejects.toThrow(/only approved applications/i);
  });
});

describe('applications.reinstate', () => {
  it('reinstates a revoked application', async () => {
    const t = convexTest();

    const applicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Applicant',
        email: `applicant-reinstate-${Date.now()}@test.com`,
      },
    )) as Id<'users'>;

    const adminId = await createRootAdmin(t);

    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {name: 'Test Org'},
    )) as Id<'organizers'>;

    const applicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: applicantId,
        organizerId,
        status: 'revoked',
        answers: {q: 'Answer'},
      },
    )) as Id<'applications'>;

    const asAdmin = t.withIdentity({subject: adminId});

    const result = await asAdmin.mutation(
      api.communities.applications.reinstate,
      {applicationId},
    );

    expect(result).toBeNull();

    const app = await t.run(async (ctx) => ctx.db.get(applicationId));
    expect(app?.status).toBe('approved');
    expect(app?.processedBy).toBe(adminId);
    expect(app?.denyReason).toBeUndefined();
    expect(app?.reason).toBeUndefined();

    const auditLogs = await t.run(async (ctx) =>
      ctx.db.query('adminAuditLogs').collect(),
    );
    expect(auditLogs.length).toBe(1);
    expect(auditLogs[0].action).toBe('application.reinstate');
    expect(auditLogs[0].applicationId).toBe(applicationId);

    const isMember = await t.run(async (ctx) =>
      isCommunityMember(ctx, applicantId, organizerId),
    );
    expect(isMember).toBe(true);
  });

  it('rejects non-admin users', async () => {
    const t = convexTest();

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Regular User',
      email: `regular-user-reinstate-${Date.now()}@test.com`,
    })) as Id<'users'>;

    const applicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId,
        status: 'revoked',
        answers: {},
      },
    )) as Id<'applications'>;

    const asUser = t.withIdentity({subject: userId});

    await expect(
      asUser.mutation(api.communities.applications.reinstate, {applicationId}),
    ).rejects.toThrow('Unauthorized');
  });

  it('rejects when application not found', async () => {
    const t = convexTest();

    const adminId = await createRootAdmin(t);

    const tempAppId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: adminId,
        status: 'revoked',
        answers: {},
      },
    )) as Id<'applications'>;
    await t.mutation(api.testing.applications.deleteApplication, {
      applicationId: tempAppId,
    });

    const asAdmin = t.withIdentity({subject: adminId});

    await expect(
      asAdmin.mutation(api.communities.applications.reinstate, {
        applicationId: tempAppId,
      }),
    ).rejects.toThrow('Application not found');
  });

  it('rejects reinstating a non-revoked application', async () => {
    const t = convexTest();

    const adminId = await createRootAdmin(t);
    const applicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Applicant',
        email: `applicant-pending-reinstate-${Date.now()}@test.com`,
      },
    )) as Id<'users'>;

    const pendingApplicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: applicantId,
        status: 'pending',
        answers: {},
      },
    )) as Id<'applications'>;

    const asAdmin = t.withIdentity({subject: adminId});

    await expect(
      asAdmin.mutation(api.communities.applications.reinstate, {
        applicationId: pendingApplicationId,
      }),
    ).rejects.toThrow(/only revoked applications/i);
  });

  it('returns conflict when newer pending application exists', async () => {
    const t = convexTest();

    const adminId = await createRootAdmin(t);
    const applicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Applicant',
        email: `applicant-conflict-${Date.now()}@test.com`,
      },
    )) as Id<'users'>;

    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {name: 'Test Org'},
    )) as Id<'organizers'>;

    const revokedApplicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: applicantId,
        organizerId,
        status: 'revoked',
        answers: {q: 'Old'},
      },
    )) as Id<'applications'>;

    await t.mutation(api.testing.applications.seedApplication, {
      userId: applicantId,
      organizerId,
      status: 'pending',
      answers: {q: 'New'},
    });

    const asAdmin = t.withIdentity({subject: adminId});

    const result = await asAdmin.mutation(
      api.communities.applications.reinstate,
      {applicationId: revokedApplicationId},
    );

    expect(result).toEqual({
      conflict: 'newer_application',
      newerStatus: 'pending',
    });

    const app = await t.run(async (ctx) => ctx.db.get(revokedApplicationId));
    expect(app?.status).toBe('revoked');
  });

  it('force reinstates even with newer pending application', async () => {
    const t = convexTest();

    const adminId = await createRootAdmin(t);
    const applicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Applicant',
        email: `applicant-force-${Date.now()}@test.com`,
      },
    )) as Id<'users'>;

    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {name: 'Test Org'},
    )) as Id<'organizers'>;

    const revokedApplicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: applicantId,
        organizerId,
        status: 'revoked',
        answers: {q: 'Old'},
      },
    )) as Id<'applications'>;

    await t.mutation(api.testing.applications.seedApplication, {
      userId: applicantId,
      organizerId,
      status: 'pending',
      answers: {q: 'New'},
    });

    const asAdmin = t.withIdentity({subject: adminId});

    const result = await asAdmin.mutation(
      api.communities.applications.reinstate,
      {applicationId: revokedApplicationId, force: true},
    );

    expect(result).toBeNull();

    const app = await t.run(async (ctx) => ctx.db.get(revokedApplicationId));
    expect(app?.status).toBe('approved');
  });

  it('allows community admin to reinstate in their community', async () => {
    const t = convexTest();

    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Test Community',
        email: 'org@example.com',
      },
    )) as Id<'organizers'>;

    const communityAdminId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Community Admin',
        email: `cadmin-reinstate-${Date.now()}@example.com`,
      },
    )) as Id<'users'>;
    await assignCommunityAdmin(t, communityAdminId, organizerId);

    const applicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Applicant',
        email: `applicant-cadmin-reinstate-${Date.now()}@test.com`,
      },
    )) as Id<'users'>;

    const applicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: applicantId,
        organizerId,
        status: 'revoked',
        answers: {q: 'Answer'},
      },
    )) as Id<'applications'>;

    const asCommunityAdmin = t.withIdentity({subject: communityAdminId});

    await asCommunityAdmin.mutation(api.communities.applications.reinstate, {
      applicationId,
    });

    const app = await t.run(async (ctx) => ctx.db.get(applicationId));
    expect(app?.status).toBe('approved');
    expect(app?.organizerId).toBe(organizerId);
    expect(app?.processedBy).toBe(communityAdminId);

    const auditLogs = await t.run(async (ctx) =>
      ctx.db.query('adminAuditLogs').collect(),
    );
    expect(auditLogs.length).toBe(1);
    expect(auditLogs[0].action).toBe('application.reinstate');
    expect(auditLogs[0].applicationId).toBe(applicationId);
  });
});

describe('applications.list', () => {
  const DEFAULT_PAGE = {cursor: null, numItems: 50};

  it('lists all applications for admin', async () => {
    const t = convexTest();

    const adminId = await createRootAdmin(t);

    const user1Id = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'User 1',
      email: 'user1@example.com',
    })) as Id<'users'>;

    const user2Id = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'User 2',
      email: 'user2@example.com',
    })) as Id<'users'>;

    await t.mutation(api.testing.applications.seedApplication, {
      userId: user1Id,
      status: 'pending',
      answers: {q: 'A1'},
    });
    await t.mutation(api.testing.applications.seedApplication, {
      userId: user2Id,
      status: 'approved',
      answers: {q: 'A2'},
    });

    const asAdmin = t.withIdentity({subject: adminId});
    const {page: results} = await asAdmin.query(
      api.communities.applications.list,
      {paginationOpts: DEFAULT_PAGE},
    );

    expect(results.length).toBe(2);
    // Should have user data joined
    expect(results.some((a) => a.user?.name === 'User 1')).toBe(true);
    expect(results.some((a) => a.user?.name === 'User 2')).toBe(true);
  });

  it('filters by status', async () => {
    const t = convexTest();

    const adminId = await createRootAdmin(t);

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'User',
      email: 'user-m0ot@test.com',
    })) as Id<'users'>;

    await t.mutation(api.testing.applications.seedApplication, {
      userId: userId,
      status: 'pending',
      answers: {},
    });
    await t.mutation(api.testing.applications.seedApplication, {
      userId: userId,
      status: 'approved',
      answers: {},
    });
    await t.mutation(api.testing.applications.seedApplication, {
      userId: userId,
      status: 'rejected',
      answers: {},
    });

    const asAdmin = t.withIdentity({subject: adminId});

    const {page: pending} = await asAdmin.query(
      api.communities.applications.list,
      {
        paginationOpts: DEFAULT_PAGE,
        status: 'pending',
      },
    );
    expect(pending.length).toBe(1);
    expect(pending[0].status).toBe('pending');

    const {page: approved} = await asAdmin.query(
      api.communities.applications.list,
      {
        paginationOpts: DEFAULT_PAGE,
        status: 'approved',
      },
    );
    expect(approved.length).toBe(1);
    expect(approved[0].status).toBe('approved');
  });

  it('returns empty for non-admin', async () => {
    const t = convexTest();

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Regular User',
      email: 'regular-user-thpu@test.com',
    })) as Id<'users'>;

    await t.mutation(api.testing.applications.seedApplication, {
      userId: userId,
      status: 'pending',
      answers: {},
    });

    const asUser = t.withIdentity({subject: userId});
    const results = await asUser.query(api.communities.applications.list, {
      paginationOpts: DEFAULT_PAGE,
    });

    expect(results.page).toEqual([]);
    expect(results.isDone).toBe(true);
  });

  it('returns empty for unauthenticated user', async () => {
    const t = convexTest();

    const results = await t.query(api.communities.applications.list, {
      paginationOpts: DEFAULT_PAGE,
    });
    expect(results.page).toEqual([]);
    expect(results.isDone).toBe(true);
  });

  it('joins processor data when present', async () => {
    const t = convexTest();

    const adminId = await createRootAdmin(t);

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'User',
      email: 'user-amjj@test.com',
    })) as Id<'users'>;

    await t.mutation(api.testing.applications.seedApplication, {
      userId: userId,
      status: 'approved',
      answers: {},
      processedBy: adminId,
    });

    const asAdmin = t.withIdentity({subject: adminId});
    const {page: results} = await asAdmin.query(
      api.communities.applications.list,
      {paginationOpts: DEFAULT_PAGE},
    );

    expect(results[0].processor?.name).toBe('Admin');
  });

  it('joins organizer data when present', async () => {
    const t = convexTest();

    const adminId = await createRootAdmin(t);

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'User',
      email: 'user-whtw@test.com',
    })) as Id<'users'>;

    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Test Org',
        email: 'org@example.com',
      },
    )) as Id<'organizers'>;

    await t.mutation(api.testing.applications.seedApplication, {
      userId: userId,
      organizerId,
      status: 'pending',
      answers: {},
    });

    const asAdmin = t.withIdentity({subject: adminId});
    const {page: results} = await asAdmin.query(
      api.communities.applications.list,
      {paginationOpts: DEFAULT_PAGE},
    );

    expect(results[0].organizer?.name).toBe('Test Org');
    expect(results[0].organizer?.email).toBe('org@example.com');
  });

  it('filters by organizerId for root admin', async () => {
    const t = convexTest();

    const adminId = await createRootAdmin(t);

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'User',
      email: 'user-gdtb@test.com',
    })) as Id<'users'>;

    const org1Id = (await t.mutation(api.testing.communities.seedOrganizer, {
      name: 'Org 1',
    })) as Id<'organizers'>;

    const org2Id = (await t.mutation(api.testing.communities.seedOrganizer, {
      name: 'Org 2',
    })) as Id<'organizers'>;

    await t.mutation(api.testing.applications.seedApplication, {
      userId: userId,
      status: 'pending',
      organizerId: org1Id,
      answers: {q: 'Org1 App'},
    });
    await t.mutation(api.testing.applications.seedApplication, {
      userId: userId,
      status: 'pending',
      organizerId: org2Id,
      answers: {q: 'Org2 App'},
    });

    const asAdmin = t.withIdentity({subject: adminId});

    const {page: org1Results} = await asAdmin.query(
      api.communities.applications.list,
      {
        paginationOpts: DEFAULT_PAGE,
        organizerId: org1Id,
      },
    );
    expect(org1Results.length).toBe(1);
    expect(org1Results[0].organizerId).toBe(org1Id);

    const {page: org2Results} = await asAdmin.query(
      api.communities.applications.list,
      {
        paginationOpts: DEFAULT_PAGE,
        organizerId: org2Id,
      },
    );
    expect(org2Results.length).toBe(1);
    expect(org2Results[0].organizerId).toBe(org2Id);
  });

  it('filters by organizerId and status for root admin', async () => {
    const t = convexTest();

    const adminId = await createRootAdmin(t);

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'User',
      email: 'user-z4xx@test.com',
    })) as Id<'users'>;

    const orgId = (await t.mutation(api.testing.communities.seedOrganizer, {
      name: 'Org',
    })) as Id<'organizers'>;

    await t.mutation(api.testing.applications.seedApplication, {
      userId: userId,
      status: 'pending',
      organizerId: orgId,
      answers: {},
    });
    await t.mutation(api.testing.applications.seedApplication, {
      userId: userId,
      status: 'approved',
      organizerId: orgId,
      answers: {},
    });

    const asAdmin = t.withIdentity({subject: adminId});

    const {page: pending} = await asAdmin.query(
      api.communities.applications.list,
      {
        paginationOpts: DEFAULT_PAGE,
        organizerId: orgId,
        status: 'pending',
      },
    );
    expect(pending.length).toBe(1);
    expect(pending[0].status).toBe('pending');

    const {page: approved} = await asAdmin.query(
      api.communities.applications.list,
      {
        paginationOpts: DEFAULT_PAGE,
        organizerId: orgId,
        status: 'approved',
      },
    );
    expect(approved.length).toBe(1);
    expect(approved[0].status).toBe('approved');
  });

  it('community admin: filters by organizerId they manage', async () => {
    const t = convexTest();

    const communityAdminId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Community Admin',
        email: 'community-admin-thut@test.com',
      },
    )) as Id<'users'>;

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'User',
      email: 'user-j8dn@test.com',
    })) as Id<'users'>;

    const org1Id = (await t.mutation(api.testing.communities.seedOrganizer, {
      name: 'Org 1',
    })) as Id<'organizers'>;

    const org2Id = (await t.mutation(api.testing.communities.seedOrganizer, {
      name: 'Org 2',
    })) as Id<'organizers'>;

    // Make communityAdminId an admin of both orgs
    await assignCommunityAdmin(t, communityAdminId, org1Id);
    await assignCommunityAdmin(t, communityAdminId, org2Id);

    await t.mutation(api.testing.applications.seedApplication, {
      userId: userId,
      status: 'pending',
      organizerId: org1Id,
      answers: {},
    });
    await t.mutation(api.testing.applications.seedApplication, {
      userId: userId,
      status: 'pending',
      organizerId: org2Id,
      answers: {},
    });

    const asCommunityAdmin = t.withIdentity({subject: communityAdminId});

    const {page: org1Results} = await asCommunityAdmin.query(
      api.communities.applications.list,
      {
        paginationOpts: DEFAULT_PAGE,
        organizerId: org1Id,
      },
    );
    expect(org1Results.length).toBe(1);
    expect(org1Results[0].organizerId).toBe(org1Id);
  });

  it('community admin: returns empty for organizerId they do not manage', async () => {
    const t = convexTest();

    const communityAdminId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Community Admin',
        email: 'community-admin-by8f@test.com',
      },
    )) as Id<'users'>;

    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'User',
      email: 'user-jnvz@test.com',
    })) as Id<'users'>;

    const managedOrgId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Managed Org',
      },
    )) as Id<'organizers'>;

    const otherOrgId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Other Org',
      },
    )) as Id<'organizers'>;

    await assignCommunityAdmin(t, communityAdminId, managedOrgId);

    await t.mutation(api.testing.applications.seedApplication, {
      userId: userId,
      status: 'pending',
      organizerId: otherOrgId,
      answers: {},
    });

    const asCommunityAdmin = t.withIdentity({subject: communityAdminId});

    const results = await asCommunityAdmin.query(
      api.communities.applications.list,
      {
        paginationOpts: DEFAULT_PAGE,
        organizerId: otherOrgId,
      },
    );
    expect(results.page).toEqual([]);
    expect(results.isDone).toBe(true);
  });

  it('paginates history newest-first with excludeStatus without dropping rejected or revoked apps past 500 approved rows', async () => {
    const t = convexTest();
    const adminId = await createRootAdmin(t);
    const orgId = (await t.mutation(api.testing.communities.seedOrganizer, {
      name: 'Large History Org',
    })) as Id<'organizers'>;
    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Applicant',
      email: 'large-history@test.com',
    })) as Id<'users'>;

    // Seed 505 approved apps (exceeding the former silent .take(500) cap),
    // plus a pending app (must be excluded by excludeStatus: 'pending') and a
    // newer revoked app (must surface at the top of page 1).
    await t.run(async (ctx) => {
      await insertSeedApplicationsOnly(ctx, [
        ...Array.from({length: 505}, (_, index) => ({
          userId,
          organizerId: orgId,
          status: 'approved' as const,
          answers: {index},
        })),
        {
          userId,
          organizerId: orgId,
          status: 'pending' as const,
          answers: {},
        },
        {
          userId,
          organizerId: orgId,
          status: 'revoked' as const,
          answers: {},
        },
      ]);
    });

    const asAdmin = t.withIdentity({subject: adminId});
    const collected: Array<{status: string}> = [];
    let cursor: string | null = null;
    let pages = 0;
    while (true) {
      const result: {
        page: Array<{status: string}>;
        isDone: boolean;
        continueCursor: string;
      } = await asAdmin.query(api.communities.applications.list, {
        paginationOpts: {cursor, numItems: 200},
        organizerId: orgId,
        excludeStatus: 'pending',
      });
      collected.push(...result.page);
      pages += 1;
      if (result.isDone) break;
      cursor = result.continueCursor;
    }

    expect(pages).toBe(3);
    expect(collected).toHaveLength(506);
    expect(collected[0]?.status).toBe('revoked');
    expect(collected.some((row) => row.status === 'pending')).toBe(false);
  });
});

describe('applications.search', () => {
  it('finds an applicant across 250 applications by name, email, or mid-string substring without paging', async () => {
    const t = convexTest();
    const orgId = (await t.mutation(api.testing.communities.seedOrganizer, {
      name: 'Searchable Community',
    })) as Id<'organizers'>;
    const otherOrgId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {name: 'Other Community'},
    )) as Id<'organizers'>;
    const communityAdminId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {name: 'Community Admin', email: 'search-admin@test.com'},
    )) as Id<'users'>;
    await assignCommunityAdmin(t, communityAdminId, orgId);

    // Seed an older target applicant first so they sit far past page 1 (25).
    const targetUserId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Zelda Vanguard',
        email: 'zelda@unique-domain.example',
      },
    )) as Id<'users'>;
    const otherOrgUserId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Zelda OtherOrg',
        email: 'zelda-other@unique-domain.example',
      },
    )) as Id<'users'>;

    await t.run(async (ctx) => {
      const fillerUserIds = await insertSeedUsers(
        ctx,
        Array.from({length: 250}, (_, index) => ({
          name: `Applicant ${index}`,
          email: `applicant-${index}@filler.test`,
        })),
      );
      await insertSeedApplicationsOnly(ctx, [
        {
          userId: targetUserId,
          organizerId: orgId,
          status: 'approved',
          answers: {},
        },
        {
          userId: otherOrgUserId,
          organizerId: otherOrgId,
          status: 'approved',
          answers: {},
        },
        ...fillerUserIds.map((fillerUserId) => ({
          userId: fillerUserId,
          organizerId: orgId,
          status: 'approved' as const,
          answers: {},
        })),
        // Also seed a pending application for Zelda to verify tab filtering.
        {
          userId: targetUserId,
          organizerId: orgId,
          status: 'pending',
          answers: {},
        },
      ]);
    });

    const asCommunityAdmin = t.withIdentity({subject: communityAdminId});

    // Exact email lookup in history tab reaches past all 250 newer rows.
    const byEmail = await asCommunityAdmin.query(
      api.communities.applications.search,
      {
        searchTerm: 'zelda@unique-domain.example',
        organizerId: orgId,
        excludeStatus: 'pending',
      },
    );
    expect(byEmail.searchCapped).toBe(false);
    expect(byEmail.results).toHaveLength(1);
    expect(byEmail.results[0]?.status).toBe('approved');
    expect(byEmail.results[0]?.user?.name).toBe('Zelda Vanguard');

    // Mid-string substring (domain suffix) falls back to exact scan <= 500 apps
    // and never leaks applications from otherOrgId.
    const byDomain = await asCommunityAdmin.query(
      api.communities.applications.search,
      {
        searchTerm: '@unique-domain.example',
        organizerId: orgId,
        excludeStatus: 'pending',
      },
    );
    expect(byDomain.searchCapped).toBe(false);
    expect(byDomain.results).toHaveLength(1);
    expect(byDomain.results[0]?.user?.email).toBe(
      'zelda@unique-domain.example',
    );

    // Pending tab search returns only the pending row.
    const pendingSearch = await asCommunityAdmin.query(
      api.communities.applications.search,
      {
        searchTerm: 'Zelda',
        organizerId: orgId,
        status: 'pending',
      },
    );
    expect(pendingSearch.searchCapped).toBe(false);
    expect(pendingSearch.results).toHaveLength(1);
    expect(pendingSearch.results[0]?.status).toBe('pending');
  });

  it('sets searchCapped when matching applications exceed the requested limit', async () => {
    const t = convexTest();
    const adminId = await createRootAdmin(t);
    const orgId = (await t.mutation(api.testing.communities.seedOrganizer, {
      name: 'Capped Limit Community',
    })) as Id<'organizers'>;

    await t.run(async (ctx) => {
      const userIds = await insertSeedUsers(
        ctx,
        Array.from({length: 15}, (_, index) => ({
          name: `Applicant ${index}`,
          email: `applicant-${index}@limit.test`,
        })),
      );
      await insertSeedApplicationsOnly(
        ctx,
        userIds.map((userId) => ({
          userId,
          organizerId: orgId,
          status: 'approved' as const,
          answers: {},
        })),
      );
    });

    const capped = await t
      .withIdentity({subject: adminId})
      .query(api.communities.applications.search, {
        searchTerm: 'Applicant',
        organizerId: orgId,
        excludeStatus: 'pending',
        limit: 10,
      });
    expect(capped.results).toHaveLength(10);
    expect(capped.searchCapped).toBe(true);
  });

  it('prevents a community admin from searching an unmanaged community', async () => {
    const t = convexTest();
    const orgId = (await t.mutation(api.testing.communities.seedOrganizer, {
      name: 'Managed Search Org',
    })) as Id<'organizers'>;
    const otherOrgId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {name: 'Unmanaged Search Org'},
    )) as Id<'organizers'>;
    const communityAdminId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {name: 'Scoped Admin', email: 'scoped-search-admin@test.com'},
    )) as Id<'users'>;
    await assignCommunityAdmin(t, communityAdminId, orgId);

    const otherOrgUserId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {name: 'Zelda OtherOrg', email: 'zelda-unmanaged@example.com'},
    )) as Id<'users'>;
    await t.run(async (ctx) => {
      await insertSeedApplicationsOnly(ctx, [
        {
          userId: otherOrgUserId,
          organizerId: otherOrgId,
          status: 'approved',
          answers: {},
        },
      ]);
    });

    const unauthorized = await t
      .withIdentity({subject: communityAdminId})
      .query(api.communities.applications.search, {
        searchTerm: 'Zelda',
        organizerId: otherOrgId,
        excludeStatus: 'pending',
      });
    expect(unauthorized).toEqual({results: [], searchCapped: false});
  });

  it('finds every substring match in name or email when a tab has 500 or fewer applications', async () => {
    const t = convexTest();
    const adminId = await createRootAdmin(t);
    const orgId = (await t.mutation(api.testing.communities.seedOrganizer, {
      name: 'Substring Search Community',
    })) as Id<'organizers'>;

    await t.run(async (ctx) => {
      const [annId, joannaId, hannahId, bobId] = await insertSeedUsers(ctx, [
        {name: 'Ann Lee', email: 'lee@x.test'},
        {name: 'Joanna Cruz', email: 'cruz@x.test'},
        {name: 'H. Park', email: 'hannah@x.test'},
        {name: 'Bob Other', email: 'bob@x.test'},
      ]);
      await insertSeedApplicationsOnly(ctx, [
        {userId: annId!, organizerId: orgId, status: 'pending', answers: {}},
        {userId: joannaId!, organizerId: orgId, status: 'pending', answers: {}},
        {userId: hannahId!, organizerId: orgId, status: 'pending', answers: {}},
        {userId: bobId!, organizerId: orgId, status: 'pending', answers: {}},
      ]);
    });

    const asAdmin = t.withIdentity({subject: adminId});
    const result = await asAdmin.query(api.communities.applications.search, {
      searchTerm: 'ann',
      organizerId: orgId,
      status: 'pending',
    });

    expect(result.searchCapped).toBe(false);
    expect(result.results.map((row) => row.user?.email).sort()).toEqual([
      'cruz@x.test',
      'hannah@x.test',
      'lee@x.test',
    ]);
  });

  it('flags searchCapped when a tab exceeds 500 applications and indexed search could miss substring matches', async () => {
    const t = convexTest();
    const adminId = await createRootAdmin(t);
    const orgId = (await t.mutation(api.testing.communities.seedOrganizer, {
      name: 'Large Tab Search Community',
    })) as Id<'organizers'>;

    await t.run(async (ctx) => {
      const [smithId, ...fillerIds] = await insertSeedUsers(ctx, [
        {name: 'Jordan S.', email: 'jsmith@x.test'},
        ...Array.from({length: 520}, (_, index) => ({
          name: `Member ${index}`,
          email: `member-${index}@filler.test`,
        })),
      ]);
      await insertSeedApplicationsOnly(ctx, [
        {
          userId: smithId!,
          organizerId: orgId,
          status: 'approved',
          answers: {},
        },
        ...fillerIds.map((userId) => ({
          userId,
          organizerId: orgId,
          status: 'approved' as const,
          answers: {},
        })),
      ]);
    });

    const asAdmin = t.withIdentity({subject: adminId});

    // Mid-string substring cannot be exhaustively checked past 500 rows -> must warn loudly.
    const midString = await asAdmin.query(api.communities.applications.search, {
      searchTerm: 'smith',
      organizerId: orgId,
      excludeStatus: 'pending',
    });
    expect(midString.searchCapped).toBe(true);

    // Email prefix still locates jsmith@x.test past 500 rows.
    const byPrefix = await asAdmin.query(api.communities.applications.search, {
      searchTerm: 'jsmith',
      organizerId: orgId,
      excludeStatus: 'pending',
    });
    expect(byPrefix.results.map((row) => row.user?.email)).toEqual([
      'jsmith@x.test',
    ]);
    expect(byPrefix.searchCapped).toBe(true);
  });
});

describe('applications — denyReason and reason fields', () => {
  let consoleLogSpy: ReturnType<typeof vi.spyOn>;
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    consoleLogSpy = vi
      .spyOn(console, 'log')
      .mockImplementation(() => undefined);
    consoleErrorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.clearAllTimers();
    consoleLogSpy.mockRestore();
    consoleErrorSpy.mockRestore();
    vi.useRealTimers();
  });

  it('review: stores denyReason on application when rejecting', async () => {
    const t = convexTest();

    const applicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Applicant',
        email: 'applicant@example.com',
      },
    )) as Id<'users'>;

    const adminId = await createRootAdmin(t);

    const applicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: applicantId,
        status: 'pending',
        answers: {q: 'Answer'},
      },
    )) as Id<'applications'>;

    const asAdmin = t.withIdentity({subject: adminId});

    await asAdmin.mutation(api.communities.applications.review, {
      applicationId,
      status: 'rejected',
      denyReason: 'Not enough detail in answers.',
    });

    const app = await t.run(async (ctx) => ctx.db.get(applicationId));
    expect(app?.status).toBe('rejected');
    expect(app?.denyReason).toBe('Not enough detail in answers.');
    // Backward-compatible mirror for existing reads.
    expect(app?.reason).toBe('Not enough detail in answers.');
  });

  it('review: accepts legacy reason argument and maps it to denyReason', async () => {
    const t = convexTest();

    const applicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Applicant',
        email: 'applicant@example.com',
      },
    )) as Id<'users'>;

    const adminId = await createRootAdmin(t);

    const applicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: applicantId,
        status: 'pending',
        answers: {q: 'Answer'},
      },
    )) as Id<'applications'>;

    const asAdmin = t.withIdentity({subject: adminId});

    await asAdmin.mutation(api.communities.applications.review, {
      applicationId,
      status: 'rejected',
      reason: 'Legacy reason from older client.',
    });

    const app = await t.run(async (ctx) => ctx.db.get(applicationId));
    expect(app?.status).toBe('rejected');
    expect(app?.denyReason).toBe('Legacy reason from older client.');
    expect(app?.reason).toBe('Legacy reason from older client.');
  });

  it('revoke: stores reason on application', async () => {
    const t = convexTest();

    const applicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Applicant',
        email: 'applicant-vbvx@test.com',
      },
    )) as Id<'users'>;

    const adminId = await createRootAdmin(t);

    const applicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: applicantId,
        status: 'approved',
        answers: {q: 'Answer'},
      },
    )) as Id<'applications'>;

    const asAdmin = t.withIdentity({subject: adminId});

    await asAdmin.mutation(api.communities.applications.revoke, {
      applicationId,
      reason: 'Violated community guidelines.',
    });

    const app = await t.run(async (ctx) => ctx.db.get(applicationId));
    expect(app?.status).toBe('revoked');
    expect(app?.reason).toBe('Violated community guidelines.');
  });

  it('review: validates denyReason exceeding 500 characters throws ConvexError', async () => {
    const t = convexTest();

    const applicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Applicant',
        email: 'a@example.com',
      },
    )) as Id<'users'>;

    const adminId = await createRootAdmin(t);

    const applicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: applicantId,
        status: 'pending',
        answers: {},
      },
    )) as Id<'applications'>;

    const asAdmin = t.withIdentity({subject: adminId});
    const longReason = 'x'.repeat(501);

    await expect(
      asAdmin.mutation(api.communities.applications.review, {
        applicationId,
        status: 'rejected',
        denyReason: longReason,
      }),
    ).rejects.toThrow('exceeds maximum length');
  });

  it('revoke: validates reason exceeding 500 characters throws ConvexError', async () => {
    const t = convexTest();

    const applicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Applicant',
        email: 'applicant-bc7h@test.com',
      },
    )) as Id<'users'>;

    const adminId = await createRootAdmin(t);

    const applicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: applicantId,
        status: 'approved',
        answers: {},
      },
    )) as Id<'applications'>;

    const asAdmin = t.withIdentity({subject: adminId});
    const longReason = 'y'.repeat(501);

    await expect(
      asAdmin.mutation(api.communities.applications.revoke, {
        applicationId,
        reason: longReason,
      }),
    ).rejects.toThrow('exceeds maximum length');
  });

  it('review: denyReason is captured in audit log', async () => {
    const t = convexTest();

    const applicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Applicant',
        email: 'applicant@example.com',
      },
    )) as Id<'users'>;

    const adminId = await createRootAdmin(t);

    const applicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: applicantId,
        status: 'pending',
        answers: {},
      },
    )) as Id<'applications'>;

    const asAdmin = t.withIdentity({subject: adminId});

    await asAdmin.mutation(api.communities.applications.review, {
      applicationId,
      status: 'rejected',
      denyReason: 'Audit log test reason.',
    });

    const auditLogs = await t.run(async (ctx) =>
      ctx.db.query('adminAuditLogs').collect(),
    );
    expect(auditLogs.length).toBe(1);
    expect(auditLogs[0].reason).toBe('Audit log test reason.');
  });

  it('revoke: reason is captured in audit log', async () => {
    const t = convexTest();

    const applicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Applicant',
        email: 'applicant-9zp9@test.com',
      },
    )) as Id<'users'>;

    const adminId = await createRootAdmin(t);

    const applicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: applicantId,
        status: 'approved',
        answers: {},
      },
    )) as Id<'applications'>;

    const asAdmin = t.withIdentity({subject: adminId});

    await asAdmin.mutation(api.communities.applications.revoke, {
      applicationId,
      reason: 'Revoke audit log reason.',
    });

    const auditLogs = await t.run(async (ctx) =>
      ctx.db.query('adminAuditLogs').collect(),
    );
    expect(auditLogs.length).toBe(1);
    expect(auditLogs[0].reason).toBe('Revoke audit log reason.');
  });
});

describe('applications.list security', () => {
  it('does not expose emailChangeToken in user or processor fields', async () => {
    const t = convexTest();

    const adminId = await createRootAdmin(
      t,
      'Root Admin',
      'root-admin@example.com',
    );

    const applicantId = await t.mutation(
      api.testing.users.seedUserWithLegacyEmailChange,
      {
        name: 'Applicant With Token',
        email: 'applicant-token@example.com',
        emailChangeToken: 'secret-applicant-token',
        emailChangeTokenExpiry: Date.now() + 3600000,
      },
    );

    const processorId = await t.mutation(
      api.testing.users.seedUserWithLegacyEmailChange,
      {
        name: 'Processor With Token',
        email: 'processor-token@example.com',
        emailChangeToken: 'secret-processor-token',
        emailChangeTokenExpiry: Date.now() + 3600000,
      },
    );
    await t.mutation(api.testing.users.setRootAdminStatus, {
      userId: processorId,
      isRootAdmin: true,
    });

    await t.mutation(api.testing.applications.seedApplication, {
      userId: applicantId,
      status: 'approved',
      answers: {question: 'answer'},
      processedBy: processorId,
    });

    const asAdmin = t.withIdentity({subject: adminId});
    const {page: apps} = await asAdmin.query(
      api.communities.applications.list,
      {
        paginationOpts: {cursor: null, numItems: 50},
        status: 'approved',
      },
    );

    expect(apps.length).toBeGreaterThan(0);
    for (const app of apps) {
      expect(app.user).toBeDefined();
      expect(
        (app.user as Record<string, unknown>).emailChangeToken,
      ).toBeUndefined();
      expect(
        (app.user as Record<string, unknown>).emailChangeTokenExpiry,
      ).toBeUndefined();

      expect(app.processor).toBeDefined();
      expect(
        (app.processor as Record<string, unknown>).emailChangeToken,
      ).toBeUndefined();
      expect(
        (app.processor as Record<string, unknown>).emailChangeTokenExpiry,
      ).toBeUndefined();
    }
  });
});

describe('applications.getMyApplications', () => {
  it('returns empty array for unauthenticated user', async () => {
    const t = convexTest();
    const result = await t.query(
      api.communities.applications.getMyApplications,
      {},
    );
    expect(result).toEqual([]);
  });

  it('returns empty array when user has no applications', async () => {
    const t = convexTest();
    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'New User',
      email: 'new@example.com',
    })) as Id<'users'>;
    const asUser = t.withIdentity({subject: userId});
    const result = await asUser.query(
      api.communities.applications.getMyApplications,
      {},
    );
    expect(result).toEqual([]);
  });

  it('returns applications with organizer name enrichment', async () => {
    const t = convexTest();
    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Test User',
      email: 'test@example.com',
    })) as Id<'users'>;
    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Recoherence',
        vettingQuestions: requiredTextQuestion('referral'),
      },
    )) as Id<'organizers'>;
    const asUser = t.withIdentity({subject: userId});
    await asUser.mutation(api.communities.applications.submit, {
      organizerId,
      answers: {referral: 'Friend'},
    });

    const result = await asUser.query(
      api.communities.applications.getMyApplications,
      {},
    );
    expect(result).toHaveLength(1);
    expect(result[0].organizerName).toBe('Recoherence');
    expect(result[0].status).toBe('pending');
    expect(result[0].organizerId).toBe(organizerId);
    expect(result[0].organizerStatus).toBe('published');
  });

  it('includes rejection reason when present', async () => {
    const t = convexTest();
    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Test User',
      email: 'test@example.com',
    })) as Id<'users'>;
    const _organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Strict Community',
      },
    )) as Id<'organizers'>;

    await t.mutation(api.testing.applications.seedApplication, {
      userId: userId,
      status: 'rejected',
      answers: {},
      reason: 'Incomplete application',
    });

    const asUser = t.withIdentity({subject: userId});
    const result = await asUser.query(
      api.communities.applications.getMyApplications,
      {},
    );
    expect(result).toHaveLength(1);
    expect(result[0].status).toBe('rejected');
    expect(result[0].reason).toBe('Incomplete application');
  });

  it('handles platform-level applications (no organizerId)', async () => {
    const t = convexTest();
    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Test User',
      email: 'test@example.com',
    })) as Id<'users'>;

    await t.mutation(api.testing.applications.seedApplication, {
      userId: userId,
      status: 'pending',
      answers: {referral: 'Web search'},
    });

    const asUser = t.withIdentity({subject: userId});
    const result = await asUser.query(
      api.communities.applications.getMyApplications,
      {},
    );
    expect(result).toHaveLength(1);
    expect(result[0].organizerId).toBeUndefined();
    expect(result[0].organizerName).toBe('Unknown Community');
    expect(result[0].organizerStatus).toBeUndefined();
  });

  it('BRA-398: newer pending application appears before older rejected (creationTime desc)', async () => {
    const t = convexTest();
    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Sort Test User',
      email: `sort-test-${Date.now()}@example.com`,
    })) as Id<'users'>;
    const org1 = (await t.mutation(api.testing.communities.seedOrganizer, {
      name: 'Sort Org A',
    })) as Id<'organizers'>;
    const org2 = (await t.mutation(api.testing.communities.seedOrganizer, {
      name: 'Sort Org B',
    })) as Id<'organizers'>;

    // Seed rejected first (older), then pending (newer)
    await t.mutation(api.testing.applications.seedApplication, {
      userId,
      status: 'rejected',
      organizerId: org1,
      answers: {},
    });
    await t.mutation(api.testing.applications.seedApplication, {
      userId,
      status: 'pending',
      organizerId: org2,
      answers: {},
    });

    const asUser = t.withIdentity({subject: userId});
    const result = await asUser.query(
      api.communities.applications.getMyApplications,
      {},
    );

    expect(result).toHaveLength(2);
    // Pending was inserted last, so it has a higher _creationTime
    expect(result[0].status).toBe('pending');
    expect(result[0].organizerName).toBe('Sort Org B');
    expect(result[1].status).toBe('rejected');
    expect(result[1].organizerName).toBe('Sort Org A');
    expect(result[0]._creationTime).toBeGreaterThanOrEqual(
      result[1]._creationTime,
    );
  });
});

describe('applications.submit — vetting notifications', () => {
  async function setupNotificationData() {
    const t = convexTest();
    const adminUserId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Admin User',
        email: 'admin@notify-test.com',
      },
    )) as Id<'users'>;
    const digestAdminId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Digest Admin',
        email: 'digest@notify-test.com',
      },
    )) as Id<'users'>;
    const orgId = (await t.mutation(api.testing.communities.seedOrganizer, {
      name: 'Notify Community',
      vettingQuestions: requiredTextQuestion('q1'),
    })) as Id<'organizers'>;
    // Grant both users community admin
    await assignCommunityAdmin(t, adminUserId, orgId);
    await assignCommunityAdmin(t, digestAdminId, orgId);
    // Set immediate mode for adminUserId
    await t.mutation(api.testing.admin.seedAdminNotificationPreference, {
      userId: adminUserId,
      organizerId: orgId,
      mode: 'all',
      digestHour: 9,
    });
    // Set digest mode for digestAdminId (should NOT get immediate email)
    await t.mutation(api.testing.admin.seedAdminNotificationPreference, {
      userId: digestAdminId,
      organizerId: orgId,
      mode: 'digest',
      digestHour: 9,
    });
    const applicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Applicant',
        email: 'app@test.com',
      },
    )) as Id<'users'>;
    return {t, adminUserId, digestAdminId, orgId, applicantId};
  }

  it('sends immediate email to root admin with mode=all on submit', async () => {
    const {t, orgId, applicantId} = await setupNotificationData();
    const rootAdminId = await createRootAdmin(
      t,
      'Root Notification Admin',
      'root-notify@test.com',
    );
    await t.mutation(api.testing.admin.seedAdminNotificationPreference, {
      userId: rootAdminId,
      organizerId: orgId,
      mode: 'all',
      digestHour: 9,
    });
    const asApplicant = t.withIdentity({subject: applicantId});

    const applicationId = await asApplicant.mutation(
      api.communities.applications.submit,
      {
        organizerId: orgId,
        answers: {q1: 'answer'},
      },
    );

    const dedupKeys = await t.run(async (ctx) =>
      ctx.db.query('emailDedup').collect(),
    );
    const rootAdminKeys = dedupKeys.filter((k) =>
      k.key.includes(String(rootAdminId)),
    );
    expect(rootAdminKeys).toHaveLength(1);
    expect(rootAdminKeys[0].key).toBe(
      `vetting-notify-${applicationId}-${rootAdminId}`,
    );
  });

  it('does NOT send notification for stale mode=all preference without manage access', async () => {
    const {t, orgId, applicantId} = await setupNotificationData();
    const staleUserId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Former Admin',
        email: 'former-admin@test.com',
      },
    )) as Id<'users'>;
    await t.mutation(api.testing.admin.seedAdminNotificationPreference, {
      userId: staleUserId,
      organizerId: orgId,
      mode: 'all',
      digestHour: 9,
    });
    const asApplicant = t.withIdentity({subject: applicantId});

    await asApplicant.mutation(api.communities.applications.submit, {
      organizerId: orgId,
      answers: {q1: 'answer'},
    });

    const dedupKeys = await t.run(async (ctx) =>
      ctx.db.query('emailDedup').collect(),
    );
    const staleUserKeys = dedupKeys.filter((k) =>
      k.key.includes(String(staleUserId)),
    );
    expect(staleUserKeys).toHaveLength(0);
  });

  it('dedup key includes applicationId to prevent retry double-send', async () => {
    const {t, adminUserId, orgId, applicantId} = await setupNotificationData();
    const asApplicant = t.withIdentity({subject: applicantId});

    const applicationId = await asApplicant.mutation(
      api.communities.applications.submit,
      {
        organizerId: orgId,
        answers: {q1: 'answer'},
      },
    );

    const all = await t.run(async (ctx) =>
      ctx.db.query('emailDedup').collect(),
    );
    const notifyKeys = all.filter((k) => k.key.startsWith('vetting-notify-'));
    expect(notifyKeys).toHaveLength(1);
    expect(notifyKeys[0].key).toBe(
      `vetting-notify-${applicationId}-${adminUserId}`,
    );
  });

  it('truncates immediate notifications at the recipient cap', async () => {
    const t = convexTest();
    const orgId = (await t.mutation(api.testing.communities.seedOrganizer, {
      name: 'Cap Community',
      vettingQuestions: requiredTextQuestion('q1'),
    })) as Id<'organizers'>;

    const adminIds = await Promise.all(
      Array.from(
        {length: MAX_IMMEDIATE_NOTIFICATION_RECIPIENTS + 1},
        async (_, index) => {
          const adminId = (await t.mutation(
            api.testing.users.createUserDirectly,
            {
              name: `Cap Admin ${index}`,
              email: `cap-admin-${index}@notify-test.com`,
            },
          )) as Id<'users'>;
          await assignCommunityAdmin(t, adminId, orgId);
          await t.mutation(api.testing.admin.seedAdminNotificationPreference, {
            userId: adminId,
            organizerId: orgId,
            mode: 'all',
            digestHour: 9,
          });
          return adminId;
        },
      ),
    );
    expect(adminIds).toHaveLength(MAX_IMMEDIATE_NOTIFICATION_RECIPIENTS + 1);

    const applicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Cap Applicant',
        email: 'cap-applicant@notify-test.com',
      },
    )) as Id<'users'>;
    const asApplicant = t.withIdentity({subject: applicantId});

    await asApplicant.mutation(api.communities.applications.submit, {
      organizerId: orgId,
      answers: {q1: 'answer'},
    });

    const dedupKeys = await t.run(async (ctx) =>
      ctx.db.query('emailDedup').collect(),
    );
    const notifyKeys = dedupKeys.filter((k) =>
      k.key.startsWith('vetting-notify-'),
    );
    expect(notifyKeys).toHaveLength(MAX_IMMEDIATE_NOTIFICATION_RECIPIENTS);
  });
});

describe('applications — decision email Reply-To', () => {
  const PLATFORM_REPLY_TO = 'contact@braket.example';
  const REPLY_ENV_KEYS = ['EMAIL_REPLY_TO'] as const;
  let replyEnv: Partial<Record<(typeof REPLY_ENV_KEYS)[number], string>>;

  beforeEach(() => {
    replyEnv = snapshotEnv(REPLY_ENV_KEYS);
    process.env['EMAIL_REPLY_TO'] = PLATFORM_REPLY_TO;
  });

  afterEach(() => {
    restoreEnv(REPLY_ENV_KEYS, replyEnv);
  });

  async function reviewAndCapture(args: {
    communityEmail?: string;
    withCommunity?: boolean;
    status: 'approved' | 'rejected';
  }) {
    const t = convexTest();
    const applicantEmail = `applicant-${crypto.randomUUID()}@test.com`;
    const applicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {name: 'Applicant', email: applicantEmail},
    )) as Id<'users'>;
    const adminId = await createRootAdmin(t);
    const organizerId =
      args.withCommunity === false
        ? undefined
        : ((await t.mutation(api.testing.communities.seedOrganizer, {
            name: `Reply Community ${crypto.randomUUID()}`,
            ...(args.communityEmail !== undefined
              ? {email: args.communityEmail}
              : {}),
          })) as Id<'organizers'>);
    const applicationId = (await t.mutation(
      api.testing.applications.seedApplication,
      {
        userId: applicantId,
        ...(organizerId ? {organizerId} : {}),
        status: 'pending',
        answers: {q: 'Answer'},
      },
    )) as Id<'applications'>;

    await t
      .withIdentity({subject: adminId})
      .mutation(api.communities.applications.review, {
        applicationId,
        status: args.status,
        ...(args.status === 'rejected' ? {denyReason: 'Not a fit'} : {}),
      });

    const captured = await t.query(api.testing.email.getSentEmails, {
      to: applicantEmail,
    });
    expect(captured).toHaveLength(1);
    return captured[0];
  }

  it('sends a community rejection with the community contact email as Reply-To', async () => {
    const email = await reviewAndCapture({
      communityEmail: 'vetting@community.example',
      status: 'rejected',
    });
    expect(email?.subject).toMatch(/^Update on your Reply Community/);
    expect(email?.replyTo).toBe('vetting@community.example');
  });

  it('sends a community approval with the community contact email as Reply-To', async () => {
    const email = await reviewAndCapture({
      communityEmail: 'vetting@community.example',
      status: 'approved',
    });
    expect(email?.replyTo).toBe('vetting@community.example');
  });

  it('falls back to the platform Reply-To when the community has no email', async () => {
    const email = await reviewAndCapture({status: 'rejected'});
    expect(email?.replyTo).toBe(PLATFORM_REPLY_TO);
  });

  it('falls back to the platform Reply-To when the community email is not a single mailbox', async () => {
    const injected = await reviewAndCapture({
      communityEmail: 'vetting@community.example\r\nBcc: victim@evil.example',
      status: 'rejected',
    });
    expect(injected?.replyTo).toBe(PLATFORM_REPLY_TO);

    const freeText = await reviewAndCapture({
      communityEmail: 'DM us on Instagram',
      status: 'rejected',
    });
    expect(freeText?.replyTo).toBe(PLATFORM_REPLY_TO);
  });

  it('keeps the platform Reply-To for platform-level vetting with no community', async () => {
    const email = await reviewAndCapture({
      withCommunity: false,
      status: 'rejected',
    });
    expect(email?.subject).toBe('Update on your Braket Tickets application');
    expect(email?.replyTo).toBe(PLATFORM_REPLY_TO);
  });

  it('keeps the platform Reply-To on new-application notices to community admins', async () => {
    const t = convexTest();
    const adminEmail = `notify-admin-${crypto.randomUUID()}@test.com`;
    const adminUserId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {name: 'Notify Admin', email: adminEmail},
    )) as Id<'users'>;
    const orgId = (await t.mutation(api.testing.communities.seedOrganizer, {
      name: 'Notice Community',
      email: 'vetting@community.example',
      vettingQuestions: requiredTextQuestion('q1'),
    })) as Id<'organizers'>;
    await assignCommunityAdmin(t, adminUserId, orgId);
    await t.mutation(api.testing.admin.seedAdminNotificationPreference, {
      userId: adminUserId,
      organizerId: orgId,
      mode: 'all',
      digestHour: 9,
    });
    const applicantId = (await t.mutation(
      api.testing.users.createUserDirectly,
      {name: 'Applicant', email: `notice-app-${crypto.randomUUID()}@test.com`},
    )) as Id<'users'>;

    await t
      .withIdentity({subject: applicantId})
      .mutation(api.communities.applications.submit, {
        organizerId: orgId,
        answers: {q1: 'answer'},
      });

    const captured = await t.query(api.testing.email.getSentEmails, {
      to: adminEmail,
    });
    expect(captured).toHaveLength(1);
    expect(captured[0]?.replyTo).toBe(PLATFORM_REPLY_TO);
  });
});
