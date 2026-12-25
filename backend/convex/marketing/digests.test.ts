import {convexTest, finishAllScheduledFunctions} from '../setup.testing';
import {describe, it, expect, vi, beforeEach, afterEach} from 'vitest';
import type {FunctionArgs} from 'convex/server';
import {api, internal} from '../_generated/api';

async function setupDigestData(digestHour: number) {
  const t = convexTest();
  const adminUserId = await t.mutation(api.testing.users.createUserDirectly, {
    name: 'Admin User',
    email: 'admin@test.com',
  });
  const orgId = await t.mutation(api.testing.communities.seedOrganizer, {
    name: 'Test Community',
  });
  await t.mutation(api.testing.communities.seedCommunityAdmin, {
    userId: adminUserId,
    organizerId: orgId,
    grantedBy: adminUserId,
  });
  const applicantUserId = await t.mutation(
    api.testing.users.createUserDirectly,
    {
      name: 'Applicant User',
      email: 'app@test.com',
    },
  );
  await t.mutation(api.testing.admin.seedAdminNotificationPreference, {
    userId: adminUserId,
    organizerId: orgId,
    mode: 'digest',
    digestHour,
  });
  return {t, adminUserId, orgId, applicantUserId};
}

describe('notification_digests.sendDailyDigests', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends digest when digestHour matches current UTC hour and applications exist', async () => {
    const currentHour = 14;
    vi.setSystemTime(
      new Date(`2026-01-15T${String(currentHour).padStart(2, '0')}:00:00Z`),
    );

    const {t, orgId, applicantUserId} = await setupDigestData(currentHour);
    await t.mutation(api.testing.applications.seedApplication, {
      userId: applicantUserId,
      organizerId: orgId,
      status: 'pending',
    });

    await t.mutation(internal.marketing.digests.sendDailyDigests, {});

    const dedupKeys = await t.run(async (ctx) =>
      ctx.db.query('emailDedup').collect(),
    );
    expect(dedupKeys.length).toBeGreaterThan(0);
    expect(dedupKeys[0].key).toContain('vetting-digest');
  });

  it('skips sending when zero applications in last 24 hours', async () => {
    const currentHour = 9;
    vi.setSystemTime(new Date(`2026-01-15T09:00:00Z`));

    const {t} = await setupDigestData(currentHour);
    // No applications inserted

    await t.mutation(internal.marketing.digests.sendDailyDigests, {});

    const dedupKeys = await t.run(async (ctx) =>
      ctx.db.query('emailDedup').collect(),
    );
    expect(dedupKeys).toHaveLength(0);
  });

  it('skips when digestHour does not match current UTC hour', async () => {
    vi.setSystemTime(new Date(`2026-01-15T08:00:00Z`)); // hour 8

    const {t, orgId, applicantUserId} = await setupDigestData(9); // set for hour 9
    await t.mutation(api.testing.applications.seedApplication, {
      userId: applicantUserId,
      organizerId: orgId,
      status: 'pending',
    });

    await t.mutation(internal.marketing.digests.sendDailyDigests, {});

    const dedupKeys = await t.run(async (ctx) =>
      ctx.db.query('emailDedup').collect(),
    );
    expect(dedupKeys).toHaveLength(0);
  });

  it('goes to admins who still manage the community', async () => {
    vi.setSystemTime(new Date('2026-01-15T09:00:00Z'));
    const {t, adminUserId, orgId, applicantUserId} = await setupDigestData(9);
    await t.mutation(api.testing.applications.seedApplication, {
      userId: applicantUserId,
      organizerId: orgId,
      status: 'pending',
    });
    const otherUserId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Other User',
      email: 'other@test.com',
    });
    await t.mutation(api.testing.admin.seedAdminNotificationPreference, {
      userId: otherUserId,
      organizerId: orgId,
      mode: 'digest',
      digestHour: 9,
    });

    await t.mutation(internal.marketing.digests.sendDailyDigests, {});

    const dedupKeys = await t.run(async (ctx) =>
      ctx.db.query('emailDedup').collect(),
    );
    expect(dedupKeys.map((row) => row.key)).toEqual([
      expect.stringContaining(adminUserId),
    ]);
  });

  it('dedup key prevents double-send on same day', async () => {
    const currentHour = 9;
    vi.setSystemTime(new Date(`2026-01-15T09:00:00Z`));

    const {t, orgId, applicantUserId} = await setupDigestData(currentHour);
    await t.mutation(api.testing.applications.seedApplication, {
      userId: applicantUserId,
      organizerId: orgId,
      status: 'pending',
    });

    // Run twice
    await t.mutation(internal.marketing.digests.sendDailyDigests, {});
    await t.mutation(internal.marketing.digests.sendDailyDigests, {});

    // Only one dedup key (second run is no-op)
    const dedupKeys = await t.run(async (ctx) =>
      ctx.db.query('emailDedup').collect(),
    );
    expect(dedupKeys).toHaveLength(1);
  });

  it('advances to later batches instead of re-reading the first page forever', async () => {
    const currentHour = 9;
    const pageSize = 2;
    vi.setSystemTime(new Date(`2026-01-15T09:00:00Z`));

    const t = convexTest();
    const orgId = await t.mutation(api.testing.communities.seedOrganizer, {
      name: 'Batch Community',
    });
    const applicantUserId = await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Applicant 0',
        email: 'app-0@test.com',
      },
    );
    await t.mutation(api.testing.applications.seedApplication, {
      userId: applicantUserId,
      organizerId: orgId,
      status: 'pending',
    });

    // Seed 3 admin prefs across two pages of 2 (2/1). Only the first and last
    // admin have email addresses so each page sends one digest, avoiding the
    // convex-test workpool race from concurrent email scheduling within a page.
    for (let i = 0; i < 3; i += 1) {
      const adminWithEmail = i === 0 || i === 2;
      const adminUserId = adminWithEmail
        ? await t.mutation(api.testing.users.createUserDirectly, {
            name: `Admin ${i}`,
            email: `admin-${i}@test.com`,
          })
        : await t.mutation(api.testing.users.seedEmaillessUser, {
            name: `Admin ${i}`,
          });

      await t.mutation(api.testing.communities.seedCommunityAdmin, {
        userId: adminUserId,
        organizerId: orgId,
        grantedBy: adminUserId,
      });
      await t.mutation(api.testing.admin.seedAdminNotificationPreference, {
        userId: adminUserId,
        organizerId: orgId,
        mode: 'digest',
        digestHour: currentHour,
      });
    }

    const secondBatchCursor = await t.run(async (ctx) => {
      const page = await ctx.db
        .query('adminNotificationPreferences')
        .withIndex('by_mode_and_digestHour', (q) =>
          q.eq('mode', 'digest').eq('digestHour', currentHour),
        )
        .paginate({numItems: pageSize, cursor: null});
      return page.continueCursor;
    });

    await t.mutation(internal.marketing.digests.sendDailyDigests, {
      paginationOpts: {numItems: pageSize, cursor: null},
    });
    await t.mutation(internal.marketing.digests.sendDailyDigests, {
      paginationOpts: {numItems: pageSize, cursor: secondBatchCursor},
    });

    // Page 1 sends to admin 0 and page 2 sends to admin 2 -> 2 distinct dedup
    // rows. Re-reading page 1 would dedup admin 0 and leave 1 row.
    const dedupKeys = await t.run(async (ctx) =>
      ctx.db.query('emailDedup').collect(),
    );
    expect(dedupKeys).toHaveLength(2);
  });

  it('freezes the time window across every continuation page over an hour+day boundary', async () => {
    // digestHour 23: the run starts at 23:59:59 UTC on Jan 15, while its
    // continuations run at 00:00:05 UTC on Jan 16, flipping both the UTC hour
    // (23 -> 0) and the calendar day. Recomputing `getUTCHours()` on a
    // continuation would resume a digestHour-23 cursor against digestHour-0 and
    // drop every admin past page 1. Threading `windowStartMs` keeps the hour
    // (23) and date (2026-01-15) fixed for every self-scheduled page.
    const digestHour = 23;
    const pageSize = 2;
    const startMs = Date.parse('2026-01-15T23:59:59Z');
    // Seed before startMs so convex-test's monotonic _creationTime ticks stay
    // strictly inside the 24h window when the run starts.
    vi.setSystemTime(new Date(startMs - 10_000));

    const t = convexTest();
    const orgId = await t.mutation(api.testing.communities.seedOrganizer, {
      name: 'Boundary Community',
    });
    const applicantUserId = await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Boundary Applicant 0',
        email: 'boundary-app-0@test.com',
      },
    );
    await t.mutation(api.testing.applications.seedApplication, {
      userId: applicantUserId,
      organizerId: orgId,
      status: 'pending',
    });

    // 5 admins with pageSize 2 -> three pages (2/2/1), forcing two
    // self-scheduled continuation hops (page 1->2 and page 2->3). Only admins
    // 0, 2, and 4 have email addresses so each page sends one digest.
    const emailAdminIndexes = new Set([0, 2, 4]);
    for (let i = 0; i < 5; i += 1) {
      const adminUserId = emailAdminIndexes.has(i)
        ? await t.mutation(api.testing.users.createUserDirectly, {
            name: `Admin ${i}`,
            email: `boundary-admin-${i}@test.com`,
          })
        : await t.mutation(api.testing.users.seedEmaillessUser, {
            name: `Admin ${i}`,
          });

      await t.mutation(api.testing.communities.seedCommunityAdmin, {
        userId: adminUserId,
        organizerId: orgId,
        grantedBy: adminUserId,
      });
      await t.mutation(api.testing.admin.seedAdminNotificationPreference, {
        userId: adminUserId,
        organizerId: orgId,
        mode: 'digest',
        digestHour,
      });
    }

    // Page 1 runs at 23:59:59 and self-schedules the next page with pageSize.
    vi.setSystemTime(new Date(startMs));
    await t.mutation(internal.marketing.digests.sendDailyDigests, {
      paginationOpts: {numItems: pageSize, cursor: null},
    });

    // Advance past midnight, then let the real Convex scheduler drive the
    // remaining pages.
    vi.setSystemTime(new Date('2026-01-16T00:00:05Z'));
    await finishAllScheduledFunctions(t);

    // Every self-scheduled continuation carries the same frozen epoch and page
    // size so the digestHour cursor stays valid and cutoff/today never drift.
    const scheduled = await t.run(async (ctx) =>
      ctx.db.system.query('_scheduled_functions').collect(),
    );
    const continuations = scheduled.filter((job) =>
      JSON.stringify(job).includes('sendDailyDigests'),
    );
    // Two continuation hops: page 1->2 and page 2->3.
    expect(continuations).toHaveLength(2);
    for (const job of continuations) {
      const jobArgs = (job as {args: unknown[]}).args[0] as FunctionArgs<
        typeof internal.marketing.digests.sendDailyDigests
      >;
      expect(jobArgs.windowStartMs).toBe(startMs);
      expect(jobArgs.paginationOpts?.numItems).toBe(pageSize);
    }

    const dedupKeys = await t.run(async (ctx) =>
      ctx.db.query('emailDedup').collect(),
    );
    // All three pages delivered: no cursor crash, no dropped digests.
    expect(dedupKeys).toHaveLength(3);
    // Every dedup key uses the frozen start date (Jan 15), not Jan 16.
    for (const row of dedupKeys) {
      expect(row.key).toContain('2026-01-15');
      expect(row.key).not.toContain('2026-01-16');
    }
  });
});
