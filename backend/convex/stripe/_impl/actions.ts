'use node';

/* eslint-disable @convex-dev/import-wrong-runtime -- Stripe action implementations run in the Node runtime and compose Node-only Stripe helpers. */

import {
  formatTicketTierLineDescription,
  getTicketTierName,
} from '../../lib/events/ticket_tiers';
import type Stripe from 'stripe';
import type {ActionCtx} from '../../_generated/server';
import type {Doc, Id} from '../../_generated/dataModel';
import {internal} from '../../_generated/api';
import type {FunctionReturnType} from 'convex/server';
import type {CheckoutThemeMode} from '../../lib/orders/validators';
import {logger} from '../../lib/logger';
import {isOrderOwnedByIdentity} from '../../lib/access';
import {withRetry} from '../../lib/resilience';
import {
  ORDER_HOLD_EXPIRATION_MS,
  PAYOUT_BATCH_SIZE,
  PAYOUT_DELAY_MS,
  STRIPE_CHECKOUT_EXPIRY_BUFFER_MS,
} from '../../lib/constants';
import {
  ErrorMessages,
  getAppErrorCode,
  throwAppError,
  throwInvalidInput,
  throwInvalidState,
  throwNotFound,
  throwUnauthenticated,
  throwUnauthorized,
} from '../../lib/errors';
import {throwPaymentAppError} from '../../lib/payment_errors';
import {assertPaidOrderMinAmount} from '../../lib/payments/pricing';
import {isTestEnvironment, isUnitTestRuntime} from '../../lib/environment';
import {resolveSiteUrl} from '../../lib/site_url';
import {
  MAX_REFUND_METADATA_TICKETS,
  REFUND_TICKETS_METADATA_KEY,
} from '../../lib/payments/refunds';
import {summarizeStripeError} from '../../lib/stripe';
import {
  extractOrderIdFromCheckoutSession,
  getStripeClient,
} from '../../lib/stripe_node';
import {
  getOrganizerChargeReadiness,
  isOrganizerChargeReady,
  isOrganizerPayoutReady,
} from '../../lib/stripe_connect_state';
import {
  createAccountSession as createAccountSessionSdk,
  createV2AccountOnboardingLink,
  createV2ConnectedAccount,
  ensureManualPayoutSettings,
  ensurePaymentMethodDomain,
  checkConnectedAccountStatus,
} from './accounts';
import {
  createDirectChargeCheckoutSession,
  createPlatformCheckoutSession,
  retrieveCheckoutSessionWithBalance,
  closeCheckoutSession,
} from './checkout';
import {
  buildPayoutPlan,
  computeEventSettlements,
  computeLedgerTrustGate,
} from './payouts';
import {PENDING_BATCH_RECOVERY_AGE_MS} from './connect';
import {
  extractBalanceTransactionLedgerFields,
  isChargeBalanceTransactionUnavailableError,
  recordPaymentCaptured,
  resolveExpandedBalanceTransaction,
} from './settlement';
import type {OnboardingStatus} from '../../lib/validators/stripe_connect';
import {dispatchStripeEvent} from './webhook_dispatch';
import {
  resolveCallerIdentityAction,
  type CallerIdentity,
} from '../../lib/caller_identity';

type TicketOrderDoc = Doc<'ticket_orders'>;
type StripeOrganizer = NonNullable<
  FunctionReturnType<typeof internal.stripe.connect.getOrganizerInternal>
>;
type StripeConnectedOrganizer = StripeOrganizer & {
  stripeConnectedAccountId: string;
};
type OrganizerCheckoutReadinessFailure = Exclude<
  ReturnType<typeof getOrganizerChargeReadiness>,
  {ok: true}
>['code'];

const REFUND_BALANCE_TRANSACTION_MAX_ATTEMPTS = 4;
const REFUND_BALANCE_TRANSACTION_INITIAL_BACKOFF_MS = 500;

export type TicketOrderCheckoutSessionResult = {
  orderId: Id<'ticket_orders'>;
  clientSecret: string;
  stripeCheckoutSessionId: string;
  expiresAt: number;
  connectedAccountId: string | null;
};

export type TicketOrderCheckoutStatus = {
  orderId: Id<'ticket_orders'>;
  state: 'open' | 'completed' | 'released';
  kind: 'primary' | 'resale';
  expiresAt: number;
  completedAt?: number;
  releasedAt?: number;
};

function toTicketOrderCheckoutStatus(
  order: TicketOrderDoc,
): TicketOrderCheckoutStatus {
  return {
    orderId: order._id,
    state: order.state,
    kind: order.kind,
    expiresAt: order.expiresAt,
    completedAt: order.completedAt,
    releasedAt: order.releasedAt,
  };
}

function assertOrderOwnership(
  identity: CallerIdentity,
  order: {
    userId?: Id<'users'>;
    guestSessionId?: Id<'guest_sessions'>;
  },
): void {
  if (!isOrderOwnedByIdentity(order, identity)) {
    throwUnauthorized();
  }
}

async function resolveOwnedOrderForCheckout(
  ctx: ActionCtx,
  args: {
    orderId: Id<'ticket_orders'>;
    sessionToken?: string;
  },
): Promise<{
  identity: CallerIdentity;
  order: TicketOrderDoc;
}> {
  const identity = await resolveCallerIdentityAction(ctx, args.sessionToken);
  const order = await ctx.runQuery(internal.orders.core.getInternal, {
    orderId: args.orderId,
  });
  if (!order) {
    throwNotFound('Order');
  }
  assertOrderOwnership(identity, order);
  return {identity, order};
}

async function resolveStripeCallerUserId(ctx: ActionCtx): Promise<Id<'users'>> {
  const userId = await ctx.runQuery(
    internal.lib.auth_helpers.getAuthUserIdInternal,
    {},
  );
  if (!userId) {
    throwUnauthenticated();
  }
  return userId;
}

async function requireStripeOrganizerAccess(
  ctx: ActionCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
): Promise<void> {
  const canManageCommunity = await ctx.runQuery(
    internal.lib.access._isCommunityAdminOrRoot,
    {userId, organizerId},
  );
  if (!canManageCommunity) {
    throwUnauthorized();
  }
}

async function requireStripeOrganizer(
  ctx: ActionCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
): Promise<StripeOrganizer> {
  const organizer = await ctx.runQuery(
    internal.stripe.connect.getOrganizerInternal,
    {organizerId},
  );
  if (!organizer) {
    throwNotFound('Organizer');
  }
  await requireStripeOrganizerAccess(ctx, userId, organizerId);
  return organizer;
}

async function requireStripeConnectedOrganizer(
  ctx: ActionCtx,
  userId: Id<'users'>,
  organizerId: Id<'organizers'>,
): Promise<StripeConnectedOrganizer> {
  const organizer = await requireStripeOrganizer(ctx, userId, organizerId);
  if (!organizer.stripeConnectedAccountId) {
    throwInvalidState(
      ErrorMessages.INVALID_STATE(
        'organizer does not have a Stripe account. create one first',
      ),
    );
  }
  return {
    ...organizer,
    stripeConnectedAccountId: organizer.stripeConnectedAccountId,
  };
}

async function resolveOrderFromCheckoutSession(
  ctx: ActionCtx,
  checkoutSessionId: string,
): Promise<TicketOrderDoc | null> {
  const direct = await ctx.runQuery(
    internal.orders.core.getByCheckoutSessionId,
    {
      stripeCheckoutSessionId: checkoutSessionId,
    },
  );
  if (direct) {
    return direct;
  }
  return null;
}

function getCheckoutSessionClientSecret(
  session: Stripe.Checkout.Session,
): string {
  if (!session.client_secret) {
    throwInvalidState(
      ErrorMessages.INVALID_STATE(
        'checkout session did not include an embedded client secret',
      ),
    );
  }
  return session.client_secret;
}

function paymentSetupMessage(code: OrganizerCheckoutReadinessFailure): string {
  return code === 'ORGANIZER_STRIPE_NOT_CONNECTED'
    ? 'Organizer has not connected a Stripe account.'
    : code === 'ORGANIZER_STRIPE_CHARGES_DISABLED'
      ? 'Organizer Stripe account is not enabled for charges yet.'
      : 'Organizer Stripe account onboarding is incomplete.';
}

