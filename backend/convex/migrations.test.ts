import {describe, expect, it} from 'vitest';
import {convexTest} from './setup.testing';
import {api, internal} from './_generated/api';
import type {Id} from './_generated/dataModel';
import {digestBearerToken, tokenPrefix} from './lib/token_digests';
import {readShardedMarketingEmailStats} from './lib/marketing_emails/stats_counter';
import {
  COMMUNITY_TIER_DESCRIPTION,
  REGULAR_TIER_DESCRIPTION,
  SUPPORTER_TIER_DESCRIPTION,
  SUPPORTER_TIER_DETAILS,
} from '@shared/domain/ticket-tier';

async function runBackfill(
  t: ReturnType<typeof convexTest>,
  fn: Parameters<typeof t.mutation>[0],
): Promise<void> {
  await t.mutation(fn, {
    cursor: null,
    dryRun: false,
    batchSize: 100,
    oneBatchOnly: true,
  });
}

describe('token digest migrations', () => {
  it('dry-runs without committing and migrates legacy plaintext token rows idempotently', async () => {
    const t = convexTest();
    const userId = (await t.mutation(api.testing.users.createUserDirectly, {
      email: 'legacy-token-user@example.com',
      name: 'Legacy Token User',
    })) as Id<'users'>;
    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Legacy Token Community',
        status: 'published',
      },
    )) as Id<'organizers'>;
    const eventId = (await t.mutation(api.testing.events.seedEvent, {
      title: 'Legacy Token Event',
      date: '2030-01-01',
      price: 2500,
      organizerId,
      visibility: 'public',
      ticketSalesStatus: 'active',
    })) as Id<'events'>;
    const fixtures = await t.mutation(
      api.testing.token_migration_fixtures.seedLegacyTokenRows,
      {
        userId,
        organizerId,
        eventId,
        email: 'legacy-token-user@example.com',
      },
    );

    await expect(
      t.mutation(internal.migrations.backfillMagicLinkTokenDigests, {
        cursor: null,
        dryRun: true,
        batchSize: 100,
        oneBatchOnly: true,
      }),
    ).rejects.toThrow('DRY RUN');

    const magicLinkAfterDryRun = await t.run(async (ctx) =>
      ctx.db.get(fixtures.magicLinkId),
    );
    expect(magicLinkAfterDryRun?.token).toBe(fixtures.tokens.magicLink);
    expect(magicLinkAfterDryRun?.tokenDigest).toBeUndefined();

    await runBackfill(t, internal.migrations.backfillMagicLinkTokenDigests);
    await runBackfill(t, internal.migrations.backfillAdminInviteTokenDigests);
    await runBackfill(t, internal.migrations.backfillGuestSessionTokenDigests);
    await runBackfill(
      t,
      internal.migrations.backfillUserMarketingUnsubscribeTokenDigests,
    );
    await runBackfill(
      t,
      internal.migrations.backfillAddressMarketingUnsubscribeTokenDigests,
    );
    await runBackfill(
      t,
      internal.migrations.backfillMarketingDeliveryTrackingTokenDigests,
    );
    await runBackfill(t, internal.migrations.clearLegacyUserEmailChangeTokens);

    const migrated = await t.run(async (ctx) => ({
      adminInvite: await ctx.db.get(fixtures.adminInviteId),
      magicLink: await ctx.db.get(fixtures.magicLinkId),
      guestSession: await ctx.db.get(fixtures.guestSessionId),
      userPreference: await ctx.db.get(fixtures.userPreferenceId),
      addressPreference: await ctx.db.get(fixtures.addressPreferenceId),
      delivery: await ctx.db.get(fixtures.marketingDeliveryId),
      user: await ctx.db.get(userId),
    }));

    expect(migrated.adminInvite?.token).toBeUndefined();
    expect(migrated.adminInvite?.tokenDigest).toBe(
      await digestBearerToken('admin_invite', fixtures.tokens.adminInvite),
    );
    expect(migrated.adminInvite?.tokenPrefix).toBe(
      tokenPrefix(fixtures.tokens.adminInvite),
    );

    expect(migrated.magicLink?.token).toBeUndefined();
    expect(migrated.magicLink?.tokenDigest).toBe(
      await digestBearerToken('magic_link', fixtures.tokens.magicLink),
    );
    expect(migrated.magicLink?.tokenPrefix).toBe(
      tokenPrefix(fixtures.tokens.magicLink),
    );

    expect(migrated.guestSession?.sessionToken).toBeUndefined();
    expect(migrated.guestSession?.sessionTokenDigest).toBe(
      await digestBearerToken('guest_session', fixtures.tokens.guestSession),
    );
    expect(migrated.guestSession?.sessionTokenPrefix).toBe(
      tokenPrefix(fixtures.tokens.guestSession),
    );

    expect(migrated.userPreference?.unsubToken).toBeUndefined();
    expect(migrated.userPreference?.unsubTokenDigest).toBe(
      await digestBearerToken(
        'marketing_unsubscribe_user',
        fixtures.tokens.userUnsubscribe,
      ),
    );
    expect(migrated.userPreference?.unsubTokenPrefix).toBe(
      tokenPrefix(fixtures.tokens.userUnsubscribe),
    );

    expect(migrated.addressPreference?.unsubToken).toBeUndefined();
    expect(migrated.addressPreference?.unsubTokenDigest).toBe(
      await digestBearerToken(
        'marketing_unsubscribe_address',
        fixtures.tokens.addressUnsubscribe,
      ),
    );
    expect(migrated.addressPreference?.unsubTokenPrefix).toBe(
      tokenPrefix(fixtures.tokens.addressUnsubscribe),
    );

    expect(migrated.delivery?.openToken).toBeUndefined();
    expect(migrated.delivery?.openTokenDigest).toBe(
      await digestBearerToken(
        'marketing_tracking_open',
        fixtures.tokens.trackingOpen,
      ),
    );
    expect(migrated.delivery?.openTokenPrefix).toBe(
      tokenPrefix(fixtures.tokens.trackingOpen),
    );
    expect(migrated.delivery?.clickToken).toBeUndefined();
    expect(migrated.delivery?.clickTokenDigest).toBe(
      await digestBearerToken(
        'marketing_tracking_click',
        fixtures.tokens.trackingClick,
      ),
    );
    expect(migrated.delivery?.clickTokenPrefix).toBe(
      tokenPrefix(fixtures.tokens.trackingClick),
    );

    expect(migrated.user?.emailChangeToken).toBeUndefined();
    expect(migrated.user?.emailChangeTokenExpiry).toBeUndefined();
    expect(migrated.user?.pendingEmail).toBe('updated-legacy@example.com');

    await runBackfill(t, internal.migrations.backfillMagicLinkTokenDigests);
    await runBackfill(t, internal.migrations.backfillAdminInviteTokenDigests);
    await runBackfill(t, internal.migrations.backfillGuestSessionTokenDigests);
    await runBackfill(
      t,
      internal.migrations.backfillUserMarketingUnsubscribeTokenDigests,
    );
    await runBackfill(
      t,
      internal.migrations.backfillAddressMarketingUnsubscribeTokenDigests,
    );
    await runBackfill(
      t,
      internal.migrations.backfillMarketingDeliveryTrackingTokenDigests,
    );
    await runBackfill(t, internal.migrations.clearLegacyUserEmailChangeTokens);

    const rerun = await t.run(async (ctx) => ({
      adminInvite: await ctx.db.get(fixtures.adminInviteId),
      magicLink: await ctx.db.get(fixtures.magicLinkId),
      guestSession: await ctx.db.get(fixtures.guestSessionId),
      userPreference: await ctx.db.get(fixtures.userPreferenceId),
      addressPreference: await ctx.db.get(fixtures.addressPreferenceId),
      delivery: await ctx.db.get(fixtures.marketingDeliveryId),
      user: await ctx.db.get(userId),
    }));
    expect(rerun).toEqual(migrated);
  });
});

