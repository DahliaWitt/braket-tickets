import {Migrations} from '@convex-dev/migrations';
import {components, internal} from './_generated/api';
import type {DataModel} from './_generated/dataModel';
import {digestBearerToken, tokenPrefix} from './lib/token_digests';
import {stripePool} from './lib/resilience';
import {normalizeEmailOrNull} from './lib/validation';
import {getEventCheckInCount} from './lib/events/check_in_counter';
import {countOrganizerMembersExactFromAuthz} from './lib/authz';
import {reconcileOrganizerMemberCount} from './lib/communities/member_counter';
import {reconcileShardedMarketingEmailStats} from './lib/marketing_emails/stats_counter';
import {summarizeMarketingDeliveryStats} from './lib/marketing_emails/tracking';
import {resolveEventTicketTiers} from './lib/events/ticket_tiers';
import {validateTicketTiers} from '@shared/domain/ticket-tier';
import {calculateTicketTierCounts} from './lib/orders/inventory_reconciliation';

export const migrations = new Migrations<DataModel>(components.migrations);

export const backfillMagicLinkTokenDigests = migrations.define({
  table: 'magic_links',
  migrateOne: async (_ctx, link) => {
    if (!link.token) return {};
    return {
      tokenDigest:
        link.tokenDigest ?? (await digestBearerToken('magic_link', link.token)),
      tokenPrefix: link.tokenPrefix ?? tokenPrefix(link.token),
      token: undefined,
    };
  },
});

export const backfillAdminInviteTokenDigests = migrations.define({
  table: 'admin_invites',
  migrateOne: async (_ctx, invite) => {
    if (!invite.token) return {};
    return {
      tokenDigest:
        invite.tokenDigest ??
        (await digestBearerToken('admin_invite', invite.token)),
      tokenPrefix: invite.tokenPrefix ?? tokenPrefix(invite.token),
      token: undefined,
    };
  },
});

export const backfillGuestSessionTokenDigests = migrations.define({
  table: 'guest_sessions',
  migrateOne: async (_ctx, session) => {
    if (!session.sessionToken) return {};
    return {
      sessionTokenDigest:
        session.sessionTokenDigest ??
        (await digestBearerToken('guest_session', session.sessionToken)),
      sessionTokenPrefix:
        session.sessionTokenPrefix ?? tokenPrefix(session.sessionToken),
      sessionToken: undefined,
    };
  },
});

export const backfillUserMarketingUnsubscribeTokenDigests = migrations.define({
  table: 'marketingEmailPreferences',
  migrateOne: async (_ctx, preference) => {
    if (!preference.unsubToken) return {};
    return {
      unsubTokenDigest:
        preference.unsubTokenDigest ??
        (await digestBearerToken(
          'marketing_unsubscribe_user',
          preference.unsubToken,
        )),
      unsubTokenPrefix:
        preference.unsubTokenPrefix ?? tokenPrefix(preference.unsubToken),
      unsubToken: undefined,
    };
  },
});

export const backfillAddressMarketingUnsubscribeTokenDigests =
  migrations.define({
    table: 'emailAddressMarketingPreferences',
    migrateOne: async (_ctx, preference) => {
      if (!preference.unsubToken) return {};
      return {
        unsubTokenDigest:
          preference.unsubTokenDigest ??
          (await digestBearerToken(
            'marketing_unsubscribe_address',
            preference.unsubToken,
          )),
        unsubTokenPrefix:
          preference.unsubTokenPrefix ?? tokenPrefix(preference.unsubToken),
        unsubToken: undefined,
      };
    },
  });

export const backfillMarketingDeliveryTrackingTokenDigests = migrations.define({
  table: 'marketingEmailDeliveries',
  migrateOne: async (_ctx, delivery) => {
    return {
      ...(delivery.openToken
        ? {
            openTokenDigest:
              delivery.openTokenDigest ??
              (await digestBearerToken(
                'marketing_tracking_open',
                delivery.openToken,
              )),
            openTokenPrefix:
              delivery.openTokenPrefix ?? tokenPrefix(delivery.openToken),
            openToken: undefined,
          }
        : {}),
      ...(delivery.clickToken
        ? {
            clickTokenDigest:
              delivery.clickTokenDigest ??
              (await digestBearerToken(
                'marketing_tracking_click',
                delivery.clickToken,
              )),
            clickTokenPrefix:
              delivery.clickTokenPrefix ?? tokenPrefix(delivery.clickToken),
            clickToken: undefined,
          }
        : {}),
    };
  },
});

export const clearLegacyUserEmailChangeTokens = migrations.define({
  table: 'users',
  migrateOne: (_ctx, user) => {
    if (!user.emailChangeToken && !user.emailChangeTokenExpiry) return {};
    return {
      emailChangeToken: undefined,
      emailChangeTokenExpiry: undefined,
    };
  },
});

