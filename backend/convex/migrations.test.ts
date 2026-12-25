import {describe, expect, it} from 'vitest';
import {convexTest} from './setup.testing';
import {api, internal} from './_generated/api';
import type {Id} from './_generated/dataModel';
import {digestBearerToken, tokenPrefix} from './lib/token_digests';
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
describe('email delivery flag cleanup migration', () => {
  it('dry-runs without committing, strips legacy flags, and is idempotent on rerun', async () => {
    const t = convexTest();
    const deliveryId = await t.mutation(
      api.testing.email.seedLegacyEmailDelivery,
      {
        emailId: 'legacy-email-1',
        recipient: 'buyer@example.com',
      },
    );

    await expect(
      t.mutation(internal.migrations.stripLegacyEmailDeliveryFlags, {
        cursor: null,
        dryRun: true,
        batchSize: 100,
        oneBatchOnly: true,
      }),
    ).rejects.toThrow('DRY RUN');

    const afterDryRun = await t.run(async (ctx) =>
      ctx.db.get('emailDeliveries', deliveryId),
    );
    expect(afterDryRun?.critical).toBe(true);
    expect(afterDryRun?.manual).toBe(true);
    expect(afterDryRun?.fallback).toBe(false);

    await runBackfill(t, internal.migrations.stripLegacyEmailDeliveryFlags);

    const afterRun = await t.run(async (ctx) =>
      ctx.db.get('emailDeliveries', deliveryId),
    );
    expect(afterRun?.critical).toBeUndefined();
    expect(afterRun?.manual).toBeUndefined();
    expect(afterRun?.fallback).toBeUndefined();
    expect(afterRun?.provider).toBe('resend');

    await runBackfill(t, internal.migrations.stripLegacyEmailDeliveryFlags);

    const afterRerun = await t.run(async (ctx) =>
      ctx.db.get('emailDeliveries', deliveryId),
    );
    expect(afterRerun).toEqual(afterRun);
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