describe('ticket tier backfills', () => {
  async function seedLegacyEvent(
    t: ReturnType<typeof convexTest>,
    overrides: {slidingScaleEnabled?: boolean; soldCount?: number} = {},
  ) {
    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {name: 'Legacy Pricing Community', status: 'published'},
    )) as Id<'organizers'>;
    const eventId = (await t.mutation(
      api.testing.events.seedLegacyPricedEvent,
      {
        organizerId,
        title: 'Legacy Pricing Event',
        price: 2000,
        supporterDefaultPrice: 3500,
        slidingScaleEnabled: overrides.slidingScaleEnabled ?? true,
        slidingScaleMin: 500,
        slidingScaleMax: 1500,
        soldCount: overrides.soldCount,
      },
    )) as Id<'events'>;
    return {organizerId, eventId};
  }

  it('moves legacy pricing columns into ticket tiers and is idempotent', async () => {
    const t = convexTest();
    const {eventId, organizerId} = await seedLegacyEvent(t);
    const modernEventId = (await t.mutation(api.testing.events.seedEvent, {
      title: 'Already Tiered Event',
      date: '2030-01-01',
      ticketTiers: [
        {
          id: 'tier_keep',
          name: 'Keep Me',
          pricing: {kind: 'fixed', priceCents: 700},
          limit: 9,
        },
      ],
      organizerId,
      visibility: 'public',
      ticketSalesStatus: 'active',
    })) as Id<'events'>;

    await runBackfill(t, internal.migrations.backfillEventTicketTiers);
    const afterFirstRun = await t.run(async (ctx) => ({
      legacy: await ctx.db.get('events', eventId),
      modern: await ctx.db.get('events', modernEventId),
    }));
    await runBackfill(t, internal.migrations.backfillEventTicketTiers);
    const afterSecondRun = await t.run(async (ctx) =>
      ctx.db.get('events', eventId),
    );

    expect(afterFirstRun.legacy?.ticketTiers).toEqual([
      {
        id: 'regular',
        name: 'Regular',
        description: REGULAR_TIER_DESCRIPTION,
        pricing: {kind: 'fixed', priceCents: 2000},
      },
      {
        id: 'supporter',
        name: 'Supporter',
        description: SUPPORTER_TIER_DESCRIPTION,
        details: SUPPORTER_TIER_DETAILS,
        pricing: {kind: 'range', minCents: 3500},
      },
      {
        id: 'notaflof',
        name: 'Community',
        description: COMMUNITY_TIER_DESCRIPTION,
        pricing: {kind: 'range', minCents: 500, maxCents: 1500},
      },
    ]);
    for (const legacyField of [
      'price',
      'slidingScaleEnabled',
      'slidingScaleMin',
      'slidingScaleMax',
      'supporterDefaultPrice',
    ]) {
      expect(afterFirstRun.legacy).not.toHaveProperty(legacyField);
    }
    expect(afterFirstRun.modern?.ticketTiers).toEqual([
      {
        id: 'tier_keep',
        name: 'Keep Me',
        pricing: {kind: 'fixed', priceCents: 700},
        limit: 9,
      },
    ]);
    expect(afterSecondRun).toEqual(afterFirstRun.legacy);
  });

  it('gives buyers the same tiers before and after the backfill', async () => {
    const t = convexTest();
    const {eventId} = await seedLegacyEvent(t, {slidingScaleEnabled: false});

    const before = await t.query(api.testing.events.getEvent, {eventId});
    await runBackfill(t, internal.migrations.backfillEventTicketTiers);
    const after = await t.query(api.testing.events.getEvent, {eventId});

    expect(after?.ticketTiers).toEqual(before?.ticketTiers);
    expect(after?.ticketTiers.map((tier) => tier.id)).toEqual([
      'regular',
      'supporter',
    ]);
  });

  it('rebuilds per-tier counts from tickets and open orders, overwriting drift', async () => {
    const t = convexTest();
    const {eventId} = await seedLegacyEvent(t);
    const buyerId = (await t.mutation(api.testing.users.createUserDirectly, {
      email: 'tier-count-buyer@example.com',
      name: 'Tier Count Buyer',
    })) as Id<'users'>;
    const holderId = (await t.mutation(api.testing.users.createUserDirectly, {
      email: 'tier-count-holder@example.com',
      name: 'Tier Count Holder',
    })) as Id<'users'>;
    for (const [tier, status] of [
      ['regular', 'valid'],
      ['regular', 'used'],
      ['regular', 'refunded'],
      ['notaflof', 'valid'],
    ] as const) {
      await t.mutation(api.testing.tickets.seedTicket, {
        userId: buyerId,
        eventId,
        status,
        tier,
        trustSource: 'open_access',
      });
    }
    await t.mutation(api.testing.orders.seedPayment, {
      userId: holderId,
      eventId,
      amount: 7000,
      quantity: 2,
      tier: 'supporter',
      status: 'pending',
      trustSource: 'open_access',
    });
    const inventoryId = await t.run(async (ctx) => {
      const event = await ctx.db.get('events', eventId);
      return event!.inventoryId!;
    });
    // Stale per-tier counts, as an event sold before the backfill would have.
    await t.mutation(api.testing.events.overrideInventoryCounts, {
      eventId,
      tierCounts: {regular: {soldCount: 99, heldCount: 99}},
    });

    await runBackfill(t, internal.migrations.backfillInventoryTierCounts);

    const inventory = await t.run(async (ctx) =>
      ctx.db.get('event_inventory', inventoryId),
    );
    expect(inventory?.tierCounts).toEqual({
      regular: {soldCount: 2, heldCount: 0},
      notaflof: {soldCount: 1, heldCount: 0},
      supporter: {soldCount: 0, heldCount: 2},
    });
  });
});