/**
 * Seeds `eventBroadcastDeliveries` from historical `emailDeliveries` rows so
 * pre-feature broadcasts are not re-sent to existing holders by the catch-up
 * path. `emailDeliveries` is pruned after 30 days (see
 * `email/email_delivery.ts` cleanupOldDeliveries), so only broadcasts sent
 * within that window are covered — run promptly after deploy. Inserts into a
 * sibling table; never patches the `emailDeliveries` row itself.
 */
export const backfillEventBroadcastDeliveries = migrations.define({
  table: 'emailDeliveries',
  migrateOne: async (ctx, delivery) => {
    if (delivery.source !== 'broadcast') return {};

    const broadcastId = ctx.db.normalizeId(
      'eventBroadcasts',
      delivery.sourceId,
    );
    if (!broadcastId) return {};
    const broadcast = await ctx.db.get('eventBroadcasts', broadcastId);
    if (!broadcast) return {};

    const email = normalizeEmailOrNull(delivery.recipient);
    if (!email) return {};

    const existing = await ctx.db
      .query('eventBroadcastDeliveries')
      .withIndex('by_broadcast_and_email', (q) =>
        q.eq('broadcastId', broadcastId).eq('email', email),
      )
      .first();
    if (existing) return {};

    await ctx.db.insert('eventBroadcastDeliveries', {
      broadcastId,
      eventId: broadcast.eventId,
      email,
      sentAt: delivery.sentAt,
      origin: 'backfill',
    });
    return {};
  },
});

/**
 * Moves events from the hardcoded pricing columns (`price`, sliding scale,
 * supporter default) to `ticketTiers`, then drops those columns. The derived
 * tiers reuse the ids 'regular' / 'notaflof' / 'supporter' that existing
 * orders and tickets already store, so those tables need no migration.
 * Idempotent. Until it has run, reads fall back to the same derivation
 * (`resolveEventTicketTiers`), so buyers see the same tiers before and after.
 */
export const backfillEventTicketTiers = migrations.define({
  table: 'events',
  migrateOne: (_ctx, event) => {
    const hasLegacyPricing =
      event.price !== undefined ||
      event.slidingScaleEnabled !== undefined ||
      event.slidingScaleMin !== undefined ||
      event.slidingScaleMax !== undefined ||
      event.supporterDefaultPrice !== undefined;
    if (event.ticketTiers !== undefined && !hasLegacyPricing) return {};

    const ticketTiers = resolveEventTicketTiers(event);
    const validationError = validateTicketTiers(ticketTiers);
    if (validationError) {
      throw new Error(
        `Derived invalid ticketTiers for event ${event._id}: ${validationError.message}`,
      );
    }

    return {
      ticketTiers,
      price: undefined,
      slidingScaleEnabled: undefined,
      slidingScaleMin: undefined,
      slidingScaleMax: undefined,
      supporterDefaultPrice: undefined,
    };
  },
});

/**
 * Rebuilds `event_inventory.tierCounts` from tickets and open orders so tier
 * limits and the "tier has tickets" guard see sales made before per-tier
 * counting existed. Counts what the live counters count (see
 * `calculateTicketTierCounts`). Overwrites rather than merges, so it is also
 * a repair tool. One event per transaction: each run reads all of that
 * event's valid, used, and refunded tickets.
 */
export const backfillInventoryTierCounts = migrations.define({
  table: 'event_inventory',
  batchSize: 1,
  migrateOne: async (ctx, inventory) => {
    return {
      tierCounts: await calculateTicketTierCounts(ctx, inventory.eventId, {
        knownSoldCount: inventory.soldCount,
      }),
    };
  },
});

/**
 * Rebuilds the `events.checkedInCount` baseline so that baseline plus sharded
 * counter equals the active `used` tickets. Fixes events whose scanned tickets
 * were force-refunded before `applyExternalRefund` maintained the count. The
 * baseline excludes scans the sharded counter already holds. One event per
 * transaction; returns `{}` when the baseline already matches so reruns are
 * no-ops. Can also be re-run with `{reset: true}` as a repair task.
 */
export const backfillEventCheckedInCount = migrations.define({
  table: 'events',
  batchSize: 1,
  migrateOne: async (ctx, event) => {
    let usedTicketCount = 0;
    const usedTickets = ctx.db
      .query('tickets')
      .withIndex('by_event_status', (q) =>
        q.eq('eventId', event._id).eq('status', 'used'),
      );
    for await (const _ticket of usedTickets) {
      usedTicketCount += 1;
    }
    const checkedInCount =
      usedTicketCount - (await getEventCheckInCount(ctx, event._id));
    if ((event.checkedInCount ?? 0) === checkedInCount) {
      return {};
    }
    return {checkedInCount};
  },
});

/**
 * Reconciles `@convex-dev/sharded-counter` for `eventMarketingEmails` against
 * the durable `marketingEmailDeliveries` ledger. One campaign per transaction;
 * idempotent and safe to re-run with `{reset: true}` as a drift repair task.
 */