async function refreshConnectedOrganizerForCheckout(
  ctx: ActionCtx,
  organizer: StripeOrganizer,
): Promise<StripeOrganizer> {
  if (organizer.isPlatformOrganizer || !organizer.stripeConnectedAccountId) {
    return organizer;
  }

  const stripeConnectedAccountId = organizer.stripeConnectedAccountId;
  let status: Awaited<ReturnType<typeof checkConnectedAccountStatus>>;
  try {
    status = await withRetry(
      () => checkConnectedAccountStatus(stripeConnectedAccountId),
      {
        onRetry: (attempt, error) => {
          logger.warn(
            'stripe',
            `Checkout account status refresh retry ${attempt}`,
            summarizeStripeError(error),
            {stripeConnectedAccountId},
          );
        },
      },
    );
  } catch (error: unknown) {
    logger.error(
      'stripe',
      'Checkout account status refresh failed',
      summarizeStripeError(error),
      {stripeConnectedAccountId},
    );
    await ctx.runMutation(
      internal.stripe.connect.updateOrganizerFromStripeAccount,
      {
        stripeConnectedAccountId,
        onboardingStatus: 'in_progress',
        chargesEnabled: false,
        payoutsEnabled: false,
        currentlyDue: ['Unable to verify Stripe account status'],
      },
    );
    return {
      ...organizer,
      stripeOnboardingStatus: 'in_progress',
      stripeChargesEnabled: false,
      stripePayoutsEnabled: false,
      stripeCurrentlyDue: ['Unable to verify Stripe account status'],
    };
  }

  await ctx.runMutation(
    internal.stripe.connect.updateOrganizerFromStripeAccount,
    {
      stripeConnectedAccountId,
      onboardingStatus: status.onboardingStatus,
      chargesEnabled: status.chargesEnabled,
      payoutsEnabled: status.payoutsEnabled,
      currentlyDue: status.currentlyDue,
    },
  );

  return {
    ...organizer,
    stripeOnboardingStatus: status.onboardingStatus,
    stripeChargesEnabled: status.chargesEnabled,
    stripePayoutsEnabled: status.payoutsEnabled,
    stripeCurrentlyDue: status.currentlyDue,
  };
}

async function releaseCheckoutOrderForRestart(
  ctx: ActionCtx,
  orderId: Id<'ticket_orders'>,
  failure: {
    errorCode: string;
    failureStage: 'account_setup' | 'checkout_session';
  },
): Promise<void> {
  await ctx.runMutation(internal.orders.core.releaseForPaymentFailure, {
    orderId,
    errorCode: failure.errorCode,
    failureStage: failure.failureStage,
  });
}

function isStaleCheckoutExpiryError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const statusCode =
    'statusCode' in error && typeof error.statusCode === 'number'
      ? error.statusCode
      : undefined;
  const message =
    'message' in error && typeof error.message === 'string'
      ? error.message
      : '';
  return (
    statusCode === 400 &&
    /expires_at/i.test(message) &&
    /30 minutes/i.test(message)
  );
}

async function bestEffortExpireUnboundSession(
  stripe: Stripe,
  checkoutSessionId: string,
  connectedAccountId: string | null,
): Promise<void> {
  const opts: Stripe.RequestOptions | undefined = connectedAccountId
    ? {stripeAccount: connectedAccountId}
    : undefined;
  try {
    await stripe.checkout.sessions.expire(checkoutSessionId, {}, opts);
  } catch (error: unknown) {
    logger.warn(
      'stripe',
      'Failed to expire unbound Stripe Checkout Session',
      summarizeStripeError(error),
      {checkoutSessionId, connectedAccountId},
    );
  }
}

async function resolveBoundCheckoutSession(
  ctx: ActionCtx,
  args: {
    orderId: Id<'ticket_orders'>;
    checkoutSessionId: string;
    expiresAt: number;
    connectedAccountId: string | null;
    assertGuestCheckoutAccess: () => Promise<void>;
  },
): Promise<TicketOrderCheckoutSessionResult> {
  if (isTestEnvironment()) {
    await args.assertGuestCheckoutAccess();
    return {
      orderId: args.orderId,
      clientSecret: `${args.checkoutSessionId}_secret_mock`,
      stripeCheckoutSessionId: args.checkoutSessionId,
      expiresAt: args.expiresAt,
      connectedAccountId: args.connectedAccountId,
    };
  }

  const stripe = getStripeClient();
  const retrieveOptions: Stripe.RequestOptions | undefined =
    args.connectedAccountId
      ? {stripeAccount: args.connectedAccountId}
      : undefined;
  const existingSession: Stripe.Response<Stripe.Checkout.Session> =
    await withRetry(
      (): Promise<Stripe.Response<Stripe.Checkout.Session>> =>
        stripe.checkout.sessions.retrieve(
          args.checkoutSessionId,
          {},
          retrieveOptions,
        ),
      {
        onRetry: (attempt, error) => {
          logger.warn(
            'stripe',
            `Checkout session retrieve retry ${attempt}`,
            error,
          );
        },
      },
    );

  await args.assertGuestCheckoutAccess();

  if (existingSession.status === 'complete') {
    throwPaymentAppError(
      'ORDER_PAYMENT_CONFIRMING',
      'Your payment is being confirmed. Refresh to check your tickets before paying again.',
      {
        orderId: args.orderId,
        stripeCheckoutSessionId: existingSession.id,
      },
    );
  }

  if (existingSession.status === 'expired') {
    await ctx.runMutation(internal.orders.core.expire, {
      orderId: args.orderId,
      force: true,
      stripeCheckoutSessionId: existingSession.id,
    });
    throwPaymentAppError('RESERVATION_EXPIRED', 'This reservation has expired');
  }

  if (existingSession.status !== 'open') {
    throwPaymentAppError(
      'INVALID_STATE',
      'This checkout session is no longer available',
    );
  }

  // Always reuse an open bound session regardless of checkout theme so every
  // order maps to at most one Stripe Checkout Session.
  return {
    orderId: args.orderId,
    clientSecret: getCheckoutSessionClientSecret(existingSession),
    stripeCheckoutSessionId: existingSession.id,
    expiresAt: args.expiresAt,
    connectedAccountId: args.connectedAccountId,
  };
}

