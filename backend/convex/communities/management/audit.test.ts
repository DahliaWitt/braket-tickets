import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {api, internal} from '../../_generated/api';
import type {Id} from '../../_generated/dataModel';
import {AUDIT_LOG_RETENTION_MS, auditLog} from '../../lib/audit_log';
import {grantCommunityAdminMembership} from '../../lib/authz';
import {convexTest} from '../../setup.testing';
import {insertSeedLegacyAuditLog} from '../../testing/audit';

type TestConvex = ReturnType<typeof convexTest>;

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 5, 15, 12);

async function createAdmin(
  t: TestConvex,
  name: string,
  organizerId: Id<'organizers'>,
) {
  const userId = await t.mutation(api.testing.users.createUserDirectly, {
    name,
    email: `${name.toLowerCase()}@test.example`,
  });
  await t.run((ctx) =>
    grantCommunityAdminMembership(ctx, userId, organizerId, {actorId: userId}),
  );
  return {userId, as: t.withIdentity({subject: userId})};
}

async function setup() {
  const t = convexTest();
  const organizerId = await t.mutation(api.testing.communities.seedOrganizer, {
    name: 'Test Org',
  });
  const jane = await createAdmin(t, 'Jane', organizerId);
  const eventId = await t.mutation(api.testing.events.seedEvent, {
    organizerId,
    title: 'Afters',
    date: '2026-12-01T00:00:00.000Z',
    price: 1000,
    totalTickets: 100,
    status: 'published',
    visibility: 'public',
  });
  return {t, organizerId, jane, eventId};
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('listAuditLogs', () => {
  const firstPage = {numItems: 10, cursor: null};

  it("shows a community's admins what the others did, newest first", async () => {
    const {t, organizerId, jane, eventId} = await setup();
    const sam = await createAdmin(t, 'Sam', organizerId);

    await jane.as.mutation(api.events.management.update, {
      id: eventId,
      title: 'Afters 2',
    });
    vi.setSystemTime(NOW + DAY_MS);
    await jane.as.mutation(api.communities.profile.update, {
      id: organizerId,
      name: 'Renamed Org',
    });

    const all = await sam.as.query(
      api.communities.management.audit.listAuditLogs,
      {organizerId, paginationOpts: firstPage},
    );
    expect(all.page).toEqual([
      {
        _id: expect.any(String),
        createdAt: expect.closeTo(NOW + DAY_MS, -2),
        actorName: 'Jane',
        summary: 'Updated community settings',
      },
      {
        _id: expect.any(String),
        createdAt: expect.closeTo(NOW, -2),
        actorName: 'Jane',
        summary: 'Updated event "Afters 2"',
        eventId,
      },
    ]);

    const recent = await sam.as.query(
      api.communities.management.audit.listAuditLogs,
      {
        organizerId,
        sinceTimestamp: NOW + DAY_MS / 2,
        paginationOpts: firstPage,
      },
    );
    expect(recent.page.map((entry) => entry.summary)).toEqual([
      'Updated community settings',
    ]);
  });

  it('refuses anyone who does not manage that community', async () => {
    const {t, organizerId} = await setup();
    const otherOrganizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {name: 'Other Org'},
    );
    const outsider = await createAdmin(t, 'Outsider', otherOrganizerId);
    const args = {organizerId, paginationOpts: firstPage};

    await expect(
      outsider.as.query(api.communities.management.audit.listAuditLogs, args),
    ).rejects.toThrow('Unauthorized');
    await expect(
      t.query(api.communities.management.audit.listAuditLogs, args),
    ).rejects.toThrow('Unauthenticated');
  });
});

describe('configureRetention', () => {
  it('lets the component prune entries once they pass the limit', async () => {
    const {t, organizerId, jane} = await setup();
    const rename = (name: string) =>
      jane.as.mutation(api.communities.profile.update, {id: organizerId, name});
    await rename('First');
    vi.setSystemTime(NOW + DAY_MS);
    await rename('Second');

    vi.setSystemTime(NOW + AUDIT_LOG_RETENTION_MS + DAY_MS / 2);
    await t.mutation(
      internal.communities.management.audit.configureRetention,
      {},
    );
    await t.run((ctx) => auditLog.pruneExpired(ctx));

    const left = await t.run((ctx) => auditLog.list(ctx, organizerId));
    expect(left).toHaveLength(1);
    expect(left[0].createdAt).toBeGreaterThanOrEqual(NOW + DAY_MS);
  });
});

describe('audit_backfill.exportPage', () => {
  it('keeps when each recent action happened and leaves out check-ins', async () => {
    const {t, organizerId, jane, eventId} = await setup();
    const sam = await createAdmin(t, 'Sam', organizerId);
    const insertLegacy = (action: string, targetUserId?: Id<'users'>) =>
      t.run((ctx) =>
        insertSeedLegacyAuditLog(ctx, {
          adminId: jane.userId,
          action,
          organizerId,
          eventId,
          targetUserId,
        }),
      );

    await insertLegacy('event.create');
    vi.setSystemTime(NOW + DAY_MS);
    await insertLegacy('ticket.check-in');
    const updatedLogId = await insertLegacy('event.update');
    // The old log put the inviter in `adminId`, not the person who accepted.
    await insertLegacy('admin_invite.redeem', sam.userId);
    vi.setSystemTime(NOW + 2 * DAY_MS);

    const result = await t.query(
      internal.communities.management.audit_backfill.exportPage,
      {since: NOW + DAY_MS / 2, cursor: null},
    );

    expect(result.isDone).toBe(true);
    expect(result.rows).toEqual([
      {
        subjectRef: organizerId,
        type: 'event.update',
        actorRef: jane.userId,
        idempotencyKey: `adminAuditLogs:${updatedLogId}`,
        metadata: {
          actorName: 'Jane',
          summary: 'Updated event "Afters"',
          eventId,
        },
        createdAt: expect.closeTo(NOW + DAY_MS, -2),
      },
      expect.objectContaining({
        type: 'admin_invite.redeem',
        actorRef: sam.userId,
        metadata: expect.objectContaining({
          actorName: 'Sam',
          summary: 'Accepted an admin invite',
        }),
      }),
    ]);
  });

  it("hides an event's title from a community it no longer belongs to", async () => {
    const {t, jane, eventId} = await setup();
    const oldOrganizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {name: 'Old Org'},
    );
    await t.run((ctx) =>
      insertSeedLegacyAuditLog(ctx, {
        adminId: jane.userId,
        action: 'event.organizer_reassign.from',
        organizerId: oldOrganizerId,
        eventId,
      }),
    );

    const {rows} = await t.query(
      internal.communities.management.audit_backfill.exportPage,
      {since: 0, cursor: null},
    );

    expect(rows.map((row) => row.metadata.summary)).toEqual([
      'Moved an event to another community',
    ]);
  });
});
