import {v} from 'convex/values';
import {
  action,
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
} from '../_generated/server';
import {
  orderFinancialEventKindValidator,
  ticketOrderKindValidator,
  ticketOrderStateValidator,
  ticketTierIdValidator,
} from '../lib/validators/ticketing';
import {
  beginCheckoutResultValidator,
  beginCheckoutSessionCreationResultValidator,
  checkoutSessionBindResultValidator,
  checkoutThemeModeValidator,
  checkoutSessionResultValidator,
  checkoutStatusValidator,
  listMyOrdersValidator,
  openOrderResultValidator,
  ticketOrderDocValidator,
} from '../lib/orders/validators';
import {
  beginCheckoutHandler,
  openHandler,
  openForGuestHandler,
  openResaleHandler,
  claimFreeTicketHandler,
  claimFreeTicketAsGuestHandler,
  startCheckoutHandler,
  syncCheckoutSessionHandler,
  getCheckoutStatusHandler,
  listMyOrdersHandler,
  getInternalHandler,
  normalizeTicketOrderIdHandler,
  getByCheckoutSessionIdHandler,
  getByStripePaymentIntentIdHandler,
  assertGuestCheckoutAccessHandler,
  beginCheckoutSessionCreationHandler,
  bindCheckoutSessionHandler,
  expireHandler,
  flagCheckoutForReviewHandler,
  sweepCheckoutSessionsHandler,
  releaseForPaymentFailureHandler,
  prepareStripeOrderSettlementHandler,
  completeReleasedOrderHandler,
  settlePaidOrderFromStripeHandler,
  markLateInvalidRefundedHandler,
  recordFinancialEventHandler,
  applyExternalRefundHandler,
  applyChargeRefundsHandler,
  cancelOpenOrdersForEventHandler,
  getHeldInventoryReconciliationHandler,
} from './_impl/core_handlers';

const checkoutFailureStageValidator = v.union(
  v.literal('account_setup'),
  v.literal('checkout_session'),
  v.literal('payment_intent'),
);

const resaleArgs = {
  eventId: v.id('events'),
  tier: ticketTierIdValidator,
  totalAmount: v.number(),
  acknowledgedPaidOrderId: v.optional(v.id('ticket_orders')),
};
const primaryArgs = {...resaleArgs, quantity: v.number()};
const guestArgs = {
  ...primaryArgs,
  sessionToken: v.string(),
  termsAccepted: v.boolean(),
};

export const beginCheckout = action({
  args: {
    purchase: v.union(
      v.object({kind: v.literal('primary'), ...primaryArgs}),
      v.object({kind: v.literal('guest'), ...guestArgs}),
      v.object({kind: v.literal('resale'), ...resaleArgs}),
    ),
    checkoutTheme: checkoutThemeModeValidator,
  },
  returns: beginCheckoutResultValidator,
  handler: beginCheckoutHandler,
});

export const open = mutation({
  args: primaryArgs,
  returns: openOrderResultValidator,
  handler: openHandler,
});

export const openForGuest = mutation({
  args: guestArgs,
  returns: openOrderResultValidator,
  handler: openForGuestHandler,
});

export const openResale = mutation({
  args: resaleArgs,
  returns: openOrderResultValidator,
  handler: openResaleHandler,
});

export const claimFreeTicket = mutation({
  args: {
    eventId: v.id('events'),
    quantity: v.number(),
    tier: ticketTierIdValidator,
    // Optional for rollout backward-compat: Convex deploys the backend before
    // the frontend, so already-open old tabs keep calling without this arg
    // until refreshed. An absent key behaves as a fresh claim (Convex still
    // runs each client call exactly once) while a new client supplies a UUID.
    idempotencyKey: v.optional(v.string()),
  },
  returns: v.object({success: v.boolean(), orderId: v.id('ticket_orders')}),
  handler: claimFreeTicketHandler,
});

export const claimFreeTicketAsGuest = mutation({
  args: {
    sessionToken: v.string(),
    eventId: v.id('events'),
    quantity: v.number(),
    tier: ticketTierIdValidator,
    termsAccepted: v.boolean(),
    // Optional for rollout backward-compat (see claimFreeTicket above).
    idempotencyKey: v.optional(v.string()),
  },
  returns: v.object({success: v.boolean(), orderId: v.id('ticket_orders')}),
  handler: claimFreeTicketAsGuestHandler,
});

export const startCheckout = action({
  args: {
    orderId: v.id('ticket_orders'),
    checkoutTheme: v.optional(checkoutThemeModeValidator),
    sessionToken: v.optional(v.string()),
  },
  returns: checkoutSessionResultValidator,
  handler: startCheckoutHandler,
});

export const syncCheckoutSession = action({
  args: {
    checkoutSessionId: v.string(),
    sessionToken: v.optional(v.string()),
  },
  returns: checkoutStatusValidator,
  handler: syncCheckoutSessionHandler,
});