export async function startTicketOrderCheckoutSessionImpl(
  ctx: ActionCtx,
  args: {
    orderId: Id<'ticket_orders'>;
    checkoutTheme?: CheckoutThemeMode;
    sessionToken?: string;
  },
): Promise<TicketOrderCheckoutSessionResult> {
  const {identity, order} = await resolveOwnedOrderForCheckout(ctx, args);
  const checkoutTheme = args.checkoutTheme ?? 'light';
  if (order.state !== 'open') {
    throwPaymentAppError(
      'ORDER_NOT_OPEN',
      'This reservation is no longer open',
    );
  }
  if (order.expiresAt <= Date.now()) {
    throwPaymentAppError('RESERVATION_EXPIRED', 'This reservation has expired');
  }
  assertPaidOrderMinAmount(order.amountCents);

  const safeExpiresAtMs = Math.max(
    order.expiresAt,
    Date.now() + ORDER_HOLD_EXPIRATION_MS + STRIPE_CHECKOUT_EXPIRY_BUFFER_MS,
  );
  const orderConnectedAccountId = order.connectedAccountId ?? null;
  const assertGuestCheckoutAccess = async () => {
    if (identity.type !== 'guest') return;
    if (!args.sessionToken) {
      throwPaymentAppError(
        'RESERVATION_EXPIRED',
        'Guest session is invalid or expired',
      );
    }
    await ctx.runQuery(internal.orders.core.assertGuestCheckoutAccess, {
      orderId: order._id,
      callerGuestSessionId: identity.guestSessionId,
      callerGuestSessionToken: args.sessionToken,
      now: Date.now(),
    });
  };
  const guestBindArgs =
    identity.type === 'guest'
      ? {
          callerGuestSessionId: identity.guestSessionId,
          callerGuestSessionToken: args.sessionToken,
        }
      : {};

  if (order.stripeCheckoutSessionId) {
    return await resolveBoundCheckoutSession(ctx, {
      orderId: order._id,
      checkoutSessionId: order.stripeCheckoutSessionId,
      expiresAt: order.expiresAt,
      connectedAccountId: orderConnectedAccountId,
      assertGuestCheckoutAccess,
    });
  }

  const event = await ctx.runQuery(internal.events.management.getInternal, {
    id: order.eventId,
  });
  if (!event) {
    throwNotFound('Event');
  }
  if (event.status === 'cancelled') {
    throwPaymentAppError(
      'EVENT_UNAVAILABLE',
      'This event is no longer available for checkout',
    );
  }

  const ticketDescription = formatTicketTierLineDescription(
    getTicketTierName(event.ticketTiers, order.tier),
    order.kind,
  );

  if (!isTestEnvironment()) {
    const loadedOrganizer = await ctx.runQuery(
      internal.stripe.connect.getOrganizerInternal,
      {
        organizerId: event.organizerId,
      },
    );
    if (!loadedOrganizer) {
      throwNotFound('Organizer');
    }
    const organizer = await refreshConnectedOrganizerForCheckout(
      ctx,
      loadedOrganizer,
    );

    if (organizer.isPlatformOrganizer) {
      if (orderConnectedAccountId !== null) {
        await releaseCheckoutOrderForRestart(ctx, order._id, {
          errorCode: 'connected_account_mismatch',
          failureStage: 'checkout_session',
        });
        throwPaymentAppError(
          'ORDER_CONNECTED_ACCOUNT_MISMATCH',
          'Order was opened under a different Stripe account. Please restart checkout.',
        );
      }
    } else {
      const readiness = getOrganizerChargeReadiness(organizer);
      if (!readiness.ok) {
        await releaseCheckoutOrderForRestart(ctx, order._id, {
          errorCode: readiness.code.toLowerCase(),
          failureStage: 'account_setup',
        });
        throwPaymentAppError(
          readiness.code,
          paymentSetupMessage(readiness.code),
        );
      }
      if (organizer.stripeConnectedAccountId !== orderConnectedAccountId) {
        await releaseCheckoutOrderForRestart(ctx, order._id, {
          errorCode: 'connected_account_mismatch',
          failureStage: 'checkout_session',
        });
        throwPaymentAppError(
          'ORDER_CONNECTED_ACCOUNT_MISMATCH',
          'Order was opened under a different Stripe account. Please restart checkout.',
        );
      }
    }
  }
  // Freeze Stripe request parameters transactionally before creating the
  // session so concurrent callers and retries send byte-identical params and
  // converge on the exact same Stripe idempotency key.
  const creation = await ctx.runMutation(
    internal.orders.core.beginCheckoutSessionCreation,
    {
      orderId: order._id,
      checkoutTheme,
      eventName: event.title,
      ticketDescription,
      buyerEmail: identity.email,
      minExpiresAtMs: safeExpiresAtMs,
      ...guestBindArgs,
    },
  );
  if (creation.kind === 'bound') {
    return await resolveBoundCheckoutSession(ctx, {
      orderId: order._id,
      checkoutSessionId: creation.stripeCheckoutSessionId,
      expiresAt: creation.expiresAt,
      connectedAccountId: creation.connectedAccountId,
      assertGuestCheckoutAccess,
    });
  }

  if (isTestEnvironment()) {
    const mockSessionId = `cs_test_${order._id}_${Date.now()}`;
    const bound = await ctx.runMutation(
      internal.orders.core.bindCheckoutSession,
      {
        orderId: order._id,
        stripeCheckoutSessionId: mockSessionId,
        expiresAt: creation.expiresAt,
        ...guestBindArgs,
      },
    );
    return {
      orderId: order._id,
      clientSecret: `${bound.stripeCheckoutSessionId}_secret_mock`,
      stripeCheckoutSessionId: bound.stripeCheckoutSessionId,
      expiresAt: bound.expiresAt,
      connectedAccountId: bound.connectedAccountId,
    };
  }

  const createStripeSession = (request: typeof creation.request) => {
    const params = {
      ...request,
      orderId: order._id,
      amountCents: order.amountCents,
      quantity: order.quantity,
      metadata: {orderId: order._id, kind: order.kind, eventId: order.eventId},
    };
    return withRetry(
      () =>
        orderConnectedAccountId
          ? createDirectChargeCheckoutSession({
              ...params,
              connectedAccountId: orderConnectedAccountId,
            })
          : createPlatformCheckoutSession(params),
      {
        onRetry: (attempt, error) => {
          logger.warn(
            'stripe',
            `Checkout session create retry ${attempt}`,
            summarizeStripeError(error),
          );
        },
      },
    );
  };

  let activeCreation = creation;
  let sessionResult: Awaited<ReturnType<typeof createStripeSession>>;
  try {
    sessionResult = await createStripeSession(activeCreation.request);
  } catch (error: unknown) {
    // Always try the original frozen request + idempotency key first so an
    // ambiguous timeout can replay a session Stripe already created. Only if
    // Stripe rejects `expires_at` as inside its 30-minute minimum (proving no
    // session was cached under that key) refresh the expiry once and retry.
    if (!isStaleCheckoutExpiryError(error)) {
      throw error;
    }
    const refreshedMinExpiresAtMs =
      Date.now() + ORDER_HOLD_EXPIRATION_MS + STRIPE_CHECKOUT_EXPIRY_BUFFER_MS;
    const refreshed = await ctx.runMutation(
      internal.orders.core.beginCheckoutSessionCreation,
      {
        orderId: order._id,
        checkoutTheme,
        eventName: event.title,
        ticketDescription,
        buyerEmail: identity.email,
        minExpiresAtMs: refreshedMinExpiresAtMs,
        replaceStaleExpiresAtMs: activeCreation.request.expiresAtMs,
        ...guestBindArgs,
      },
    );
    if (refreshed.kind === 'bound') {
      return await resolveBoundCheckoutSession(ctx, {
        orderId: order._id,
        checkoutSessionId: refreshed.stripeCheckoutSessionId,
        expiresAt: refreshed.expiresAt,
        connectedAccountId: refreshed.connectedAccountId,
        assertGuestCheckoutAccess,
      });
    }
    activeCreation = refreshed;
    sessionResult = await createStripeSession(activeCreation.request);
  }

  let boundResult: FunctionReturnType<
    typeof internal.orders.core.bindCheckoutSession
  >;
  try {
    boundResult = await ctx.runMutation(
      internal.orders.core.bindCheckoutSession,
      {
        orderId: order._id,
        stripeCheckoutSessionId: sessionResult.checkoutSessionId,
        expiresAt: activeCreation.expiresAt,
        ...guestBindArgs,
      },
    );
  } catch (error: unknown) {
    // If the order closed while Stripe was creating the session, expire the
    // unbound session so its client_secret can never be paid. Leave guest
    // token rotation errors untouched so the rotated token can replay the
    // same idempotent session.
    if (getAppErrorCode(error) === 'ORDER_NOT_OPEN') {
      await bestEffortExpireUnboundSession(
        getStripeClient(),
        sessionResult.checkoutSessionId,
        orderConnectedAccountId,
      );
    }
    throw error;
  }

  if (!boundResult.bound) {
    // Another caller bound a different session first. Expire our losing
    // session (whose client_secret never left the server) and converge on the
    // winner.
    await bestEffortExpireUnboundSession(
      getStripeClient(),
      sessionResult.checkoutSessionId,
      orderConnectedAccountId,
    );
    return await resolveBoundCheckoutSession(ctx, {
      orderId: order._id,
      checkoutSessionId: boundResult.stripeCheckoutSessionId,
      expiresAt: boundResult.expiresAt,
      connectedAccountId: boundResult.connectedAccountId,
      assertGuestCheckoutAccess,
    });
  }

  return {
    orderId: order._id,
    clientSecret: sessionResult.clientSecret,
    stripeCheckoutSessionId: sessionResult.checkoutSessionId,
    expiresAt: boundResult.expiresAt,
    connectedAccountId: orderConnectedAccountId,
  };
}

export async function syncTicketOrderCheckoutSessionImpl(
  ctx: ActionCtx,
  args: {
    checkoutSessionId: string;
    sessionToken?: string;
  },
): Promise<TicketOrderCheckoutStatus> {
  const identity = await resolveCallerIdentityAction(ctx, args.sessionToken);

  let order = await resolveOrderFromCheckoutSession(
    ctx,
    args.checkoutSessionId,
  );

  if (isTestEnvironment()) {
    if (!order) {
      throwNotFound('Order');
    }
    assertOrderOwnership(identity, order);
    if (order.state === 'open') {
      await ctx.runAction(internal.orders.core.settlePaidOrderFromStripe, {
        orderId: order._id,
        stripePaymentIntentId: `pi_test_${args.checkoutSessionId}`,
        stripeChargeId: `ch_test_${args.checkoutSessionId}`,
        note: 'checkout_session_sync_test',
      });
    }
    const currentOrder = await ctx.runQuery(internal.orders.core.getInternal, {
      orderId: order._id,
    });
    if (!currentOrder) {
      throwNotFound('Order');
    }
    return toTicketOrderCheckoutStatus(currentOrder);
  }

  if (order) {
    assertOrderOwnership(identity, order);
    if (order.state === 'completed') {
      return toTicketOrderCheckoutStatus(order);
    }
  }

  const connectedAccountId = order?.connectedAccountId ?? undefined;
  const session = await withRetry(
    () =>
      retrieveCheckoutSessionWithBalance({
        checkoutSessionId: args.checkoutSessionId,
        connectedAccountId,
      }),
    {
      onRetry: (attempt, error) => {
        logger.warn('stripe', `Checkout session sync retry ${attempt}`, error);
      },
    },
  );

  const orderIdCandidate = extractOrderIdFromCheckoutSession(session);
  if (!order && orderIdCandidate) {
    const orderId = await ctx.runQuery(
      internal.orders.core.normalizeTicketOrderId,
      {candidate: orderIdCandidate},
    );
    if (orderId) {
      order = await ctx.runQuery(internal.orders.core.getInternal, {orderId});
    }
  }
  if (!order) {
    throwNotFound('Order');
  }
  assertOrderOwnership(identity, order);

  if (
    order.stripeCheckoutSessionId &&
    order.stripeCheckoutSessionId !== session.id
  ) {
    throwPaymentAppError(
      'INVALID_STATE',
      'Order is already bound to a different Checkout Session',
    );
  }

  if (!order.stripeCheckoutSessionId && order.state === 'open') {
    const bound = await ctx.runMutation(
      internal.orders.core.bindCheckoutSession,
      {
        orderId: order._id,
        stripeCheckoutSessionId: session.id,
        ...(identity.type === 'guest'
          ? {
              callerGuestSessionId: identity.guestSessionId,
              callerGuestSessionToken: args.sessionToken,
            }
          : {}),
      },
    );
    if (!bound.bound) {
      throwPaymentAppError(
        'INVALID_STATE',
        'Order is already bound to a different Checkout Session',
      );
    }
    order = await ctx.runQuery(internal.orders.core.getInternal, {
      orderId: order._id,
    });
    if (!order) {
      throwNotFound('Order');
    }
  }

  return applyCheckoutSession(ctx, order, session);
}