describe('checked-in counter migration', () => {
  it('dry-runs without committing, repairs drifted counts from used tickets, and is idempotent', async () => {
    const t = convexTest();
    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Check-In Backfill Community',
        status: 'published',
      },
    )) as Id<'organizers'>;
    const buyerId = (await t.mutation(api.testing.users.createUserDirectly, {
      email: 'checkin-backfill@example.com',
      name: 'Check-In Backfill Buyer',
    })) as Id<'users'>;

    const createEvent = async (title: string) =>
      (await t.mutation(api.testing.events.seedEvent, {
        title,
        date: '2030-01-01',
        price: 2000,
        organizerId,
        visibility: 'public',
        ticketSalesStatus: 'active',
      })) as Id<'events'>;

    // Event 1: inflated counter (e.g. pre-cutover force-refunded used ticket).
    const inflatedEventId = await createEvent('Inflated Check-In Event');
    // Event 2: missing counter on an event with a checked-in ticket.
    const missingCounterEventId = await createEvent('Missing Counter Event');
    // Event 3: already accurate with zero scans (should remain undefined).
    const cleanZeroEventId = await createEvent('Clean Zero Event');

    for (const [eventId, status] of [
      [inflatedEventId, 'used'],
      [inflatedEventId, 'valid'],
      [inflatedEventId, 'refunded'],
      [missingCounterEventId, 'used'],
      [missingCounterEventId, 'used'],
      [cleanZeroEventId, 'valid'],
    ] as const) {
      await t.mutation(api.testing.tickets.seedTicket, {
        userId: buyerId,
        eventId,
        status,
        tier: 'regular',
        trustSource: 'open_access',
      });
    }

    await t.run(async (ctx) => {
      // Simulate pre-cutover drift: 3 recorded check-ins, 1 used ticket left.
      await ctx.db.patch('events', inflatedEventId, {checkedInCount: 3});
      // Simulate legacy event whose checkedInCount was never populated.
      await ctx.db.patch('events', missingCounterEventId, {
        checkedInCount: undefined,
      });
    });

    await expect(
      t.mutation(internal.migrations.backfillEventCheckedInCount, {
        cursor: null,
        dryRun: true,
        batchSize: 100,
        oneBatchOnly: true,
      }),
    ).rejects.toThrow(/Dry run/i);

    const afterDryRun = await t.run(async (ctx) => ({
      inflated: (await ctx.db.get('events', inflatedEventId))?.checkedInCount,
      missing: (await ctx.db.get('events', missingCounterEventId))
        ?.checkedInCount,
      cleanZero: (await ctx.db.get('events', cleanZeroEventId))?.checkedInCount,
    }));
    expect(afterDryRun).toEqual({
      inflated: 3,
      missing: undefined,
      cleanZero: undefined,
    });

    await runBackfill(t, internal.migrations.backfillEventCheckedInCount);

    const afterFirstRun = await t.run(async (ctx) => ({
      inflated: (await ctx.db.get('events', inflatedEventId))?.checkedInCount,
      missing: (await ctx.db.get('events', missingCounterEventId))
        ?.checkedInCount,
      cleanZero: (await ctx.db.get('events', cleanZeroEventId))?.checkedInCount,
    }));
    expect(afterFirstRun).toEqual({
      inflated: 1,
      missing: 2,
      cleanZero: undefined,
    });

    // Second run is a no-op.
    await runBackfill(t, internal.migrations.backfillEventCheckedInCount);
    const afterSecondRun = await t.run(async (ctx) => ({
      inflated: (await ctx.db.get('events', inflatedEventId))?.checkedInCount,
      missing: (await ctx.db.get('events', missingCounterEventId))
        ?.checkedInCount,
      cleanZero: (await ctx.db.get('events', cleanZeroEventId))?.checkedInCount,
    }));
    expect(afterSecondRun).toEqual(afterFirstRun);
  });

  it('does not count sharded check-ins twice when the backfill runs after live scans', async () => {
    const t = convexTest();
    const adminId = (await t.mutation(api.testing.users.createUserDirectly, {
      email: 'live-scan-admin@example.com',
      name: 'Live Scan Admin',
      isRootAdmin: true,
    })) as Id<'users'>;
    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {name: 'Live Scan Community', status: 'published'},
    )) as Id<'organizers'>;
    const eventId = (await t.mutation(api.testing.events.seedEvent, {
      title: 'Live Scan Event',
      date: '2030-01-01',
      price: 2000,
      organizerId,
      status: 'published',
      visibility: 'public',
      ticketSalesStatus: 'active',
    })) as Id<'events'>;
    const seedTicket = async (status: 'used' | 'valid') =>
      (await t.mutation(api.testing.tickets.seedTicket, {
        userId: adminId,
        eventId,
        status,
        tier: 'regular',
        trustSource: 'open_access',
      })) as Id<'tickets'>;

    // Two scans the counter never recorded, plus one live scan it did.
    await seedTicket('used');
    await seedTicket('used');
    const liveTicketId = await seedTicket('valid');
    const asAdmin = t.withIdentity({subject: adminId});
    await asAdmin.mutation(api.events.check_in.checkIn, {
      ticketId: liveTicketId,
    });

    await runBackfill(t, internal.migrations.backfillEventCheckedInCount);

    const summary = await asAdmin.query(
      api.events.analytics.getEventCheckInSummary,
      {eventId},
    );
    expect(summary.checkedIn).toBe(3);
  });
});

