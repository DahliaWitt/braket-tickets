import type {QueryCtx} from '../../_generated/server';
import {REFUND_CONFIRMATION_MAX_ATTEMPTS} from '../../lib/orders/validators';
import {
  EMAIL_DELIVERY_SOURCES,
  type EmailDeliverySource,
} from '../../lib/validators/email_delivery';
import {
  OPS_HEALTH_SWEEP_INTERVAL_MINUTES,
  type OpsInvariantName,
} from '../../lib/validators/ops_health';

type Db = QueryCtx['db'];

const MINUTE_MS = 60 * 1000;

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

/** A queued refund is retried every 15 minutes, so an hour means it is stuck. */
export const REFUND_QUEUED_ALERT_AGE_MS = 60 * MINUTE_MS;

/**
 * Stripe lets a refund wait 45 days for money. Braket promises buyers 30, so
 * someone has to look long before either runs out.
 */
export const REFUND_PENDING_ALERT_AGE_MS = 3 * 24 * 60 * MINUTE_MS;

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

/**
 * Sources the email check counts. Each is read through its own index range,
 * so a burst of bulk failures cannot push them out of a capped read.
 */
const COUNTED_EMAIL_SOURCES = EMAIL_DELIVERY_SOURCES.filter(
  (source) => !BULK_EMAIL_SOURCES.has(source),
);

/** Per-check row cap. Counts past it are reported as `capped`. */
export const INVARIANT_SCAN_CAP = 100;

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
  checkout_needs_review:
    'docs/runbooks/payments.md#review-an-unconfirmed-checkout',
  order_stuck_open: 'docs/runbooks/payments.md#release-a-stuck-open-order',
  refund_unresolved: 'docs/runbooks/payments.md#resolve-an-unpaid-refund',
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

const STUCK_OPEN_ORDER_SCAN_CAP = INVARIANT_SCAN_CAP * 4;

async function checkStuckOpenOrders(db: Db, now: number) {
  const rows = await db
    .query('ticket_orders')
    .withIndex('by_state_and_expiresAt', (q) =>
      q.eq('state', 'open').lt('expiresAt', now - OPEN_ORDER_STUCK_GRACE_MS),
    )
    .take(STUCK_OPEN_ORDER_SCAN_CAP);
  // Orders already flagged `needs_review` alert under `checkout_needs_review`,
  // which directs operators to verify Stripe before releasing the hold.
  const stuckCount = rows.filter(
    (order) => order.stripeCheckoutSessionState !== 'needs_review',
  ).length;
  return breach('order_stuck_open', stuckCount, INVARIANT_SCAN_CAP);
}

async function checkUnresolvedRefunds(db: Db, now: number) {
  let matches = 0;
  for (const [status, minAgeMs] of [
    ['failed', 0],
    ['queued', REFUND_QUEUED_ALERT_AGE_MS],
    ['pending', REFUND_PENDING_ALERT_AGE_MS],
  ] as const) {
    const rows = await db
      .query('refund_requests')
      .withIndex('by_status_and_statusChangedAt', (q) =>
        q.eq('status', status).lte('statusChangedAt', now - minAgeMs),
      )
      .take(INVARIANT_SCAN_CAP + 1);
    matches += rows.length;
  }
  return breach('refund_unresolved', matches, INVARIANT_SCAN_CAP);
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
  const windowStart = now - EMAIL_FAILURE_WINDOW_MS;
  const anyRecentFailure = await db
    .query('emailDeliveryFailures')
    .withIndex('by_failedAt', (q) => q.gt('failedAt', windowStart))
    .first();
  if (anyRecentFailure === null) return null;

  let matches = 0;
  for (const source of COUNTED_EMAIL_SOURCES) {
    const rows = await db
      .query('emailDeliveryFailures')
      .withIndex('by_source_and_failedAt', (q) =>
        q.eq('source', source).gt('failedAt', windowStart),
      )
      .take(INVARIANT_SCAN_CAP + 1 - matches);
    matches += rows.length;
    if (matches > INVARIANT_SCAN_CAP) break;
  }
  if (matches < EMAIL_FAILURE_THRESHOLD) return null;
  return breach('email_delivery_failures', matches, INVARIANT_SCAN_CAP);
}

const CHECKS: Record<
  OpsInvariantName,
  (db: Db, now: number) => Promise<OpsInvariantBreach | null>
> = {
  stripe_webhook_failed: checkFailedWebhooks,
  stripe_webhook_stuck_pending: checkStuckPendingWebhooks,
  order_stuck_open: checkStuckOpenOrders,
  async checkout_needs_review(db) {
    const rows = await db
      .query('ticket_orders')
      .withIndex('by_sessionState_and_expiresAt', (q) =>
        q.eq('stripeCheckoutSessionState', 'needs_review'),
      )
      .take(INVARIANT_SCAN_CAP + 1);
    return breach('checkout_needs_review', rows.length, INVARIANT_SCAN_CAP);
  },
  refund_unresolved: checkUnresolvedRefunds,
  refund_confirmation_exhausted: checkExhaustedRefundConfirmations,
  email_delivery_failures: checkEmailDeliveryFailures,
};

/**
 * Check one business invariant whose breach persists in the database but
 * throws no error anywhere. Every check reads bounded index ranges.
 * Returns null when the invariant holds.
 */
export function findOpsInvariantBreach(
  db: Db,
  invariant: OpsInvariantName,
  now: number,
): Promise<OpsInvariantBreach | null> {
  return CHECKS[invariant](db, now);
}