export async function reconcileCheckoutSessionImpl(
  ctx: ActionCtx,
  {orderId}: {orderId: Id<'ticket_orders'>},
): Promise<null> {
  const order: TicketOrderDoc | null = await ctx.runQuery(
    internal.orders.core.getInternal,
    {orderId},
  );
  if (
    !order?.stripeCheckoutSessionId ||
    order.state === 'completed' ||
    order.stripeCheckoutSessionState === 'settled' ||
    order.stripeCheckoutSessionState === 'closed'
  )
    return null;
  const checkoutSessionId = order.stripeCheckoutSessionId;
  const connectedAccountId = order.connectedAccountId;
  if (isTestEnvironment()) {
    await ctx.runMutation(internal.orders.core.expire, {
      orderId,
      force: true,
      stripeCheckoutSessionId: checkoutSessionId,
    });
    return null;
  }
  try {
    const session = await closeCheckoutSession({
      checkoutSessionId,
      connectedAccountId,
    });
    if (session.id !== checkoutSessionId)
      throw new Error('Stripe returned a different session');
    if (session.payment_status === 'paid' || session.status === 'expired') {
      await applyCheckoutSession(ctx, order, session);
      return null;
    }
  } catch (error: unknown) {
    const status =
      error && typeof error === 'object' && 'statusCode' in error
        ? error.statusCode
        : undefined;
    logger.warn(
      'stripe',
      'Checkout reconciliation failed',
      summarizeStripeError(error),
      {orderId},
    );
    if (status === 403 || status === 404) {
      await ctx.runMutation(internal.orders.core.flagCheckoutForReview, {
        orderId,
        stripeCheckoutSessionId: checkoutSessionId,
      });
      return null;
    }
    if (Date.now() < order.expiresAt + 10 * 60_000) throw error;
  }
  if (Date.now() >= order.expiresAt + 10 * 60_000) {
    await ctx.runMutation(internal.orders.core.flagCheckoutForReview, {
      orderId,
      stripeCheckoutSessionId: checkoutSessionId,
    });
  }
  return null;
}

async function applyCheckoutSession(
  ctx: ActionCtx,
  order: TicketOrderDoc,
  session: Stripe.Checkout.Session,
): Promise<TicketOrderCheckoutStatus> {
  const connectedAccountId = order.connectedAccountId;
  if (session.payment_status === 'paid') {
    const paymentIntent =
      typeof session.payment_intent === 'string'
        ? session.payment_intent
        : session.payment_intent?.id;
    const latestCharge =
      typeof session.payment_intent === 'object' &&
      session.payment_intent !== null &&
      typeof session.payment_intent.latest_charge === 'object' &&
      session.payment_intent.latest_charge !== null
        ? session.payment_intent.latest_charge.id
        : typeof session.payment_intent === 'object' &&
            session.payment_intent !== null &&
            typeof session.payment_intent.latest_charge === 'string'
          ? session.payment_intent.latest_charge
          : undefined;

    await ctx.runAction(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: order._id,
      stripeCheckoutSessionId: session.id,
      stripePaymentIntentId: paymentIntent,
      stripeChargeId: latestCharge,
      note: 'checkout_session_sync',
    });

    if (paymentIntent && latestCharge) {
      const settledOrder = await ctx.runQuery(
        internal.orders.core.getInternal,
        {
          orderId: order._id,
        },
      );
      if (settledOrder && settledOrder.state === 'completed') {
        try {
          await recordPaymentCaptured({
            ctx,
            stripe: getStripeClient(),
            orderId: order._id,
            eventId: settledOrder.eventId,
            stripePaymentIntentId: paymentIntent,
            stripeChargeId: latestCharge,
            connectedAccountId,
          });
        } catch (error: unknown) {
          if (isChargeBalanceTransactionUnavailableError(error)) {
            logger.warn(
              'stripe',
              'checkout session sync deferred payment_captured ledger; balance_transaction unavailable',
              {
                orderId: order._id,
                paymentIntentId: paymentIntent,
                chargeId: latestCharge,
              },
            );
          } else {
            // The order is already completed and tickets are issued; do not
            // turn a post-completion ledger enrichment failure into a buyer
            // checkout error. Log at error level so Axiom alerts fire and
            // the webhook retry can record the capture.
            logger.error(
              'stripe',
              'checkout session sync deferred payment_captured ledger after unexpected error',
              summarizeStripeError(error),
              {
                orderId: order._id,
                paymentIntentId: paymentIntent,
                chargeId: latestCharge,
              },
            );
          }
        }
      }
    }
  } else if (session.status === 'expired') {
    await ctx.runMutation(internal.orders.core.expire, {
      orderId: order._id,
      force: true,
      stripeCheckoutSessionId: session.id,
    });
  }

  const currentOrder: TicketOrderDoc | null = await ctx.runQuery(
    internal.orders.core.getInternal,
    {
      orderId: order._id,
    },
  );
  if (!currentOrder) {
    throwNotFound('Order');
  }

  return {
    orderId: currentOrder._id,
    state: currentOrder.state,
    kind: currentOrder.kind,
    expiresAt: currentOrder.expiresAt,
    completedAt: currentOrder.completedAt,
    releasedAt: currentOrder.releasedAt,
  };
}

export async function processStripeRefundImpl(
  _ctx: ActionCtx,
  args: {
    paymentIntentId: string;
    amountCents: number;
    reason?: string;
    idempotencyKey: string;
    connectedAccountId?: string;
    refundApplicationFee?: boolean;
    ticketIds?: Id<'tickets'>[];
  },
): Promise<{
  success: boolean;
  refundId: string;
  processorFeeCents?: number;
  platformFeeCents?: number;
  connectedAccountNetCents?: number;
}> {
  if (args.amountCents <= 0) {
    throwInvalidInput('Refund amount must be greater than zero');
  }

  if (isTestEnvironment()) {
    return {
      success: true,
      refundId: `re_mock_${args.idempotencyKey}`,
    };
  }

  const stripe = getStripeClient();
  const refundParams: Stripe.RefundCreateParams = {
    payment_intent: args.paymentIntentId,
    amount: args.amountCents,
    expand: ['balance_transaction'],
    ...(args.reason ? {reason: 'requested_by_customer' as const} : {}),
    ...(args.refundApplicationFee ? {refund_application_fee: true} : {}),
    ...(args.ticketIds?.length
      ? {
          metadata: {
            [REFUND_TICKETS_METADATA_KEY]: args.ticketIds
              .slice(0, MAX_REFUND_METADATA_TICKETS)
              .join(','),
          },
        }
      : {}),
  };
  const requestOptions: Stripe.RequestOptions = {
    idempotencyKey: args.idempotencyKey,
    ...(args.connectedAccountId
      ? {stripeAccount: args.connectedAccountId}
      : {}),
  };
  const readOptions: Stripe.RequestOptions | undefined = args.connectedAccountId
    ? {stripeAccount: args.connectedAccountId}
    : undefined;

  const refund: Stripe.Refund = await withRetry(
    () => stripe.refunds.create(refundParams, requestOptions),
    {
      onRetry: (attempt, error) => {
        logger.warn('stripe', `Refund create retry ${attempt}`, error);
      },
    },
  );
  let balanceTransaction = resolveExpandedBalanceTransaction(
    refund.balance_transaction,
  );
  if (!balanceTransaction) {
    balanceTransaction = await retrieveRefundBalanceTransaction(
      stripe,
      refund.id,
      readOptions,
    );
  }
  const ledgerFields =
    extractBalanceTransactionLedgerFields(balanceTransaction);

  return {
    success: true,
    refundId: refund.id,
    processorFeeCents: ledgerFields.processorFeeCents,
    platformFeeCents: ledgerFields.platformFeeCents,
    connectedAccountNetCents: ledgerFields.connectedAccountNetCents,
  };
}

async function retrieveRefundBalanceTransaction(
  stripe: Stripe,
  refundId: string,
  requestOptions: Stripe.RequestOptions | undefined,
): Promise<Stripe.BalanceTransaction> {
  try {
    return await withRetry(
      async () => {
        const refund = await stripe.refunds.retrieve(
          refundId,
          {expand: ['balance_transaction']},
          requestOptions,
        );
        const balanceTransaction = resolveExpandedBalanceTransaction(
          refund.balance_transaction,
        );
        if (!balanceTransaction) {
          throw new Error('Refund balance transaction is not available yet');
        }
        return balanceTransaction;
      },
      {
        maxAttempts: REFUND_BALANCE_TRANSACTION_MAX_ATTEMPTS,
        initialBackoffMs: REFUND_BALANCE_TRANSACTION_INITIAL_BACKOFF_MS,
        onRetry: (attempt, error) => {
          logger.warn(
            'stripe',
            `Refund balance transaction retrieve retry ${attempt}`,
            {refundId, error},
          );
        },
      },
    );
  } catch (error: unknown) {
    logger.warn('stripe', 'Refund balance transaction unavailable', {
      refundId,
      error,
    });
    throwInvalidState(
      ErrorMessages.INVALID_STATE(
        'refund balance transaction is not available yet',
      ),
    );
  }
}

