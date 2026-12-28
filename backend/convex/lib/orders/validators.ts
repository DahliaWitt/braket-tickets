import {v} from 'convex/values';
import {literals, systemFields} from 'convex-helpers/validators';
import {
  callerTrustSourceValidator,
  disputeStatusValidator,
  stripeCheckoutSessionStateValidator,
  ticketOrderKindValidator,
  ticketOrderReleaseReasonValidator,
  ticketOrderStateValidator,
  ticketTierIdValidator,
  ticketTierPricingKindValidator,
} from '../../lib/validators/ticketing';

export type CheckoutThemeMode = 'light' | 'dark';

/**
 * Attempts before a parked refund confirmation stops being retried by the
 * cron. The initial in-transaction enqueue counts as attempt 1.
 */
export const REFUND_CONFIRMATION_MAX_ATTEMPTS = 6;

export const checkoutThemeModeValidator = literals('light', 'dark');

export const stripeCheckoutSessionRequestValidator = v.object({
  expiresAtMs: v.number(),
  checkoutTheme: checkoutThemeModeValidator,
  eventName: v.string(),
  ticketDescription: v.string(),
  buyerEmail: v.optional(v.string()),
});

/** `ticket_orders` table columns; schema.ts builds the table from these. */
export const ticketOrderFields = {
  /**
   * Exactly one of userId or guestSessionId must be populated.
   */
  userId: v.optional(v.id('users')),
  guestSessionId: v.optional(v.id('guest_sessions')),
  /**
   * Lowercased buyer email snapshotted at order open for guest orders.
   * Completion copies it onto issued tickets (`tickets.guestEmailLower`),
   * which anchors the per-email ticket cap. Snapshotted rather than read
   * from `guest_sessions` at completion time because the session row may
   * already be retired or erased (cleanup cron, re-entry hygiene, privacy
   * deletion) when a delayed payment settles.
   */
  guestEmailLower: v.optional(v.string()),
  eventId: v.id('events'),
  /**
   * - primary: consumes event_inventory heldCount while open
   * - resale: reserves a resale listing instead of primary inventory
   */
  kind: ticketOrderKindValidator,
  /**
   * Required for resale orders, absent for primary orders.
   */
  resaleListingId: v.optional(v.id('resale_listings')),
  /**
   * Primary orders may reserve multiple tickets. Resale orders are always 1.
   */
  quantity: v.number(),
  /** Id of the event ticket tier being bought. See `tickets.tier`. */
  tier: ticketTierIdValidator,
  /**
   * The tier's pricing kind when the order opened: `range` means the buyer
   * chose the amount. Price-spread stats read it so a later change to the
   * tier's pricing does not reclassify past sales. Absent on orders from
   * before it was recorded.
   */
  tierPricingKind: v.optional(ticketTierPricingKindValidator),
  /**
   * Snapshot of the buyer-visible amount in minor currency units (USD cents).
   */
  amountCents: v.number(),
  currency: v.literal('USD'),
  /**
   * Reservation / checkout state only. Do not encode refund or dispute state here.
   */
  state: ticketOrderStateValidator,
  /**
   * Populated when state === 'released'.
   */
  releaseReason: v.optional(ticketOrderReleaseReasonValidator),
  /**
   * Hard checkout hold expiration timestamp in ms since epoch.
   */
  expiresAt: v.number(),
  completedAt: v.optional(v.number()),
  releasedAt: v.optional(v.number()),
  /**
   * One Checkout Session per order. Used for idempotent embedded Checkout flows.
   */
  stripeCheckoutSessionId: v.optional(v.string()),
  /**
   * Durable Stripe Checkout Session lifecycle, independent of inventory hold
   * state (`state`). Absent on orders that never created a Stripe session and
   * on legacy rows written before this field existed.
   */
  stripeCheckoutSessionState: v.optional(stripeCheckoutSessionStateValidator),
  /**
   * Frozen parameters captured transactionally before `sessions.create` so
   * concurrent callers and retries send byte-identical params and reuse the
   * exact same Stripe idempotency key.
   */
  stripeCheckoutSessionRequest: v.optional(
    stripeCheckoutSessionRequestValidator,
  ),
  /**
   * Timestamp (ms) when `sweepCheckoutSessions` last queued reconciliation
   * for this order. Keeps the per-minute sweep from piling up duplicate jobs
   * on `stripePool` during transient Stripe slowness or outages.
   */
  lastCheckoutReconcileAttemptAt: v.optional(v.number()),
  stripePaymentIntentId: v.optional(v.string()),
  stripeChargeId: v.optional(v.string()),
  /**
   * Snapshot of the Stripe connected account that owns this order's
   * charge. Populated at order creation for third-party promoter orders so
   * refunds, webhook sync, and ledger recording can reach the correct
   * account via the `Stripe-Account` header without re-querying the
   * organizer. Null for platform-organizer orders (no Connect account).
   */
  connectedAccountId: v.optional(v.string()),
  /**
   * Snapshotted authorization/trust basis for auditability.
   */
  trustSource: callerTrustSourceValidator,
  trustViaOrganizerId: v.optional(v.id('organizers')),
  // ToS assent evidence for guest purchases (BRA-455)
  tosAcceptedAt: v.optional(v.number()),
  tosVersion: v.optional(v.string()),
  /**
   * Client-supplied idempotency key for free-ticket claims. A fresh key is
   * minted per claim attempt on the frontend and reused verbatim across the
   * Convex client's automatic mutation retries, so a genuine network retry
   * replays the same completed order while a deliberate new claim (a new
   * attempt, hence a new key) issues a fresh ticket. Absent on paid checkout
   * orders and on rows created before this field existed.
   */
  idempotencyKey: v.optional(v.string()),
};