describe('backfillMarketingEmailShardedStats migration', () => {
  it('dry-runs without committing, reconciles legacy baselines and undefined rows without double-counting, and is idempotent', async () => {
    const t = convexTest();
    const adminId = (await t.mutation(api.testing.users.createUserDirectly, {
      email: 'marketing-mig-admin@example.com',
      name: 'Marketing Migration Admin',
      isRootAdmin: true,
    })) as Id<'users'>;
    const userA = (await t.mutation(api.testing.users.createUserDirectly, {
      email: 'marketing-mig-a@example.com',
      name: 'Recipient A',
    })) as Id<'users'>;
    const userB = (await t.mutation(api.testing.users.createUserDirectly, {
      email: 'marketing-mig-b@example.com',
      name: 'Recipient B',
    })) as Id<'users'>;
    const organizerId = (await t.mutation(
      api.testing.communities.seedOrganizer,
      {name: 'Marketing Mig Community', status: 'published'},
    )) as Id<'organizers'>;
    const eventId = (await t.mutation(api.testing.events.seedEvent, {
      title: 'Marketing Mig Event',
      date: '2030-01-01',
      price: 2000,
      organizerId,
      status: 'published',
      visibility: 'public',
      ticketSalesStatus: 'active',
    })) as Id<'events'>;

    const sentAt = Date.now() - 10 * 60_000;
    /* eslint-disable no-raw-db-mutations/no-raw-db-mutation -- eventMarketingEmails and marketingEmailDeliveries have no seed helpers; direct inserts are required to stage pre-rollout and legacy rows for the migration test */
    const {legacyNumericEmailId, legacyUndefinedEmailId, cleanZeroEmailId} =
      await t.run(async (ctx) => {
        const legacyNumericId = await ctx.db.insert('eventMarketingEmails', {
          eventId,
          adminId,
          scheduledFor: sentAt,
          status: 'sent',
          recipientCount: 2,
          sentAt,
          totalOpenCount: 2,
          uniqueOpenCount: 1,
          totalClickCount: 1,
          uniqueClickCount: 1,
        });
        await ctx.db.insert('marketingEmailDeliveries', {
          eventMarketingEmailId: legacyNumericId,
          eventId,
          organizerId,
          userId: userA,
          recipient: 'marketing-mig-a@example.com',
          targetUrl: 'https://braket.gay/events/mig',
          openToken: 'mig-numeric-open-a',
          clickToken: 'mig-numeric-click-a',
          sentAt,
          openCount: 2,
          clickCount: 1,
          openedAt: sentAt + 1000,
          clickedAt: sentAt + 2000,
        });
        await ctx.db.insert('marketingEmailDeliveries', {
          eventMarketingEmailId: legacyNumericId,
          eventId,
          organizerId,
          userId: userB,
          recipient: 'marketing-mig-b@example.com',
          targetUrl: 'https://braket.gay/events/mig',
          openToken: 'mig-numeric-open-b',
          clickToken: 'mig-numeric-click-b',
          sentAt,
          openCount: 0,
          clickCount: 0,
        });

        const legacyUndefinedId = await ctx.db.insert('eventMarketingEmails', {
          eventId,
          adminId,
          scheduledFor: sentAt - 60_000,
          status: 'sent',
          recipientCount: 1,
          sentAt: sentAt - 60_000,
        });
        await ctx.db.insert('marketingEmailDeliveries', {
          eventMarketingEmailId: legacyUndefinedId,
          eventId,
          organizerId,
          userId: userA,
          recipient: 'marketing-mig-a@example.com',
          targetUrl: 'https://braket.gay/events/mig',
          openToken: 'mig-undef-open-a',
          clickToken: 'mig-undef-click-a',
          sentAt: sentAt - 60_000,
          openCount: 2,
          clickCount: 0,
          openedAt: sentAt - 30_000,
        });

        const cleanZeroId = await ctx.db.insert('eventMarketingEmails', {
          eventId,
          adminId,
          scheduledFor: sentAt + 60 * 60_000,
          status: 'scheduled',
        });

        return {
          legacyNumericEmailId: legacyNumericId,
          legacyUndefinedEmailId: legacyUndefinedId,
          cleanZeroEmailId: cleanZeroId,
        };
      });
    /* eslint-enable no-raw-db-mutations/no-raw-db-mutation */

    // Live post-rollout opens/clicks recorded before the migration runs.
    await t.run(async (ctx) => {
      await ctx.runMutation(internal.marketing.emails.recordDeliveryOpen, {
        token: 'mig-numeric-open-a',
      });
      await ctx.runMutation(internal.marketing.emails.recordDeliveryOpen, {
        token: 'mig-numeric-open-b',
      });
      await ctx.runMutation(internal.marketing.emails.recordDeliveryOpen, {
        token: 'mig-numeric-open-b',
      });
      await ctx.runMutation(internal.marketing.emails.recordDeliveryClick, {
        token: 'mig-numeric-click-b',
      });
      await ctx.runMutation(internal.marketing.emails.recordDeliveryOpen, {
        token: 'mig-undef-open-a',
      });
    });

    // Dry run must roll back both eventMarketingEmails and shardedCounter writes.
    await expect(
      t.mutation(internal.migrations.backfillMarketingEmailShardedStats, {
        cursor: null,
        dryRun: true,
        batchSize: 100,
        oneBatchOnly: true,
      }),
    ).rejects.toThrow(/Dry run/i);

    const afterDryRun = await t.run(async (ctx) => ({
      numericRow: await ctx.db.get(
        'eventMarketingEmails',
        legacyNumericEmailId,
      ),
      numericShards: await readShardedMarketingEmailStats(
        ctx,
        legacyNumericEmailId,
      ),
      undefShards: await readShardedMarketingEmailStats(
        ctx,
        legacyUndefinedEmailId,
      ),
    }));
    expect(afterDryRun.numericRow?.totalOpenCount).toBe(2);
    expect(afterDryRun.numericRow?.uniqueOpenCount).toBe(1);
    expect(afterDryRun.numericShards).toEqual({
      totalOpenCount: 3,
      uniqueOpenCount: 1,
      totalClickCount: 1,
      uniqueClickCount: 1,
    });
    expect(afterDryRun.undefShards).toEqual({
      totalOpenCount: 1,
      uniqueOpenCount: 0,
      totalClickCount: 0,
      uniqueClickCount: 0,
    });

    // Real run reconciles sharded counters to exact delivery totals and unsets legacy columns.
    await runBackfill(
      t,
      internal.migrations.backfillMarketingEmailShardedStats,
    );

    const readState = async () =>
      t.run(async (ctx) => ({
        numericRow: await ctx.db.get(
          'eventMarketingEmails',
          legacyNumericEmailId,
        ),
        undefRow: await ctx.db.get(
          'eventMarketingEmails',
          legacyUndefinedEmailId,
        ),
        cleanRow: await ctx.db.get('eventMarketingEmails', cleanZeroEmailId),
        numericShards: await readShardedMarketingEmailStats(
          ctx,
          legacyNumericEmailId,
        ),
        undefShards: await readShardedMarketingEmailStats(
          ctx,
          legacyUndefinedEmailId,
        ),
        cleanShards: await readShardedMarketingEmailStats(
          ctx,
          cleanZeroEmailId,
        ),
      }));

    const afterFirstRun = await readState();
    for (const row of [
      afterFirstRun.numericRow,
      afterFirstRun.undefRow,
      afterFirstRun.cleanRow,
    ]) {
      expect(row?.totalOpenCount).toBeUndefined();
      expect(row?.uniqueOpenCount).toBeUndefined();
      expect(row?.totalClickCount).toBeUndefined();
      expect(row?.uniqueClickCount).toBeUndefined();
    }
    expect(afterFirstRun.numericShards).toEqual({
      totalOpenCount: 5,
      uniqueOpenCount: 2,
      totalClickCount: 2,
      uniqueClickCount: 2,
    });
    expect(afterFirstRun.undefShards).toEqual({
      totalOpenCount: 3,
      uniqueOpenCount: 1,
      totalClickCount: 0,
      uniqueClickCount: 0,
    });
    expect(afterFirstRun.cleanShards).toEqual({
      totalOpenCount: 0,
      uniqueOpenCount: 0,
      totalClickCount: 0,
      uniqueClickCount: 0,
    });

    // Second run is a no-op.
    await runBackfill(
      t,
      internal.migrations.backfillMarketingEmailShardedStats,
    );
    const afterSecondRun = await readState();
    expect(afterSecondRun.numericShards).toEqual(afterFirstRun.numericShards);
    expect(afterSecondRun.undefShards).toEqual(afterFirstRun.undefShards);
    expect(afterSecondRun.cleanShards).toEqual(afterFirstRun.cleanShards);
  });
});

