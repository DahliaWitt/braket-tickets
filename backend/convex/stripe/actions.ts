'use node';

/* eslint-disable @convex-dev/import-wrong-runtime -- Stripe actions run in the Node runtime and delegate to Node-only implementation helpers. */

import {action, internalAction} from '../_generated/server';
import {v} from 'convex/values';
import {
  checkoutStatusValidator,
  checkoutThemeModeValidator,
} from '../lib/orders/validators';
import {connectedAccountStatusFields} from '../lib/validators/stripe_connect';
import {
  backfillPaymentCapturedNetImpl,
  checkAccountStatusImpl,
  createAccountOnboardingLinkImpl,
  createAccountSessionImpl,
  createConnectedAccountImpl,
  ingestExternalPayoutByIdImpl,
  processScheduledPayoutsImpl,
  reconcileCheckoutSessionImpl,
  refreshConnectedAccountStatusImpl,
  startTicketOrderCheckoutSessionImpl,
  syncTicketOrderCheckoutSessionImpl,
  verifyAndProcessConnectWebhookImpl,
  verifyAndProcessV2EventNotificationImpl,
  verifyAndProcessWebhookImpl,
} from './_impl/actions';
import {
  releaseResaleMinimumImpl,
  startDailyPayoutsImpl,
} from './_impl/payout_settings';
import {
  reconcileOrderRefundsImpl,
  submitRefundRequestImpl,
} from './_impl/refunds';

export const startTicketOrderCheckoutSession = internalAction({
  args: {
    orderId: v.id('ticket_orders'),
    checkoutTheme: v.optional(checkoutThemeModeValidator),
    sessionToken: v.optional(v.string()),
  },
  returns: v.object({
    orderId: v.id('ticket_orders'),
    clientSecret: v.string(),
    stripeCheckoutSessionId: v.string(),
    expiresAt: v.number(),
    connectedAccountId: v.nullable(v.string()),
  }),
  handler: async (ctx, args) => {
    return await startTicketOrderCheckoutSessionImpl(ctx, args);
  },
});

export const reconcileCheckoutSession = internalAction({
  args: {orderId: v.id('ticket_orders')},
  returns: v.null(),
  handler: reconcileCheckoutSessionImpl,
});

export const syncTicketOrderCheckoutSession = internalAction({
  args: {
    checkoutSessionId: v.string(),
    sessionToken: v.optional(v.string()),
  },
  returns: checkoutStatusValidator,
  handler: async (ctx, args) => {
    return await syncTicketOrderCheckoutSessionImpl(ctx, args);
  },
});

export const submitRefundRequest = internalAction({
  args: {requestId: v.id('refund_requests')},
  returns: v.null(),
  handler: submitRefundRequestImpl,
});

/** Applies every refund Stripe has for an order's payment. Safe to repeat. */
export const reconcileOrderRefunds = internalAction({
  args: {orderId: v.id('ticket_orders')},
  returns: v.null(),
  handler: reconcileOrderRefundsImpl,
});

export const createConnectedAccount = action({
  args: {
    organizerId: v.id('organizers'),
  },
  returns: v.object({
    stripeConnectedAccountId: v.string(),
    alreadyExists: v.boolean(),
  }),
  handler: async (ctx, args) => {
    return await createConnectedAccountImpl(ctx, args);
  },
});

export const createAccountSession = action({
  args: {
    organizerId: v.id('organizers'),
    components: v.object({
      accountOnboarding: v.optional(v.boolean()),
      accountManagement: v.optional(v.boolean()),
      notificationBanner: v.optional(v.boolean()),
      payments: v.optional(v.boolean()),
      balances: v.optional(v.boolean()),
      documents: v.optional(v.boolean()),
    }),
  },
  returns: v.object({clientSecret: v.string()}),
  handler: async (ctx, args) => {
    return await createAccountSessionImpl(ctx, args);
  },
});

export const createAccountOnboardingLink = action({
  args: {
    organizerId: v.id('organizers'),
    returnOrigin: v.optional(v.string()),
  },
  returns: v.object({url: v.string()}),
  handler: async (ctx, args) => {
    return await createAccountOnboardingLinkImpl(ctx, args);
  },
});

export const checkAccountStatus = action({
  args: {
    organizerId: v.id('organizers'),
  },
  returns: v.object({
    ...connectedAccountStatusFields,
    chargeReady: v.boolean(),
    payoutReady: v.boolean(),
  }),
  handler: async (ctx, args) => {
    return await checkAccountStatusImpl(ctx, args);
  },
});

export const verifyAndProcessWebhook = internalAction({
  args: {payload: v.string(), signature: v.string()},
  returns: v.null(),
  handler: async (ctx, args) => {
    return await verifyAndProcessWebhookImpl(ctx, args);
  },
});

export const verifyAndProcessConnectWebhook = internalAction({
  args: {payload: v.string(), signature: v.string()},
  returns: v.null(),
  handler: async (ctx, args) => {
    return await verifyAndProcessConnectWebhookImpl(ctx, args);
  },
});

export const refreshConnectedAccountStatus = internalAction({
  args: {stripeConnectedAccountId: v.string()},
  returns: v.null(),
  handler: async (ctx, args) => {
    return await refreshConnectedAccountStatusImpl(ctx, args);
  },
});

export const verifyAndProcessV2EventNotification = internalAction({
  args: {payload: v.string(), signature: v.string()},
  returns: v.null(),
  handler: async (ctx, args) => {
    return await verifyAndProcessV2EventNotificationImpl(ctx, args);
  },
});

export const releaseResaleMinimum = internalAction({
  args: {organizerId: v.id('organizers')},
  returns: v.null(),
  handler: releaseResaleMinimumImpl,
});

export const startDailyPayouts = internalAction({
  args: {organizerId: v.id('organizers')},
  returns: v.null(),
  handler: startDailyPayoutsImpl,
});

export const processScheduledPayouts = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    return await processScheduledPayoutsImpl(ctx);
  },
});

/**
 * Operator repair tool (run from the Convex dashboard): register a payout
 * made in the Stripe dashboard whose payout.paid webhook was ignored.
 * Idempotent. Run BEFORE `backfillPaymentCapturedNet` on the same account.
 */
export const ingestExternalPayoutById = internalAction({
  args: {
    stripePayoutId: v.string(),
    connectedAccountId: v.string(),
  },
  returns: v.object({
    status: v.string(),
    amountCents: v.number(),
    ingested: v.boolean(),
  }),
  handler: async (ctx, args) => {
    return await ingestExternalPayoutByIdImpl(ctx, args);
  },
});

/**
 * Operator repair tool (run from the Convex dashboard): re-read charge
 * BalanceTransactions to enrich `payment_captured` rows missing
 * `connectedAccountNetCents`. Idempotent; safe to re-run.
 */
export const backfillPaymentCapturedNet = internalAction({
  args: {
    connectedAccountId: v.string(),
  },
  returns: v.object({
    scanned: v.number(),
    enriched: v.number(),
    skipped: v.number(),
    failed: v.number(),
  }),
  handler: async (ctx, args) => {
    return await backfillPaymentCapturedNetImpl(ctx, args);
  },
});