/** Raw `ticket_orders` document, for internal functions that return it unstripped. */
export const ticketOrderDocValidator = v.object({
  ...systemFields('ticket_orders'),
  ...ticketOrderFields,
});

export const openOrderResultValidator = v.object({
  orderId: v.id('ticket_orders'),
  expiresAt: v.number(),
  state: ticketOrderStateValidator,
});

export const checkoutSessionResultValidator = v.object({
  orderId: v.id('ticket_orders'),
  clientSecret: v.string(),
  stripeCheckoutSessionId: v.string(),
  expiresAt: v.number(),
  /**
   * Connected account id when the checkout runs on a promoter's connected
   * account. Null for platform-owned events. The frontend passes this to
   * `loadStripe(publishableKey, {stripeAccount})` so Elements resolves on
   * the correct account.
   */
  connectedAccountId: v.union(v.string(), v.null()),
});

export const checkoutSessionBindResultValidator = v.object({
  bound: v.boolean(),
  orderId: v.id('ticket_orders'),
  clientSecret: v.string(),
  stripeCheckoutSessionId: v.string(),
  expiresAt: v.number(),
  connectedAccountId: v.union(v.string(), v.null()),
});

export const beginCheckoutSessionCreationResultValidator = v.union(
  v.object({
    kind: v.literal('bound'),
    stripeCheckoutSessionId: v.string(),
    expiresAt: v.number(),
    connectedAccountId: v.union(v.string(), v.null()),
  }),
  v.object({
    kind: v.literal('create'),
    request: stripeCheckoutSessionRequestValidator,
    expiresAt: v.number(),
    connectedAccountId: v.union(v.string(), v.null()),
  }),
);

export const checkoutStatusValidator = v.object({
  orderId: v.id('ticket_orders'),
  state: ticketOrderStateValidator,
  kind: ticketOrderKindValidator,
  expiresAt: v.number(),
  completedAt: v.optional(v.number()),
  releasedAt: v.optional(v.number()),
});

export const ticketOrderSummaryValidator = v.object({
  _id: v.id('ticket_orders'),
  eventId: v.id('events'),
  kind: ticketOrderKindValidator,
  state: ticketOrderStateValidator,
  quantity: v.number(),
  tier: ticketTierIdValidator,
  amountCents: v.number(),
  expiresAt: v.number(),
  completedAt: v.optional(v.number()),
  releasedAt: v.optional(v.number()),
  releaseReason: v.optional(ticketOrderReleaseReasonValidator),
});

export const listMyOrdersValidator = v.array(ticketOrderSummaryValidator);

export const orderDisputeStatusValidator = v.union(
  disputeStatusValidator,
  v.null(),
);

export const latestPaidOrderValidator = v.object({
  orderId: v.id('ticket_orders'),
  quantity: v.number(),
  completedAt: v.number(),
});

export const beginCheckoutResultValidator = v.union(
  v.object({
    kind: v.literal('checkout'),
    session: checkoutSessionResultValidator,
  }),
  v.object({kind: v.literal('already_paid'), order: latestPaidOrderValidator}),
  v.object({
    kind: literals('pending_confirmation', 'unconfirmed'),
    orderId: v.id('ticket_orders'),
    stripeCheckoutSessionId: v.string(),
  }),
);
