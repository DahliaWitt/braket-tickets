import {cronJobs} from 'convex/server';
import {internal} from './_generated/api';
import {
  OPS_HEALTH_SWEEP_INTERVAL_MINUTES,
  OPS_INVARIANT_NAMES,
} from './lib/validators/ops_health';

const crons = cronJobs();

crons.interval(
  'reconcile overdue Stripe checkout sessions',
  {minutes: 1},
  internal.orders.core.sweepCheckoutSessions,
  {},
);

crons.interval(
  'cleanup old admin audit logs',
  {hours: 24},
  internal.communities.management.audit.cleanupOldAuditLogs,
  {},
);

crons.interval(
  'cleanup stale resale listings',
  {minutes: 30},
  internal.resale.listings.cleanupStaleResaleListings,
  {},
);

/**
 * Cleanup Expired Guest Sessions
 *
 * Runs every hour to retire guest sessions past their 24h hard expiry.
 * Unreferenced sessions are deleted; sessions still referenced by tickets,
 * orders, or magic-link redemption history are retired in place (`retiredAt`
 * stamped and credentials permanently cleared) so ownership/contact records
 * remain intact without re-scanning retained rows. Converted sessions
 * (`convertedToUserId` set) are preserved for the audit trail.
 *
 * @see convex/guest_sessions/core.ts - cleanupExpiredSessions
 */
crons.interval(
  'cleanup expired guest sessions',
  {hours: 1},
  internal.guest_sessions.core.cleanupExpiredSessions,
  {},
);

/**
 * Process Scheduled Stripe Payouts
 *
 * Runs daily to pay out event revenue to organizers via Stripe Connect.
 * Queries events that use Stripe, have passed their event date, and
 * have not yet been paid out. For each eligible event, schedules a
 * payout action that transfers available balance to the organizer's
 * connected bank account.
 *
 * @see convex/stripe/actions.ts - processScheduledPayouts for implementation
 * @see convex/stripe/connect.ts - payout eligibility helpers
 */
crons.interval(
  'process scheduled Stripe payouts',
  {hours: 24},
  internal.stripe.actions.processScheduledPayouts,
  {},
);

/**
 * Cleanup Stale Email Dedup Keys
 *
 * Runs every 6 hours to delete idempotency keys older than 24h from the
 * emailDedup table. Keys only need to survive long enough to guard against
 * client retries — after 24h they are safe to prune.
 *
 * @see convex/lib/email_dedup.ts - cleanupStaleEmailDedup for implementation
 */
crons.interval(
  'cleanup stale email dedup keys',
  {hours: 6},
  internal.lib.email_dedup.cleanupStaleEmailDedup,
  {},
);

/**
 * Retry Pending Refund Confirmations
 *
 * Runs every 15 minutes to re-enqueue refund confirmation emails whose
 * enqueue failed during refund state application. Rows stop being retried
 * after REFUND_CONFIRMATION_MAX_ATTEMPTS and stay for operator recovery.
 *
 * @see convex/orders/refund_confirmation_retries.ts
 */
crons.interval(
  'retry pending refund confirmations',
  {minutes: 15},
  internal.orders.refund_confirmation_retries.retryPendingRefundConfirmations,
  {},
);

/**
 * Cleanup Exhausted Refund Confirmation Retries
 *
 * Runs daily to delete parked refund confirmations that exhausted their
 * automatic retries more than 30 days ago (they hold recipient PII).
 *
 * @see convex/orders/refund_confirmation_retries.ts
 */
crons.interval(
  'cleanup exhausted refund confirmation retries',
  {hours: 24},
  internal.orders.refund_confirmation_retries
    .cleanupExhaustedRefundConfirmations,
  {},
);

/**
 * Send Daily Vetting Digest Emails
 *
 * Runs every hour to send digest emails to community admins who have configured
 * a daily digest for vetting form submissions. Each admin's digestHour (0–23 UTC)
 * determines which hourly run sends their email.
 */
crons.interval(
  'send daily vetting digests',
  {hours: 1},
  internal.marketing.digests.sendDailyDigests,
  {},
);

/**
 * Clean Up Old Email Delivery Records
 *
 * Runs daily to delete email delivery records older than 30 days,
 * preventing unbounded table growth. Processes at most 500 records per run.
 */
crons.interval(
  'cleanup old email delivery failures',
  {hours: 24},
  internal.email.email_delivery.cleanupOldFailures,
  {},
);

crons.interval(
  'cleanup old email delivery metadata',
  {hours: 24},
  internal.email.email_delivery.cleanupOldDeliveries,
  {},
);

crons.interval(
  'cleanup resend component email records',
  {hours: 24},
  internal.email.email_delivery.cleanupResendComponent,
  {},
);

/**
 * Reap Stale Stripe Webhook Claims
 *
 * Runs every 30 minutes to promote `stripe_webhook_events` rows that have
 * been stuck in `pending` past REAPER_FAILURE_TIMEOUT_MS (96h) to `failed`.
 * This bounds the lifetime of claims abandoned by crashed actions whose
 * Stripe retries also exhausted, surfacing them for operator inspection.
 *
 * Processes at most REAPER_BATCH_SIZE (100) rows per run to keep the
 * mutation's transaction bounded and predictable.
 *
 * @see convex/stripe/_impl/webhook_claims.ts - reapStaleWebhookClaims
 * @see convex/stripe/webhooks.ts - reapStaleStripeWebhookClaims
 */
crons.interval(
  'reap stale Stripe webhook claims',
  {minutes: 30},
  internal.stripe.webhooks.reapStaleStripeWebhookClaims,
  {},
);

/**
 * Cleanup Orphaned Storage Uploads
 *
 * Runs hourly to delete stored files that were never confirmed via
 * confirmUpload. Files older than 1 hour without a confirmedUploads
 * record are orphans from abandoned uploads or client crashes.
 * Sweeps the _storage creation-time index in bounded pages, advancing a
 * cursor and self-rescheduling so the confirmed-file backlog cannot starve
 * newer orphans.
 *
 * @see convex/storage/files.ts - _cleanupOrphanedUploads
 */
crons.interval(
  'cleanup orphaned storage uploads',
  {hours: 1},
  internal.storage.files._cleanupOrphanedUploads,
  {},
);

/**
 * Ops Health Sweep
 *
 * One cron per business invariant, each every 15 minutes. They check failures
 * that persist in the database but throw nothing: failed or stuck Stripe
 * webhook claims, open orders past their hold expiry, refund confirmations
 * that exhausted their retries, and a spike in email delivery failures.
 *
 * A run logs `[ERROR][ops-health] invariant breach: <name>` when its
 * invariant is broken. Convex streams the line to Axiom, which emails the
 * alert. Each invariant has its own cron so one failing check cannot stop the
 * others.
 *
 * @see convex/monitoring/ops_health.ts - checkOpsInvariant
 * @see convex/monitoring/_impl/invariants.ts - thresholds per invariant
 */
for (const invariant of OPS_INVARIANT_NAMES) {
  crons.interval(
    `ops health sweep: ${invariant}`,
    {minutes: OPS_HEALTH_SWEEP_INTERVAL_MINUTES},
    internal.monitoring.ops_health.checkOpsInvariant,
    {invariant},
  );
}

export default crons;