export async function createConnectedAccountImpl(
  ctx: ActionCtx,
  args: {organizerId: Id<'organizers'>},
): Promise<{stripeConnectedAccountId: string; alreadyExists: boolean}> {
  const userId = await resolveStripeCallerUserId(ctx);
  const organizer = await requireStripeOrganizer(ctx, userId, args.organizerId);

  if (isTestEnvironment() && !isUnitTestRuntime()) {
    const existing = organizer.stripeConnectedAccountId;
    const connectedAccountId = existing ?? `acct_test_${args.organizerId}`;
    if (!existing) {
      await ctx.runMutation(internal.stripe.connect.storeConnectedAccountId, {
        organizerId: args.organizerId,
        stripeConnectedAccountId: connectedAccountId,
        onboardingStatus: 'payout_settings_pending',
      });
    }
    await ctx.runMutation(internal.stripe.connect.markPayoutSettingsVerified, {
      organizerId: args.organizerId,
      stripeConnectedAccountId: connectedAccountId,
    });
    return {
      stripeConnectedAccountId: connectedAccountId,
      alreadyExists: !!existing,
    };
  }

  const existingAccountId = organizer.stripeConnectedAccountId;
  let connectedAccountId: string;
  let alreadyExists: boolean;

  if (existingAccountId) {
    connectedAccountId = existingAccountId;
    alreadyExists = true;
  } else {
    const created = await withRetry(
      () =>
        createV2ConnectedAccount({
          organizerId: args.organizerId,
          contactEmail: organizer.email ?? 'promoter@braket.gay',
          displayName: organizer.name,
        }),
      {
        onRetry: (attempt, error) => {
          logger.warn(
            'stripe',
            `V2 account create retry ${attempt}`,
            summarizeStripeError(error),
          );
        },
      },
    );
    connectedAccountId = created.accountId;
    alreadyExists = false;

    await ctx.runMutation(internal.stripe.connect.storeConnectedAccountId, {
      organizerId: args.organizerId,
      stripeConnectedAccountId: connectedAccountId,
      onboardingStatus: 'payout_settings_pending',
    });
  }

  const {payoutScheduleVerified} = await withRetry(
    () => ensureManualPayoutSettings(connectedAccountId),
    {
      onRetry: (attempt, error) => {
        logger.warn(
          'stripe',
          `Manual payout settings retry ${attempt}`,
          summarizeStripeError(error),
        );
      },
    },
  );
  if (!payoutScheduleVerified) {
    throwAppError(
      'STRIPE_PAYOUT_SETTINGS_NOT_VERIFIED',
      'Stripe account was created, but manual payout schedule was not verified.',
    );
  }

  await ctx.runMutation(internal.stripe.connect.markPayoutSettingsVerified, {
    organizerId: args.organizerId,
    stripeConnectedAccountId: connectedAccountId,
  });

  // Register the platform domain on the connected account so Apple Pay and
  // Google Pay appear in Embedded Checkout for direct-charge sessions.
  // Non-blocking: wallet payments are a nice-to-have, not a gate.
  const siteUrl = resolveSiteUrl();
  const hostname = new URL(siteUrl).hostname;
  if (hostname !== 'localhost' && !hostname.startsWith('127.')) {
    try {
      const {applePayStatus, googlePayStatus} = await withRetry(
        () => ensurePaymentMethodDomain(connectedAccountId, hostname),
        {
          onRetry: (attempt, error) => {
            logger.warn(
              'stripe',
              `Payment method domain registration retry ${attempt}`,
              summarizeStripeError(error),
            );
          },
        },
      );
      if (applePayStatus !== 'active' || googlePayStatus !== 'active') {
        logger.warn(
          'stripe',
          `Payment method domain registered but not fully active: apple_pay=${applePayStatus}, google_pay=${googlePayStatus}`,
        );
      }
    } catch (error) {
      logger.warn(
        'stripe',
        'Payment method domain registration failed — wallet payments may not appear for this account',
        summarizeStripeError(error),
      );
    }
  }

  return {stripeConnectedAccountId: connectedAccountId, alreadyExists};
}

export async function createAccountSessionImpl(
  ctx: ActionCtx,
  args: {
    organizerId: Id<'organizers'>;
    components: {
      accountOnboarding?: boolean;
      accountManagement?: boolean;
      notificationBanner?: boolean;
      payments?: boolean;
      balances?: boolean;
      documents?: boolean;
    };
  },
): Promise<{clientSecret: string}> {
  const userId = await resolveStripeCallerUserId(ctx);
  const organizer = await requireStripeConnectedOrganizer(
    ctx,
    userId,
    args.organizerId,
  );

  if (isTestEnvironment() && !isUnitTestRuntime()) {
    return {clientSecret: `connect_mock_${args.organizerId}`};
  }

  return await withRetry(
    () =>
      createAccountSessionSdk({
        connectedAccountId: organizer.stripeConnectedAccountId,
        components: args.components,
      }),
    {
      onRetry: (attempt, error) => {
        logger.warn(
          'stripe',
          `Account session create retry ${attempt}`,
          summarizeStripeError(error),
        );
      },
    },
  );
}

export async function createAccountOnboardingLinkImpl(
  ctx: ActionCtx,
  args: {organizerId: Id<'organizers'>; returnOrigin?: string},
): Promise<{url: string}> {
  const userId = await resolveStripeCallerUserId(ctx);
  const organizer = await requireStripeConnectedOrganizer(
    ctx,
    userId,
    args.organizerId,
  );

  if (isTestEnvironment() && !isUnitTestRuntime()) {
    return {url: `https://stripe.mock/onboard/${args.organizerId}`};
  }

  const baseUrl = resolveStripeReturnBaseUrl(args.returnOrigin);
  const returnUrl = `${baseUrl}/community-admin/settings?community=${args.organizerId}&stripeOnboardingReturn=1`;
  const refreshUrl = `${baseUrl}/community-admin/settings?community=${args.organizerId}&stripeOnboardingRefresh=1`;

  return await withRetry(
    () =>
      createV2AccountOnboardingLink({
        connectedAccountId: organizer.stripeConnectedAccountId,
        returnUrl,
        refreshUrl,
      }),
    {
      onRetry: (attempt, error) => {
        logger.warn(
          'stripe',
          `Account onboarding link create retry ${attempt}`,
          summarizeStripeError(error),
        );
      },
    },
  );
}

function resolveStripeReturnBaseUrl(returnOrigin: string | undefined): string {
  const configuredSiteUrl = resolveSiteUrl();
  if (!returnOrigin) {
    return configuredSiteUrl;
  }

  try {
    const configuredUrl = new URL(configuredSiteUrl);
    const requestedUrl = new URL(returnOrigin);
    if (
      requestedUrl.protocol === 'https:' &&
      isSameSiteHostname(requestedUrl.hostname, configuredUrl.hostname)
    ) {
      return requestedUrl.origin;
    }
    if (requestedUrl.origin === configuredUrl.origin)
      return requestedUrl.origin;
    if (isTrustedLocalReturnOrigin(requestedUrl)) return requestedUrl.origin;
  } catch {
    // Fall through to the configured URL for malformed client input.
  }

  logger.warn('stripe', 'Ignoring untrusted Stripe onboarding return origin', {
    returnOrigin,
  });
  return configuredSiteUrl;
}

function isSameSiteHostname(
  requestedHostname: string,
  configuredHostname: string,
): boolean {
  const requested = stripWww(requestedHostname.toLowerCase());
  const configured = stripWww(configuredHostname.toLowerCase());
  return (
    requested === configured ||
    requested.endsWith(`.${configured}`) ||
    configured.endsWith(`.${requested}`)
  );
}

function stripWww(hostname: string): string {
  return hostname.startsWith('www.') ? hostname.slice(4) : hostname;
}

function isTrustedLocalReturnOrigin(url: URL): boolean {
  if (!['http:', 'https:'].includes(url.protocol)) return false;
  if (!['localhost', '127.0.0.1'].includes(url.hostname.toLowerCase())) {
    return false;
  }
  return (
    process.env.ALLOW_LOCALHOST_CORS === 'true' ||
    isTestEnvironment() ||
    isUnitTestRuntime()
  );
}