export const getCheckoutStatus = query({
  args: {
    orderId: v.id('ticket_orders'),
    sessionToken: v.optional(v.string()),
  },
  returns: checkoutStatusValidator,
  handler: getCheckoutStatusHandler,
});

export const listMyOrders = query({
  args: {},
  returns: listMyOrdersValidator,
  handler: listMyOrdersHandler,
});

export const getInternal = internalQuery({
  args: {orderId: v.id('ticket_orders')},
  returns: v.union(ticketOrderDocValidator, v.null()),
  handler: getInternalHandler,
});

const inventoryHoldReconciliationValidator = v.object({
  eventId: v.id('events'),
  inventoryId: v.id('event_inventory'),
  title: v.string(),
  storedHeldCount: v.number(),
  openPrimaryHeldCount: v.number(),
  drift: v.number(),
});

export const getHeldInventoryReconciliation = internalQuery({
  args: {eventId: v.id('events')},
  returns: inventoryHoldReconciliationValidator,
  handler: getHeldInventoryReconciliationHandler,
});

/**
 * Validate a raw candidate string as a `ticket_orders` id.
 *
 * Called from Node-runtime webhook dispatch where we receive the candidate
 * from Stripe metadata / `client_reference_id` and have no access to the
 * Convex runtime's `ctx.db.normalizeId`. Returns `null` for any value that
 * isn't a well-formed id for this table, which lets the handler short-circuit
 * gracefully instead of letting `ctx.db.get(...)` throw and leave the
 * webhook claim row pending until the reaper.
 *
 * Prefer this over any custom "looks like an id" heuristic: production ids
 * are opaque 32-char base32 strings with no table suffix; fixture ids in
 * convex-test include a `;<tableName>` suffix. `normalizeId` handles both.
 */
export const normalizeTicketOrderId = internalQuery({
  args: {candidate: v.string()},
  returns: v.union(v.id('ticket_orders'), v.null()),
  handler: normalizeTicketOrderIdHandler,
});

export const getByCheckoutSessionId = internalQuery({
  args: {stripeCheckoutSessionId: v.string()},
  returns: v.union(ticketOrderDocValidator, v.null()),
  handler: getByCheckoutSessionIdHandler,
});

export const getByStripePaymentIntentId = internalQuery({
  args: {stripePaymentIntentId: v.string()},
  returns: v.union(ticketOrderDocValidator, v.null()),
  handler: getByStripePaymentIntentIdHandler,
});

export const assertGuestCheckoutAccess = internalQuery({
  args: {
    orderId: v.id('ticket_orders'),
    callerGuestSessionId: v.id('guest_sessions'),
    callerGuestSessionToken: v.string(),
    now: v.number(),
  },
  returns: v.null(),
  handler: assertGuestCheckoutAccessHandler,
});

export const beginCheckoutSessionCreation = internalMutation({
  args: {
    orderId: v.id('ticket_orders'),
    checkoutTheme: checkoutThemeModeValidator,
    eventName: v.string(),
    ticketDescription: v.string(),
    buyerEmail: v.optional(v.string()),
    minExpiresAtMs: v.number(),
    replaceStaleExpiresAtMs: v.optional(v.number()),
    callerGuestSessionId: v.optional(v.id('guest_sessions')),
    callerGuestSessionToken: v.optional(v.string()),
  },
  returns: beginCheckoutSessionCreationResultValidator,
  handler: beginCheckoutSessionCreationHandler,
});

export const bindCheckoutSession = internalMutation({
  args: {
    orderId: v.id('ticket_orders'),
    stripeCheckoutSessionId: v.string(),
    expiresAt: v.optional(v.number()),
    callerGuestSessionId: v.optional(v.id('guest_sessions')),
    callerGuestSessionToken: v.optional(v.string()),
  },
  returns: checkoutSessionBindResultValidator,
  handler: bindCheckoutSessionHandler,
});

export const flagCheckoutForReview = internalMutation({
  args: {orderId: v.id('ticket_orders'), stripeCheckoutSessionId: v.string()},
  returns: v.null(),
  handler: flagCheckoutForReviewHandler,
});

export const sweepCheckoutSessions = internalMutation({
  args: {},
  returns: v.null(),
  handler: sweepCheckoutSessionsHandler,
});

export const expire = internalMutation({
  args: {
    orderId: v.id('ticket_orders'),
    force: v.optional(v.boolean()),
    stripeCheckoutSessionId: v.optional(v.string()),
  },
  returns: v.null(),
  handler: expireHandler,
});

export const releaseForPaymentFailure = internalMutation({
  args: {
    orderId: v.id('ticket_orders'),
    errorCode: v.optional(v.string()),
    failureStage: v.optional(checkoutFailureStageValidator),
  },
  returns: v.null(),
  handler: releaseForPaymentFailureHandler,
});