export const backfillMarketingEmailShardedStats = migrations.define({
  table: 'eventMarketingEmails',
  batchSize: 1,
  migrateOne: async (ctx, email) => {
    const exactStats = await summarizeMarketingDeliveryStats(ctx.db, email._id);
    await reconcileShardedMarketingEmailStats(ctx, email._id, exactStats);
    return {};
  },
});

/**
 * Copies each redeemed link's community onto its redemption row, so the member
 * list can look attribution up by user and community. Rows whose link no longer
 * exists stay unset.
 */
export const backfillMagicLinkRedemptionOrganizers = migrations.define({
  table: 'magic_link_redemption_log',
  migrateOne: async (ctx, redemption) => {
    if (redemption.organizerId !== undefined) return {};
    const link = await ctx.db.get('magic_links', redemption.magicLinkId);
    return link ? {organizerId: link.organizerId} : {};
  },
});

/**
 * Reconciles each community's sharded direct-member counter against exact
 * `effectiveRoles` membership in authz. One organizer per transaction;
 * idempotent and safe to re-run with `{reset: true}` as a drift repair task.
 */
export const backfillOrganizerMemberCounts = migrations.define({
  table: 'organizers',
  batchSize: 1,
  migrateOne: async (ctx, organizer) => {
    const exactCount = await countOrganizerMembersExactFromAuthz(
      ctx,
      organizer._id,
    );
    await reconcileOrganizerMemberCount(ctx, organizer._id, exactCount);
    return {};
  },
});

/**
 * Deletes legacy `organizer_user_directory` projection rows (including copied
 * vetting `applicationAnswers`) after member listing moved directly onto authz.
 * Idempotent: once drained, subsequent runs are no-ops. Remove this migration
 * and the table definition in a Phase 2 PR after `lib:getStatus` reports
 * completion on both dev and production.
 */
export const clearOrganizerUserDirectory = migrations.define({
  table: 'organizer_user_directory',
  migrateOne: async (ctx, row) => {
    await ctx.db.delete('organizer_user_directory', row._id);
  },
});

/**
 * Deletes legacy `organizer_user_directory_rebuilds` job rows after the
 * directory projection was retired. Remove with the table in Phase 2.
 */
export const clearOrganizerUserDirectoryRebuilds = migrations.define({
  table: 'organizer_user_directory_rebuilds',
  migrateOne: async (ctx, row) => {
    await ctx.db.delete('organizer_user_directory_rebuilds', row._id);
  },
});

/**
 * Deletes legacy `organizer_user_directory_membership_propagations` job rows
 * after the directory projection was retired. Remove with the table in Phase 2.
 */
export const clearOrganizerUserDirectoryMembershipPropagations =
  migrations.define({
    table: 'organizer_user_directory_membership_propagations',
    migrateOne: async (ctx, row) => {
      await ctx.db.delete(
        'organizer_user_directory_membership_propagations',
        row._id,
      );
    },
  });

/**
 * Moves every connected organizer to daily payouts by Stripe. Remove with the
 * old payout code.
 */
export const startDailyPayouts = migrations.define({
  table: 'organizers',
  migrateOne: async (ctx, organizer) => {
    if (!organizer.stripeConnectedAccountId) return;
    await stripePool.enqueueAction(
      ctx,
      internal.stripe.actions.startDailyPayouts,
      {organizerId: organizer._id},
    );
  },
});

/**
 * Safe, idempotent migrations run automatically after `pnpm convex deploy`
 * in CI (`deploy.yml` and `deploy-preview.yml`). `@convex-dev/migrations`
 * tracks completion per migration, so subsequent deploys skip finished entries.
 */
export const runPostDeployMigrations = migrations.runner([
  internal.migrations.backfillEventCheckedInCount,
  internal.migrations.backfillMarketingEmailShardedStats,
  internal.migrations.backfillMagicLinkRedemptionOrganizers,
  internal.migrations.backfillOrganizerMemberCounts,
  internal.migrations.clearOrganizerUserDirectory,
  internal.migrations.clearOrganizerUserDirectoryRebuilds,
  internal.migrations.clearOrganizerUserDirectoryMembershipPropagations,
  internal.migrations.startDailyPayouts,
]);

/** Runs both custom-ticket-tier backfills in order. */
export const runTicketTierBackfills = migrations.runner([
  internal.migrations.backfillEventTicketTiers,
  internal.migrations.backfillInventoryTierCounts,
]);

export const runTokenDigestBackfills = migrations.runner([
  internal.migrations.backfillMagicLinkTokenDigests,
  internal.migrations.backfillAdminInviteTokenDigests,
  internal.migrations.backfillGuestSessionTokenDigests,
  internal.migrations.backfillUserMarketingUnsubscribeTokenDigests,
  internal.migrations.backfillAddressMarketingUnsubscribeTokenDigests,
  internal.migrations.backfillMarketingDeliveryTrackingTokenDigests,
  internal.migrations.clearLegacyUserEmailChangeTokens,
]);