export async function checkAccountStatusImpl(
  ctx: ActionCtx,
  args: {organizerId: Id<'organizers'>},
): Promise<{
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  userRequirementsClear: boolean;
  onboardingStatus: OnboardingStatus;
  currentlyDue: string[];
  chargeReady: boolean;
  payoutReady: boolean;
}> {
  const userId = await resolveStripeCallerUserId(ctx);
  const organizer = await requireStripeConnectedOrganizer(
    ctx,
    userId,
    args.organizerId,
  );

  if (isTestEnvironment() && !isUnitTestRuntime()) {
    await ctx.runMutation(
      internal.stripe.connect.updateOrganizerFromStripeAccount,
      {
        stripeConnectedAccountId: organizer.stripeConnectedAccountId,
        onboardingStatus: 'complete',
        chargesEnabled: true,
        payoutsEnabled: true,
        currentlyDue: [],
      },
    );
    const virtualOrganizer = {
      isPlatformOrganizer: organizer.isPlatformOrganizer ?? false,
      stripeConnectedAccountId: organizer.stripeConnectedAccountId,
      stripeOnboardingStatus: 'complete' as const,
      stripeChargesEnabled: true,
      stripePayoutsEnabled: true,
    };
    return {
      chargesEnabled: true,
      payoutsEnabled: true,
      userRequirementsClear: true,
      onboardingStatus: 'complete',
      currentlyDue: [],
      chargeReady: isOrganizerChargeReady(virtualOrganizer),
      payoutReady: isOrganizerPayoutReady(virtualOrganizer),
    };
  }

  const status = await withRetry(
    () => checkConnectedAccountStatus(organizer.stripeConnectedAccountId),
    {
      onRetry: (attempt, error) => {
        logger.warn(
          'stripe',
          `V2 account retrieve retry ${attempt}`,
          summarizeStripeError(error),
        );
      },
    },
  );

  await ctx.runMutation(
    internal.stripe.connect.updateOrganizerFromStripeAccount,
    {
      stripeConnectedAccountId: organizer.stripeConnectedAccountId,
      onboardingStatus: status.onboardingStatus,
      chargesEnabled: status.chargesEnabled,
      payoutsEnabled: status.payoutsEnabled,
      currentlyDue: status.currentlyDue,
    },
  );

  const virtualOrganizer = {
    isPlatformOrganizer: organizer.isPlatformOrganizer ?? false,
    stripeConnectedAccountId: organizer.stripeConnectedAccountId,
    stripeOnboardingStatus: status.onboardingStatus,
    stripeChargesEnabled: status.chargesEnabled,
    stripePayoutsEnabled: status.payoutsEnabled,
  };

  return {
    chargesEnabled: status.chargesEnabled,
    payoutsEnabled: status.payoutsEnabled,
    userRequirementsClear: status.userRequirementsClear,
    onboardingStatus: status.onboardingStatus,
    currentlyDue: status.currentlyDue,
    chargeReady: isOrganizerChargeReady(virtualOrganizer),
    payoutReady: isOrganizerPayoutReady(virtualOrganizer),
  };
}

function constructVerifiedEvent(
  stripe: Stripe,
  payload: string,
  signature: string,
  secretEnvVar: string,
): Stripe.Event {
  const secret = process.env[secretEnvVar];
  if (!secret) {
    throwAppError('CONFIGURATION_ERROR', `${secretEnvVar} not configured`);
  }
  try {
    return stripe.webhooks.constructEvent(payload, signature, secret);
  } catch (err: unknown) {
    logger.error('stripe', 'Stripe webhook signature verification failed', {
      secretEnvVar,
      ...summarizeStripeError(err),
    });
    throwAppError(
      'WEBHOOK_SIGNATURE_INVALID',
      'Webhook signature verification failed',
    );
  }
}

export async function verifyAndProcessWebhookImpl(
  ctx: ActionCtx,
  args: {payload: string; signature: string},
): Promise<null> {
  const stripe = getStripeClient();
  const event = constructVerifiedEvent(
    stripe,
    args.payload,
    args.signature,
    'STRIPE_WEBHOOK_SECRET',
  );
  await dispatchStripeEvent(ctx, event, stripe);
  return null;
}

export async function verifyAndProcessConnectWebhookImpl(
  ctx: ActionCtx,
  args: {payload: string; signature: string},
): Promise<null> {
  const stripe = getStripeClient();
  const event = constructVerifiedEvent(
    stripe,
    args.payload,
    args.signature,
    'STRIPE_WEBHOOK_SECRET_CONNECT',
  );
  await dispatchStripeEvent(ctx, event, stripe, event.account ?? undefined);
  return null;
}

const V2_ACCOUNT_EVENT_TYPES: ReadonlySet<string> = new Set([
  'v2.core.account.updated',
  'v2.core.account[requirements].updated',
  'v2.core.account[future_requirements].updated',
  'v2.core.account[configuration.merchant].updated',
  'v2.core.account[configuration.merchant].capability_status_updated',
]);

type StripeV2RelatedObject = Extract<
  Stripe.V2.Core.EventNotification,
  {related_object: unknown}
>['related_object'];

function isStripeRelatedObject(value: unknown): value is StripeV2RelatedObject {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    'type' in value &&
    'url' in value &&
    typeof value.id === 'string' &&
    typeof value.type === 'string' &&
    typeof value.url === 'string'
  );
}

function getRelatedObject(
  notification: Stripe.V2.Core.EventNotification,
): StripeV2RelatedObject | null {
  if (!('related_object' in notification)) {
    return null;
  }
  return isStripeRelatedObject(notification.related_object)
    ? notification.related_object
    : null;
}

async function syncOrganizerFromStripeConnectedAccountId(
  ctx: Pick<ActionCtx, 'runMutation'>,
  args: {
    stripeConnectedAccountId: string;
    logLabel: string;
    logContext?: Record<string, unknown>;
  },
): Promise<void> {
  let status: Awaited<ReturnType<typeof checkConnectedAccountStatus>>;
  try {
    status = await withRetry(
      () => checkConnectedAccountStatus(args.stripeConnectedAccountId),
      {
        onRetry: (attempt, err) => {
          logger.warn(
            'stripe',
            `${args.logLabel} retrieve retry ${attempt}`,
            summarizeStripeError(err),
            args.logContext,
          );
        },
      },
    );
  } catch (err: unknown) {
    logger.error(
      'stripe',
      `${args.logLabel} Stripe account retrieve failed`,
      summarizeStripeError(err),
      args.logContext,
    );
    return;
  }

  await ctx.runMutation(
    internal.stripe.connect.updateOrganizerFromStripeAccount,
    {
      stripeConnectedAccountId: args.stripeConnectedAccountId,
      onboardingStatus: status.onboardingStatus,
      chargesEnabled: status.chargesEnabled,
      payoutsEnabled: status.payoutsEnabled,
      currentlyDue: status.currentlyDue,
    },
  );
}

export async function refreshConnectedAccountStatusImpl(
  ctx: ActionCtx,
  args: {stripeConnectedAccountId: string},
): Promise<null> {
  await syncOrganizerFromStripeConnectedAccountId(ctx, {
    stripeConnectedAccountId: args.stripeConnectedAccountId,
    logLabel: 'account.updated webhook',
    logContext: {stripeConnectedAccountId: args.stripeConnectedAccountId},
  });
  return null;
}

export async function verifyAndProcessV2EventNotificationImpl(
  ctx: ActionCtx,
  args: {payload: string; signature: string},
): Promise<null> {
  const secret = process.env['STRIPE_WEBHOOK_SECRET_V2_EVENTS'];
  if (!secret) {
    throwAppError(
      'CONFIGURATION_ERROR',
      'STRIPE_WEBHOOK_SECRET_V2_EVENTS not configured',
    );
  }

  const stripe = getStripeClient();
  let notification: Stripe.V2.Core.EventNotification;
  try {
    notification = stripe.parseEventNotification(
      args.payload,
      args.signature,
      secret,
    );
  } catch (err: unknown) {
    logger.error(
      'stripe',
      'V2 event notification verification failed',
      summarizeStripeError(err),
    );
    throwAppError(
      'WEBHOOK_SIGNATURE_INVALID',
      'Webhook signature verification failed',
    );
  }

  const relatedObject = getRelatedObject(notification);
  const accountId =
    relatedObject?.type === 'v2.core.account' ? relatedObject.id : undefined;
  if (!V2_ACCOUNT_EVENT_TYPES.has(notification.type) || !accountId) {
    logger.info('stripe', 'V2 event notification ignored', {
      type: notification.type,
      relatedObjectType: relatedObject?.type,
    });
    return null;
  }

  await syncOrganizerFromStripeConnectedAccountId(ctx, {
    stripeConnectedAccountId: accountId,
    logLabel: 'V2 event notification',
    logContext: {type: notification.type, stripeConnectedAccountId: accountId},
  });
  logger.info('stripe', 'V2 event notification applied', {
    type: notification.type,
    stripeConnectedAccountId: accountId,
  });

  return null;
}

