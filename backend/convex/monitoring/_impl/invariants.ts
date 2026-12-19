import {v, type Infer} from 'convex/values';
import type {QueryCtx} from '../../_generated/server';
import {REFUND_CONFIRMATION_MAX_ATTEMPTS} from '../../lib/orders/refund_confirmation';
import type {EmailDeliverySource} from '../../lib/validators/email_delivery';

type Db = QueryCtx['db'];

const MINUTE_MS = 60 * 1000;

/** How often the `ops health sweep` cron runs. */
export const OPS_HEALTH_SWEEP_INTERVAL_MINUTES = 15;

/**
 * Lookback for checks that alert on new failures rather than on a standing
 * state. Two sweep intervals, so a failure is reported by at least one sweep
 * even if a run is late, and stops being reported soon after.
 */
export const RECENT_FAILURE_LOOKBACK_MS =
  2 * OPS_HEALTH_SWEEP_INTERVAL_MINUTES * MINUTE_MS;

/**
 * Age past which a pending webhook claim counts as stuck. Twelve times the
 * 5-minute stale-reclaim window: a row this old has gone unprocessed for an
 * hour while Stripe retries it, even though the reaper only fails it at 96h.
 */
export const WEBHOOK_PENDING_ALERT_AGE_MS = 60 * MINUTE_MS;

/**
 * Extra time after `expiresAt` before an open order counts as stuck. The
 * scheduled `orders/core:expire` runs at `expiresAt + ORDER_RELEASE_GRACE_MS`
 * (2 minutes); the rest leaves room for scheduler lag.
 */
export const OPEN_ORDER_STUCK_GRACE_MS = 15 * MINUTE_MS;

export const EMAIL_FAILURE_WINDOW_MS = 60 * MINUTE_MS;

/** Non-bulk delivery failures in the last hour that count as a breach. */
export const EMAIL_FAILURE_THRESHOLD = 10;

/**
 * Bulk sends to member lists. Their bounces measure list quality, not system
 * health: one broadcast to a stale list could pass the threshold by itself.
 */
const BULK_EMAIL_SOURCES: ReadonlySet<EmailDeliverySource> = new Set([
  'broadcast',
  'announcement',
]);

/** Per-check row cap. Counts past it are reported as `capped`. */
export const INVARIANT_SCAN_CAP = 100;

/** Email failures are read raw and then filtered, so allow more rows. */
export const EMAIL_FAILURE_SCAN_CAP = 500;

export const opsInvariantNameValidator = v.union(
  v.literal('stripe_webhook_failed'),
  v.literal('stripe_webhook_stuck_pending'),
  v.literal('order_stuck_open'),
  v.literal('refund_confirmation_exhausted'),
  v.literal('email_delivery_failures'),
);

export type OpsInvariantName = Infer<typeof opsInvariantNameValidator>;

export interface OpsInvariantBreach {
  invariant: OpsInvariantName;
  /** Rows that break the invariant, up to the check's scan cap. */
  count: number;
  /** True when the scan cap was hit, so `count` is a lower bound. */
  capped: boolean;
  /** Runbook section that explains how to resolve the breach. */
  runbook: string;
}

const RUNBOOKS: Record<OpsInvariantName, string> = {
  stripe_webhook_failed:
    'docs/runbooks/payments.md#repair-stripe-webhook-processing',
  stripe_webhook_stuck_pending:
    'docs/runbooks/payments.md#repair-stripe-webhook-processing',
  order_stuck_open: 'docs/runbooks/payments.md#release-a-stuck-open-order',
  refund_confirmation_exhausted:
    'docs/runbooks/payments.md#buyer-refund-confirmation-email',
  email_delivery_failures:
    'docs/runbooks/email-delivery.md#restore-transactional-email-delivery',
};

function breach(
  invariant: OpsInvariantName,
  matches: number,
  cap: number,
): OpsInvariantBreach | null {
  if (matches === 0) return null;
  return {
    invariant,
    count: Math.min(matches, cap),
    capped: matches > cap,
    runbook: RUNBOOKS[invariant],
  };
}

async function checkFailedWebhooks(db: Db, now: number) {
  const rows = await db
    .query('stripe_webhook_events')
    .withIndex('by_status_and_failedAt', (q) =>
      q.eq('status', 'failed').gt('failedAt', now - RECENT_FAILURE_LOOKBACK_MS),
    )
    .take(INVARIANT_SCAN_CAP + 1);
  return breach('stripe_webhook_failed', rows.length, INVARIANT_SCAN_CAP);
}

async function checkStuckPendingWebhooks(db: Db, now: number) {
  const rows = await db
    .query('stripe_webhook_events')
    .withIndex('by_status_and_claimedAt', (q) =>
      q
        .eq('status', 'pending')
        .lt('claimedAt', now - WEBHOOK_PENDING_ALERT_AGE_MS),
    )
    .take(INVARIANT_SCAN_CAP + 1);
  return breach(
    'stripe_webhook_stuck_pending',
    rows.length,
    INVARIANT_SCAN_CAP,
  );
}

async function checkStuckOpenOrders(db: Db, now: number) {
  const rows = await db
    .query('ticket_orders')
    .withIndex('by_state_and_expiresAt', (q) =>
      q.eq('state', 'open').lt('expiresAt', now - OPEN_ORDER_STUCK_GRACE_MS),
    )
    .take(INVARIANT_SCAN_CAP + 1);
  return breach('order_stuck_open', rows.length, INVARIANT_SCAN_CAP);
}

async function checkExhaustedRefundConfirmations(db: Db) {
  const rows = await db
    .query('refundConfirmationRetries')
    .withIndex('by_attempts', (q) =>
      q.gte('attempts', REFUND_CONFIRMATION_MAX_ATTEMPTS),
    )
    .take(INVARIANT_SCAN_CAP + 1);
  return breach(
    'refund_confirmation_exhausted',
    rows.length,
    INVARIANT_SCAN_CAP,
  );
}

async function checkEmailDeliveryFailures(db: Db, now: number) {
  const rows = await db
    .query('emailDeliveryFailures')
    .withIndex('by_failedAt', (q) =>
      q.gt('failedAt', now - EMAIL_FAILURE_WINDOW_MS),
    )
    .order('desc')
    .take(EMAIL_FAILURE_SCAN_CAP);
  const failures = rows.filter((row) => !BULK_EMAIL_SOURCES.has(row.source));
  if (failures.length < EMAIL_FAILURE_THRESHOLD) return null;
  return {
    invariant: 'email_delivery_failures' as const,
    count: failures.length,
    capped: rows.length >= EMAIL_FAILURE_SCAN_CAP,
    runbook: RUNBOOKS.email_delivery_failures,
  };
}

/**
 * Check the business invariants whose breach persists in the database but
 * throws no error anywhere. Every read is one bounded index range.
 */
export async function findOpsInvariantBreaches(
  db: Db,
  now: number,
): Promise<OpsInvariantBreach[]> {
  const results = [
    await checkFailedWebhooks(db, now),
    await checkStuckPendingWebhooks(db, now),
    await checkStuckOpenOrders(db, now),
    await checkExhaustedRefundConfirmations(db),
    await checkEmailDeliveryFailures(db, now),
  ];
  return results.filter((result) => result !== null);
}