describe('magic link attribution migrations', () => {
  it('fills in redemption communities and corrects only the wrong member labels', async () => {
    const t = convexTest();
    const createUser = async (name: string) =>
      (await t.mutation(api.testing.users.createUserDirectly, {
        email: `${name}@example.com`,
        name,
      })) as Id<'users'>;
    const createCommunity = async (name: string) =>
      (await t.mutation(api.testing.communities.seedOrganizer, {
        name,
      })) as Id<'organizers'>;

    const usedThisCommunitysLink = await createUser('used-this-link');
    const usedAnotherCommunitysLink = await createUser('used-another-link');
    const community = await createCommunity('Attributed Community');
    const otherCommunity = await createCommunity('Other Community');

    for (const userId of [usedThisCommunitysLink, usedAnotherCommunitysLink]) {
      await t.mutation(api.testing.communities.seedCommunityAdmin, {
        userId,
        organizerId: community,
        grantedBy: userId,
      });
    }
    const seedOldRedemption = async (
      userId: Id<'users'>,
      organizerId: Id<'organizers'>,
    ) => {
      const {linkId} = await t.mutation(api.testing.magic_links.seedMagicLink, {
        createdBy: userId,
        organizerId,
      });
      return await t.mutation(
        api.testing.magic_links.seedRedemptionWithoutOrganizer,
        {magicLinkId: linkId, userId},
      );
    };
    const redemptionHere = await seedOldRedemption(
      usedThisCommunitysLink,
      community,
    );
    const redemptionElsewhere = await seedOldRedemption(
      usedAnotherCommunitysLink,
      otherCommunity,
    );

    const readState = async () =>
      await t.run(async (ctx) => {
        const readLabel = async (userId: Id<'users'>) =>
          (
            await ctx.db
              .query('organizer_user_directory')
              .withIndex('by_organizer_and_user', (q) =>
                q.eq('organizerId', community).eq('userId', userId),
              )
              .unique()
          )?.communityAccessSource;
        const readCommunity = async (id: Id<'magic_link_redemption_log'>) =>
          (await ctx.db.get('magic_link_redemption_log', id))?.organizerId ??
          null;
        return {
          redemptionHere: await readCommunity(redemptionHere),
          redemptionElsewhere: await readCommunity(redemptionElsewhere),
          labelForThisLink: await readLabel(usedThisCommunitysLink),
          labelForOtherLink: await readLabel(usedAnotherCommunitysLink),
        };
      });
    const beforeMigration = {
      redemptionHere: null,
      redemptionElsewhere: null,
      labelForThisLink: 'direct_member',
      labelForOtherLink: 'direct_member',
    };
    const afterMigration = {
      redemptionHere: community,
      redemptionElsewhere: otherCommunity,
      labelForThisLink: 'magic_link',
      labelForOtherLink: 'direct_member',
    };
    expect(await readState()).toEqual(beforeMigration);

    const attributionMigrations = [
      internal.migrations.backfillMagicLinkRedemptionOrganizers,
      internal.migrations.repairMagicLinkDirectoryLabels,
    ];
    for (const migration of attributionMigrations) {
      await expect(
        t.mutation(migration, {
          cursor: null,
          dryRun: true,
          batchSize: 100,
          oneBatchOnly: true,
        }),
      ).rejects.toThrow('DRY RUN');
    }
    expect(await readState()).toEqual(beforeMigration);

    for (const migration of attributionMigrations) {
      await runBackfill(t, migration);
    }
    expect(await readState()).toEqual(afterMigration);

    for (const migration of attributionMigrations) {
      await runBackfill(t, migration);
    }
    expect(await readState()).toEqual(afterMigration);
  });
});