async function processAccountPayout(
  ctx: ActionCtx,
  args: {
    stripe: Stripe;
    connectedAccountId: string;
    eligibleBeforeMs: number;
    cronRunDate: string;
  },
): Promise<void> {
  const bundle = await ctx.runQuery(
    internal.stripe.connect.getSettlementDataForAccount,
    {
      stripeConnectedAccountId: args.connectedAccountId,
      eligibleBeforeMs: args.eligibleBeforeMs,
    },
  );
  if (!bundle.organizerId || bundle.events.length === 0) {
    return;
  }

  const eligibleEventIds = new Set<string>(
    bundle.events.filter((e) => e.eligible).map((e) => e._id),
  );
  if (eligibleEventIds.size === 0) {
    return;
  }

  const settlements = computeEventSettlements(
    bundle.financialEvents,
    bundle.events,
    bundle.confirmedAllocations,
  );

  // Fully settled (or nothing eligible yet): skip before any Stripe call so
  // idle accounts cost nothing in the daily scan.
  const hasEligiblePayable = settlements.some(
    (s) => eligibleEventIds.has(s.eventId) && s.payableCents > 0,
  );
  if (!hasEligiblePayable) {
    return;
  }

  const balance: Stripe.Response<Stripe.Balance> = await withRetry(
    () =>
      args.stripe.balance.retrieve(undefined, {
        stripeAccount: args.connectedAccountId,
      }),
    {
      onRetry: (attempt, err) => {
        logger.warn(
          'stripe',
          `balance retrieve retry ${attempt}`,
          summarizeStripeError(err),
        );
      },
    },
  );
  const availableBalanceCents =
    balance.available.find(
      (b: Stripe.Balance.Available) => b.currency === 'usd',
    )?.amount ?? 0;
  const pendingBalanceCents =
    balance.pending.find((b: Stripe.Balance.Pending) => b.currency === 'usd')
      ?.amount ?? 0;

  // Fail-closed reconciliation: refuse to pay when the ledger's remaining
  // claim disagrees with the money actually in Stripe. Catches net-less
  // ledger rows, out-of-band dashboard actions, and dropped events before
  // they can produce a silently-wrong payout. One-off trips are webhook
  // timing races and self-heal by the next daily run.
  const trustGate = computeLedgerTrustGate({
    settlements,
    inflightSubmittedCents: bundle.inflightSubmittedCents,
    stripeAvailableCents: availableBalanceCents,
    stripePendingCents: pendingBalanceCents,
  });
  if (!trustGate.ok) {
    logger.error('stripe', 'payout trust gate mismatch; skipping account', {
      connectedAccountId: args.connectedAccountId,
      ledgerClaimCents: trustGate.ledgerClaimCents,
      stripeTruthCents: trustGate.stripeTruthCents,
      availableBalanceCents,
      pendingBalanceCents,
      inflightSubmittedCents: bundle.inflightSubmittedCents,
      deltaCents: trustGate.deltaCents,
    });
    return;
  }

  const plan = buildPayoutPlan({
    connectedAccountId: args.connectedAccountId,
    settlements,
    eligibleEventIds,
    availableBalanceCents,
  });

  if (plan.payableCents <= 0 || plan.allocations.length === 0) {
    logger.info('stripe', 'No payable balance after reserve', {
      connectedAccountId: args.connectedAccountId,
      reservedCents: plan.reservedCents,
      eligibleNetCents: plan.eligibleNetCents,
      availableBalanceCents: plan.availableBalanceCents,
    });
    return;
  }

  logger.info('stripe', 'Submitting payout plan', {
    connectedAccountId: args.connectedAccountId,
    payableCents: plan.payableCents,
    eligibleNetCents: plan.eligibleNetCents,
    reservedCents: plan.reservedCents,
    availableBalanceCents,
    pendingBalanceCents,
    allocations: plan.allocations,
  });
  if (plan.payableCents < plan.eligibleNetCents) {
    logger.warn('stripe', 'Partial payout: balance below eligible net', {
      connectedAccountId: args.connectedAccountId,
      payableCents: plan.payableCents,
      eligibleNetCents: plan.eligibleNetCents,
      shortfallCents: plan.eligibleNetCents - plan.payableCents,
    });
  }

  const idempotencyKey = `braket-payout-${args.connectedAccountId}-${args.cronRunDate}`;
  const batch = await ctx.runMutation(
    internal.stripe.connect.createPayoutIntent,
    {
      idempotencyKey,
      connectedAccountId: args.connectedAccountId,
      amountCents: plan.payableCents,
      currency: 'usd',
      allocations: plan.allocations.map((alloc) => ({
        eventId: alloc.eventId as Id<'events'>,
        amountCents: alloc.amountCents,
      })),
    },
  );

  if (batch.status !== 'pending') {
    return;
  }
  if (
    batch.reused &&
    Date.now() - batch.createdAt > PENDING_BATCH_RECOVERY_AGE_MS
  ) {
    // Stripe idempotency keys expire after 24h: replaying this key would
    // create a NEW payout with the stale frozen amount. The recovery
    // pre-pass supersedes such batches; never submit one here.
    logger.warn('stripe', 'Skipping stale pending batch awaiting recovery', {
      connectedAccountId: args.connectedAccountId,
      batchId: batch.batchId,
      batchAgeMs: Date.now() - batch.createdAt,
    });
    return;
  }

  const payout: Stripe.Response<Stripe.Payout> = await withRetry(
    () =>
      args.stripe.payouts.create(
        {
          amount: batch.amountCents,
          currency: batch.currency,
          metadata: {braketBatchId: batch.batchId},
        },
        {
          stripeAccount: args.connectedAccountId,
          idempotencyKey: batch.idempotencyKey,
        },
      ),
    {
      maxAttempts: 4,
      initialBackoffMs: 1000,
      base: 2,
      onRetry: (attempt, err) => {
        logger.warn(
          'stripe',
          `payouts.create retry ${attempt}`,
          summarizeStripeError(err),
        );
      },
    },
  );

  await ctx.runMutation(internal.stripe.connect.markPayoutBatchSubmitted, {
    batchId: batch.batchId,
    stripePayoutId: payout.id,
  });
}

/**
 * Webhook-independent liveness for the payout pipeline. A lost `payout.paid`
 * used to freeze an account's payouts forever (the `submitted` batch blocks
 * `createPayoutIntent`); a `pending` batch older than Stripe's 24h
 * idempotency-key window could replay as a NEW stale-amount payout. Both are
 * reconciled against Stripe here, before any payout work.
 */
type StalePayoutBatches = FunctionReturnType<
  typeof internal.stripe.connect.listPayoutBatchesNeedingRecovery
>;

async function recoverStuckPayoutBatches(
  ctx: ActionCtx,
  stripe: Stripe,
  stale: StalePayoutBatches,
): Promise<void> {
  for (const batch of stale.submitted) {
    try {
      const payout: Stripe.Response<Stripe.Payout> =
        await stripe.payouts.retrieve(
          batch.stripePayoutId,
          {},
          {stripeAccount: batch.connectedAccountId},
        );
      if (payout.status === 'paid') {
        await ctx.runMutation(internal.stripe.connect.confirmPayout, {
          stripePayoutId: batch.stripePayoutId,
        });
        logger.info('stripe', 'Recovered stuck submitted batch as paid', {
          batchId: batch.batchId,
          stripePayoutId: batch.stripePayoutId,
        });
      } else if (payout.status === 'failed' || payout.status === 'canceled') {
        await ctx.runMutation(internal.stripe.connect.failPayout, {
          stripePayoutId: batch.stripePayoutId,
          failureReason: `recovered_from_stripe:${payout.status}`,
        });
        logger.info('stripe', 'Recovered stuck submitted batch as failed', {
          batchId: batch.batchId,
          stripePayoutId: batch.stripePayoutId,
        });
      } else {
        // pending / in_transit / anything Stripe adds later: real money may
        // still move, leave the batch submitted and check again next run.
        logger.info('stripe', 'Stuck submitted batch still in flight', {
          batchId: batch.batchId,
          stripePayoutId: batch.stripePayoutId,
          payoutStatus: payout.status,
        });
      }
    } catch (err: unknown) {
      logger.error(
        'stripe',
        'Failed to recover stuck submitted batch',
        summarizeStripeError(err),
        {batchId: batch.batchId, stripePayoutId: batch.stripePayoutId},
      );
    }
  }

  for (const batch of stale.pending) {
    try {
      // The original payouts.create may have succeeded right before a crash.
      // Look for our payout by the braketBatchId metadata before declaring
      // the batch dead. Any such payout was created AFTER the batch row, so
      // bounding the list by the batch's creation time (minus one hour of
      // clock-skew slack) guarantees the match cannot fall off this page —
      // an unbounded newest-first page could miss it on a busy account and
      // wrongly supersede a batch whose payout went through.
      const createdAfterSeconds = Math.floor(batch.createdAt / 1000) - 3600;
      const payouts: Stripe.Response<Stripe.ApiList<Stripe.Payout>> =
        await stripe.payouts.list(
          {limit: 100, created: {gte: createdAfterSeconds}},
          {stripeAccount: batch.connectedAccountId},
        );
      const match = payouts.data.find(
        (payout) => payout.metadata?.['braketBatchId'] === batch.batchId,
      );
      if (match) {
        await ctx.runMutation(
          internal.stripe.connect.markPayoutBatchSubmitted,
          {
            batchId: batch.batchId,
            stripePayoutId: match.id,
          },
        );
        logger.info('stripe', 'Recovered stale pending batch via metadata', {
          batchId: batch.batchId,
          stripePayoutId: match.id,
          payoutStatus: match.status,
        });
        if (match.status === 'paid') {
          await ctx.runMutation(internal.stripe.connect.confirmPayout, {
            stripePayoutId: match.id,
          });
        } else if (match.status === 'failed' || match.status === 'canceled') {
          await ctx.runMutation(internal.stripe.connect.failPayout, {
            stripePayoutId: match.id,
            failureReason: `recovered_from_stripe:${match.status}`,
          });
        }
      } else if (payouts.has_more) {
        // Window truncated — cannot prove the payout doesn't exist. Leave
        // the batch for the next run rather than risk superseding a batch
        // whose payout actually went through.
        logger.warn(
          'stripe',
          'Stale pending batch: payout list window truncated; deferring',
          {
            batchId: batch.batchId,
            connectedAccountId: batch.connectedAccountId,
          },
        );
      } else {
        await ctx.runMutation(internal.stripe.connect.failStalePendingBatch, {
          batchId: batch.batchId,
          failureReason: 'stale_pending_superseded',
        });
      }
    } catch (err: unknown) {
      logger.error(
        'stripe',
        'Failed to recover stale pending batch',
        summarizeStripeError(err),
        {batchId: batch.batchId},
      );
    }
  }
}