const stripeOrderSettlementResultValidator = v.object({
  orderId: v.id('ticket_orders'),
  state: ticketOrderStateValidator,
  kind: ticketOrderKindValidator,
  expiresAt: v.number(),
  completedAt: v.optional(v.number()),
  releasedAt: v.optional(v.number()),
  outcome: v.union(
    v.literal('completed'),
    v.literal('refund_required'),
    v.literal('already_refunded'),
  ),
  eventId: v.optional(v.id('events')),
  refundedAmountCents: v.optional(v.number()),
  stripePaymentIntentId: v.optional(v.string()),
  stripeChargeId: v.optional(v.string()),
});

const stripeOrderSettlementArgs = {
  orderId: v.id('ticket_orders'),
  stripeCheckoutSessionId: v.optional(v.string()),
  stripePaymentIntentId: v.optional(v.string()),
  stripeChargeId: v.optional(v.string()),
  stripeEventId: v.optional(v.string()),
  note: v.optional(v.string()),
};

export const prepareStripeOrderSettlement = internalMutation({
  args: stripeOrderSettlementArgs,
  returns: stripeOrderSettlementResultValidator,
  handler: prepareStripeOrderSettlementHandler,
});

/**
 * Completes a released (expired) order of either kind. prepareStripeOrderSettlement
 * calls it through ctx.runMutation, so a throw rolls back every completion
 * write and the late-invalid refund commits alone.
 */
export const completeReleasedOrder = internalMutation({
  args: stripeOrderSettlementArgs,
  returns: v.null(),
  handler: completeReleasedOrderHandler,
});

export const settlePaidOrderFromStripe = internalAction({
  args: stripeOrderSettlementArgs,
  returns: checkoutStatusValidator,
  handler: settlePaidOrderFromStripeHandler,
});

export const markLateInvalidRefunded = internalMutation({
  args: {
    orderId: v.id('ticket_orders'),
    stripeRefundId: v.string(),
    stripeEventId: v.optional(v.string()),
    refundedAmountCents: v.number(),
    processorFeeCents: v.optional(v.number()),
    platformFeeCents: v.optional(v.number()),
    connectedAccountNetCents: v.optional(v.number()),
  },
  returns: v.null(),
  handler: markLateInvalidRefundedHandler,
});

export const recordFinancialEvent = internalMutation({
  args: {
    orderId: v.id('ticket_orders'),
    eventId: v.id('events'),
    kind: orderFinancialEventKindValidator,
    amountCents: v.optional(v.number()),
    stripePaymentIntentId: v.optional(v.string()),
    stripeChargeId: v.optional(v.string()),
    stripeRefundId: v.optional(v.string()),
    stripeDisputeId: v.optional(v.string()),
    stripeEventId: v.optional(v.string()),
    connectedAccountId: v.optional(v.string()),
    processorFeeCents: v.optional(v.number()),
    platformFeeCents: v.optional(v.number()),
    connectedAccountNetCents: v.optional(v.number()),
    note: v.optional(v.string()),
    occurredAt: v.optional(v.number()),
  },
  returns: v.null(),
  handler: recordFinancialEventHandler,
});

/** Records every live Stripe refund on an order's charge, given oldest first. */
export const applyChargeRefunds = internalMutation({
  args: {
    orderId: v.id('ticket_orders'),
    refunds: v.array(
      v.object({
        stripeRefundId: v.string(),
        amountCents: v.number(),
        // Stripe metadata, which anyone with access to the refund can edit.
        preferredTicketIds: v.array(v.string()),
        processorFeeCents: v.number(),
        platformFeeCents: v.number(),
        connectedAccountNetCents: v.number(),
      }),
    ),
  },
  returns: v.null(),
  handler: applyChargeRefundsHandler,
});

export const applyExternalRefund = internalMutation({
  args: {
    orderId: v.id('ticket_orders'),
    refundedAmountCents: v.number(),
    stripeRefundId: v.optional(v.string()),
    ledgerRefundAmountCents: v.optional(v.number()),
    ticketIdsToRefund: v.optional(v.array(v.id('tickets'))),
    refundedBy: v.optional(v.id('users')),
    lostProcessingFeeCents: v.optional(v.number()),
    processorFeeCents: v.optional(v.number()),
    platformFeeCents: v.optional(v.number()),
    connectedAccountNetCents: v.optional(v.number()),
    auditAction: v.optional(
      v.union(
        v.literal('payment.refund'),
        v.literal('payment.force-refund-all'),
        v.literal('ticket.refund'),
      ),
    ),
    auditSource: v.optional(v.string()),
  },
  returns: v.null(),
  handler: applyExternalRefundHandler,
});

export const cancelOpenOrdersForEvent = internalMutation({
  args: {eventId: v.id('events')},
  returns: v.number(),
  handler: cancelOpenOrdersForEventHandler,
});