/**
 * Operator repair: register a payout that was made outside the pipeline
 * (Stripe dashboard) whose `payout.paid` webhook was ignored before
 * external ingestion existed. Idempotent — the ingestion path dedups on
 * `external-<payoutId>`.
 *
 * Run BEFORE `backfillPaymentCapturedNet` for the same account: recording
 * the manual payout first keeps the backfilled payable from being
 * misattributed to newer events' funds.
 */
export async function ingestExternalPayoutByIdImpl(
  ctx: ActionCtx,
  args: {stripePayoutId: string; connectedAccountId: string},
): Promise<{status: string; amountCents: number; ingested: boolean}> {
  const stripe = getStripeClient();
  const payout: Stripe.Response<Stripe.Payout> = await stripe.payouts.retrieve(
    args.stripePayoutId,
    {},
    {stripeAccount: args.connectedAccountId},
  );
  if (payout.status !== 'paid') {
    logger.warn('stripe', 'ingestExternalPayoutById: payout is not paid', {
      stripePayoutId: args.stripePayoutId,
      payoutStatus: payout.status,
    });
    return {status: payout.status, amountCents: payout.amount, ingested: false};
  }

  const metadataBatchId = payout.metadata?.['braketBatchId'];
  await ctx.runMutation(internal.stripe.connect.confirmPayout, {
    stripePayoutId: payout.id,
    amountCents: payout.amount,
    currency: payout.currency,
    connectedAccountId: args.connectedAccountId,
    ...(metadataBatchId !== undefined ? {metadataBatchId} : {}),
  });
  return {status: payout.status, amountCents: payout.amount, ingested: true};
}

/**
 * Operator repair: enrich `payment_captured` rows that are missing
 * `connectedAccountNetCents` (pre-e3c02b1 capture race) by re-reading each
 * charge's BalanceTransaction. `recordPaymentCaptured` patches the existing
 * row in place, so this is idempotent and safe to re-run.
 */
export async function backfillPaymentCapturedNetImpl(
  ctx: ActionCtx,
  args: {connectedAccountId: string},
): Promise<{
  scanned: number;
  enriched: number;
  skipped: number;
  failed: number;
}> {
  const stripe = getStripeClient();

  // Machine-checked run order: refuse to backfill while the account has
  // paid payouts the ledger never recorded (manual payouts that predate
  // external ingestion). Backfilling first would re-open their payable and
  // let the cron misattribute it. Run ingestExternalPayoutById for the
  // listed ids, then re-run this tool.
  const recentPayouts: Stripe.Response<Stripe.ApiList<Stripe.Payout>> =
    await stripe.payouts.list(
      {limit: 100},
      {stripeAccount: args.connectedAccountId},
    );
  const externalPaidIds = recentPayouts.data
    .filter(
      (payout) =>
        payout.status === 'paid' &&
        payout.metadata?.['braketBatchId'] === undefined,
    )
    .map((payout) => payout.id);
  const unrecorded =
    externalPaidIds.length > 0
      ? await ctx.runQuery(
          internal.stripe.connect.listUnrecordedStripePayoutIds,
          {stripePayoutIds: externalPaidIds},
        )
      : [];
  if (unrecorded.length > 0) {
    logger.error(
      'stripe',
      'backfillPaymentCapturedNet refused: unrecorded external payouts exist; run ingestExternalPayoutById first',
      {
        connectedAccountId: args.connectedAccountId,
        unrecordedStripePayoutIds: unrecorded,
      },
    );
    throwAppError(
      'EXTERNAL_PAYOUT_UNRECORDED',
      `Account ${args.connectedAccountId} has ${unrecorded.length} paid payout(s) the ledger never recorded (${unrecorded.join(', ')}). Run stripe/actions.ingestExternalPayoutById for each, then re-run this backfill.`,
    );
  }

  const rows = await ctx.runQuery(
    internal.stripe.connect.listNetlessCapturedRows,
    {stripeConnectedAccountId: args.connectedAccountId},
  );

  let enriched = 0;
  let skipped = 0;
  let failed = 0;
  for (const row of rows) {
    if (!row.stripeChargeId || !row.stripePaymentIntentId) {
      logger.warn(
        'stripe',
        'backfillPaymentCapturedNet: row has no charge/PI to enrich from',
        {orderId: row.orderId, eventId: row.eventId},
      );
      skipped += 1;
      continue;
    }
    try {
      await recordPaymentCaptured({
        ctx,
        stripe,
        orderId: row.orderId,
        eventId: row.eventId,
        stripePaymentIntentId: row.stripePaymentIntentId,
        stripeChargeId: row.stripeChargeId,
        connectedAccountId: args.connectedAccountId,
      });
      enriched += 1;
    } catch (err: unknown) {
      logger.error(
        'stripe',
        'backfillPaymentCapturedNet: enrichment failed',
        summarizeStripeError(err),
        {orderId: row.orderId},
      );
      failed += 1;
    }
  }

  const summary = {scanned: rows.length, enriched, skipped, failed};
  logger.info('stripe', 'backfillPaymentCapturedNet complete', summary);
  return summary;
}

export async function processScheduledPayoutsImpl(
  ctx: ActionCtx,
): Promise<null> {
  const eligibleBeforeMs = Date.now() - PAYOUT_DELAY_MS;

  const platformEventIds = await ctx.runQuery(
    internal.stripe.connect.listPlatformOrganizerEligibleEventIds,
    {eligibleBeforeMs, limit: PAYOUT_BATCH_SIZE},
  );
  for (const eventId of platformEventIds) {
    await ctx.runMutation(internal.stripe.connect.markEventPaidOut, {eventId});
  }
  if (platformEventIds.length > 0) {
    logger.info('stripe', 'Retired platform-organizer events', {
      count: platformEventIds.length,
    });
  }

  // Lazy client so platform-only deployments (no payout-ready Connect
  // accounts, no wedged batches) never require STRIPE_SECRET_KEY here.
  let stripe: Stripe | null = null;
  const ensureStripe = (): Stripe => (stripe ??= getStripeClient());

  const stale = await ctx.runQuery(
    internal.stripe.connect.listPayoutBatchesNeedingRecovery,
    {now: Date.now()},
  );
  if (stale.submitted.length > 0 || stale.pending.length > 0) {
    // Reconcile wedged batches against Stripe BEFORE payout work: a stuck
    // batch otherwise blocks its account's payouts indefinitely, and a stale
    // pending batch must be superseded before an account run could replay it.
    await recoverStuckPayoutBatches(ctx, ensureStripe(), stale);
  }

  const cronRunDate = new Date().toISOString().slice(0, 10);

  // Page through EVERY payout-ready organizer — no result cap. A capped
  // discovery starves accounts past the cap on every run (stable table
  // order), silently leaving their ledger balances unpaid. Per-account work
  // is cheap: fully-settled accounts exit before any Stripe call.
  const seenAccounts = new Set<string>();
  let cursor: string | null = null;
  let isDone = false;
  type PayoutReadyAccountsPage = {
    accounts: string[];
    continueCursor: string;
    isDone: boolean;
  };
  while (!isDone) {
    // eslint-disable-next-line no-sequential-db-queries/sequential-db-get -- Cursor pagination is inherently sequential: each page's cursor comes from the previous result. Not an N+1 per-id fetch.
    const page: PayoutReadyAccountsPage = await ctx.runQuery(
      internal.stripe.connect.listPayoutReadyConnectedAccounts,
      {cursor, numItems: 100},
    );
    cursor = page.continueCursor;
    isDone = page.isDone;

    for (const connectedAccountId of page.accounts) {
      if (seenAccounts.has(connectedAccountId)) continue;
      seenAccounts.add(connectedAccountId);
      try {
        await processAccountPayout(ctx, {
          stripe: ensureStripe(),
          connectedAccountId,
          eligibleBeforeMs,
          cronRunDate,
        });
      } catch (err: unknown) {
        logger.error(
          'stripe',
          'processAccountPayout failed',
          summarizeStripeError(err),
          {connectedAccountId},
        );
      }
    }
  }

  if (seenAccounts.size === 0) {
    logger.info('stripe', 'No payout-ready Connect accounts');
  }

  return null;
}
