import type {Doc, Id} from '../../_generated/dataModel';
import type {ActionCtx, MutationCtx, QueryCtx} from '../../_generated/server';
import {api, internal} from '../../_generated/api';
import {ConvexError, type Infer} from 'convex/values';
import {isRecord} from '@shared/type-guards';
import type {beginCheckoutResultValidator} from '../../lib/orders/validators';
import {getAuthUser, getAuthUserId} from '../../lib/auth_identity';
import {resolveCallerIdentity} from '../../lib/caller_identity';
import {requireGuestCheckoutAccess} from '../../lib/access';
import {stripePool} from '../../lib/resilience';
import {rateLimiter} from '../../lib/rate_limits';
import {
  isActiveTicketStatus,
  isRefundedTicketStatus,
  isUnresolvedCheckoutSessionOrder,
  isUsedTicketStatus,
  isValidTicketStatus,
  type OrderFinancialEventKind,
  type TicketOrderKind,
  type TicketOrderState,
  type TicketTierId,
} from '../../lib/validators/ticketing';
import {buildTicketRosterProjection} from '../../lib/ticket_roster_projection';
import {recordAuditLog} from '../../lib/audit_log';
import {getAppErrorCode} from '../../lib/errors';
import {logger} from '../../lib/logger';
import {
  completePrimaryOrderState,
  completeResaleOrderState,
} from '../../lib/orders/complete';
import {decrementEventCheckInCount} from '../../lib/events/check_in_counter';
import {
  appendFinancialEvent,
  findExistingRefundFinancialEvent,
} from '../../lib/orders/financial_events';
import {findGuestSessionByToken} from '../../lib/guest_sessions/lifecycle';
import {prepareLateInvalidRefundState} from '../../lib/orders/late_invalid';
import {
  openPrimaryOrderState,
  openResaleOrderState,
} from '../../lib/orders/open';
import {getPrimaryHeldInventoryReconciliation} from '../../lib/orders/inventory_reconciliation';
import type {CheckoutThemeMode} from '../../lib/orders/validators';
import {releaseOpenOrder, releaseOrderState} from '../../lib/orders/release';
import {
  assertValidListingTransition,
  buildCancellationPatch,
} from '../../lib/resale_listing_transitions';
import {reopenResaleListing} from '../../lib/resale/helpers';
import {assertPaidOrderMinAmount} from '../../lib/payments/pricing';
import {withTicketTierCountDelta} from '../../lib/orders/inventory';
import {
  assertValidIdempotencyKey,
  getOrderForCaller,
  throwOrderError,
} from '../../lib/orders/access';
import {calculateRefundedTicketCount} from '../../lib/payments/refunds';
import {getTicketIdsAwaitingRefund} from '../../lib/payments/refund_requests';
import {loadOrderFinancial} from '../../lib/orders/financial_reporting';
import {
  guardAndEnqueueRefundConfirmation,
  parkRefundConfirmationForRetry,
} from '../../lib/orders/refund_confirmation';
import {takeFromQuery} from '../../lib/query_scan';
import {platformReplyToAddress} from '../../lib/email/reply_to';
import {refundConfirmationTemplate} from '../../email/templates';
import {ORDER_RELEASE_GRACE_MS} from '../../lib/constants';
import {LEGAL_TERMS_VERSION} from '@shared/constants';

type CheckoutFailureStage =
  'account_setup' | 'checkout_session' | 'payment_intent';

type OpenArgs = {
  eventId: Id<'events'>;
  quantity: number;
  tier: TicketTierId;
  totalAmount: number;
  acknowledgedPaidOrderId?: Id<'ticket_orders'>;
};

type OpenForGuestArgs = OpenArgs & {
  sessionToken: string;
  termsAccepted: boolean;
};
type OpenResaleArgs = Omit<OpenArgs, 'quantity'>;
type ClaimFreeTicketArgs = Omit<
  OpenArgs,
  'totalAmount' | 'acknowledgedPaidOrderId'
> & {
  // Optional for rollout backward-compat: old website clients loaded before
  // this deploy call without the key. Absent behaves as a fresh claim.
  idempotencyKey?: string;
};
type ClaimFreeTicketAsGuestArgs = ClaimFreeTicketArgs & {
  sessionToken: string;
  termsAccepted: boolean;
};

type StartCheckoutArgs = {
  orderId: Id<'ticket_orders'>;
  checkoutTheme?: 'light' | 'dark';
  sessionToken?: string;
};

type SyncCheckoutSessionArgs = {
  checkoutSessionId: string;
  sessionToken?: string;
};

type GetCheckoutStatusArgs = {
  orderId: Id<'ticket_orders'>;
  sessionToken?: string;
};

type GetInternalArgs = {orderId: Id<'ticket_orders'>};
type NormalizeTicketOrderIdArgs = {candidate: string};
type GetByCheckoutSessionIdArgs = {stripeCheckoutSessionId: string};
type GetByStripePaymentIntentIdArgs = {stripePaymentIntentId: string};

type BeginCheckoutSessionCreationArgs = {
  orderId: Id<'ticket_orders'>;
  checkoutTheme: CheckoutThemeMode;
  eventName: string;
  ticketDescription: string;
  buyerEmail?: string;
  minExpiresAtMs: number;
  replaceStaleExpiresAtMs?: number;
  callerGuestSessionId?: Id<'guest_sessions'>;
  callerGuestSessionToken?: string;
};

type BindCheckoutSessionArgs = {
  orderId: Id<'ticket_orders'>;
  stripeCheckoutSessionId: string;
  expiresAt?: number;
  callerGuestSessionId?: Id<'guest_sessions'>;
  callerGuestSessionToken?: string;
};

type ExpireArgs = {
  orderId: Id<'ticket_orders'>;
  force?: boolean;
  stripeCheckoutSessionId?: string;
};

type ReleaseForPaymentFailureArgs = {
  orderId: Id<'ticket_orders'>;
  errorCode?: string;
  failureStage?: CheckoutFailureStage;
};

type PrepareStripeOrderSettlementArgs = {
  orderId: Id<'ticket_orders'>;
  stripeCheckoutSessionId?: string;
  stripePaymentIntentId?: string;
  stripeChargeId?: string;
  stripeEventId?: string;
  note?: string;
};

type RecordFinancialEventArgs = {
  orderId: Id<'ticket_orders'>;
  eventId: Id<'events'>;
  kind: OrderFinancialEventKind;
  amountCents?: number;
  stripePaymentIntentId?: string;
  stripeChargeId?: string;
  stripeRefundId?: string;
  stripeDisputeId?: string;
  stripeEventId?: string;
  connectedAccountId?: string;
  processorFeeCents?: number;
  platformFeeCents?: number;
  connectedAccountNetCents?: number;
  note?: string;
  occurredAt?: number;
};

type ApplyExternalRefundArgs = {
  orderId: Id<'ticket_orders'>;
  refundedAmountCents: number;
  stripeRefundId?: string;
  ledgerRefundAmountCents?: number;
  ticketIdsToRefund?: Id<'tickets'>[];
  /** Tickets the refunds were for. Cancelled first, if the money covers them. */
  preferredTicketIds?: string[];
  refundedBy?: Id<'users'>;
  lostProcessingFeeCents?: number;
  processorFeeCents?: number;
  platformFeeCents?: number;
  connectedAccountNetCents?: number;
  auditAction?: 'payment.refund' | 'payment.force-refund-all' | 'ticket.refund';
  auditSource?: string;
};

type CancelOpenOrdersForEventArgs = {eventId: Id<'events'>};
type GetHeldInventoryReconciliationArgs = {eventId: Id<'events'>};

type CheckoutSessionResult = {
  orderId: Id<'ticket_orders'>;
  clientSecret: string;
  stripeCheckoutSessionId: string;
  expiresAt: number;
  connectedAccountId: string | null;
};

type CheckoutStatusResult = {
  orderId: Id<'ticket_orders'>;
  state: TicketOrderState;
  kind: TicketOrderKind;
  expiresAt: number;
  completedAt?: number;
  releasedAt?: number;
};

type StripeOrderSettlementResult = CheckoutStatusResult & {
  outcome: 'completed' | 'refund_required' | 'already_refunded';
  /** Set with `refund_required`: the recorded refund to submit. */
  refundRequestId?: Id<'refund_requests'>;
  eventId?: Id<'events'>;
  refundedAmountCents?: number;
  stripePaymentIntentId?: string;
  stripeChargeId?: string;
};

function toOpenOrderResult(order: {
  _id: Id<'ticket_orders'>;
  expiresAt: number;
  state: 'open' | 'completed' | 'released';
}) {
  return {
    orderId: order._id,
    expiresAt: order.expiresAt,
    state: order.state,
  };
}

function getGuestTermsEvidence(termsAccepted: boolean): {
  tosAcceptedAt: number;
  tosVersion: string;
} {
  if (termsAccepted !== true) {
    throwOrderError(
      'TERMS_NOT_ACCEPTED',
      'You must accept the terms of service to continue',
    );
  }

  return {tosAcceptedAt: Date.now(), tosVersion: LEGAL_TERMS_VERSION};
}

function toCheckoutStatus(order: {
  _id: Id<'ticket_orders'>;
  state: 'open' | 'completed' | 'released';
  kind: 'primary' | 'resale';
  expiresAt: number;
  completedAt?: number;
  releasedAt?: number;
}): CheckoutStatusResult {
  return {
    orderId: order._id,
    state: order.state,
    kind: order.kind,
    expiresAt: order.expiresAt,
    completedAt: order.completedAt,
    releasedAt: order.releasedAt,
  };
}

/**
 * Resolve a prior free-ticket claim that this exact idempotency key may replay.
 *
 * The key is minted per claim attempt on the frontend and reused verbatim
 * across the Convex client's automatic mutation retries, so a match here is a
 * genuine retry of an already-completed claim — replay it instead of issuing a
 * second ticket. A deliberate new claim arrives with a fresh key, finds no
 * match, and proceeds to create a new order (subject to `assertTicketLimit`).
 *
 * The key is absent for old website clients that were loaded before this
 * version deployed (Convex ships the backend ahead of the frontend). Convex
 * still executes each client mutation call exactly once, so a missing key is
 * treated as a fresh claim: skip the replay lookup and fall through to a
 * normal order create, which `assertTicketLimit` still bounds. A present key
 * is validated and length-bounded before it is used for an index lookup or
 * persisted, since these are public, attacker-reachable mutations.
 *
 * Scoped to the caller (userId / guestSessionId) as defense in depth; the key
 * itself is globally unique, but scoping guarantees one owner can never replay
 * another's order even in the astronomically unlikely event of a collision.
 *
 * A key that resolves to an order whose shape does not match the current claim
 * (different event/tier/quantity, or not a completed free primary order) is a
 * client contract violation — the same key was sent for a different claim.
 * Reject it loudly rather than silently replaying the wrong order or issuing no
 * ticket, which is the exact silent-drop failure this fix exists to prevent.
 */
async function resolveReplayableFreeClaim(
  ctx: MutationCtx,
  identity:
    | {type: 'user'; userId: Id<'users'>}
    | {type: 'guest'; guestSessionId: Id<'guest_sessions'>},
  args: ClaimFreeTicketArgs,
): Promise<Doc<'ticket_orders'> | null> {
  // Old client (arg predates this deploy): behave as a fresh claim. Querying
  // the index with an `undefined` key would match every keyless order, so the
  // lookup must be skipped entirely, not run with an empty value.
  if (args.idempotencyKey === undefined) {
    return null;
  }
  assertValidIdempotencyKey(args.idempotencyKey);

  const existing =
    identity.type === 'user'
      ? await ctx.db
          .query('ticket_orders')
          .withIndex('by_owner_user_idempotencyKey', (q) =>
            q
              .eq('userId', identity.userId)
              .eq('idempotencyKey', args.idempotencyKey),
          )
          .first()
      : await ctx.db
          .query('ticket_orders')
          .withIndex('by_owner_guest_idempotencyKey', (q) =>
            q
              .eq('guestSessionId', identity.guestSessionId)
              .eq('idempotencyKey', args.idempotencyKey),
          )
          .first();

  if (!existing) {
    return null;
  }

  const matchesClaim =
    existing.state === 'completed' &&
    existing.kind === 'primary' &&
    existing.amountCents === 0 &&
    existing.eventId === args.eventId &&
    existing.tier === args.tier &&
    existing.quantity === args.quantity;

  if (!matchesClaim) {
    throwOrderError(
      'INVALID_STATE',
      'This idempotency key was already used for a different claim',
    );
  }

  return existing;
}

async function resolveOrderCallerForQuery(
  ctx: QueryCtx,
  sessionToken?: string,
) {
  const user = await getAuthUser(ctx);
  if (user) {
    if (!user?.email) {
      throwOrderError('FORBIDDEN', 'Authenticated user record is invalid');
    }
    return {type: 'user' as const, userId: user._id, email: user.email};
  }

  if (!sessionToken) {
    throwOrderError('FORBIDDEN', 'Guest session required');
  }

  // Pure token lookup — query handlers must stay deterministic, so freshness
  // is intentionally NOT checked here. The order's `guestSessionId` match in
  // getOrderForCaller is the access control; the order state itself encodes
  // whether checkout is still viable. Mutations re-check freshness against
  // wall-clock independently.
  const guestSession = await findGuestSessionByToken(ctx, sessionToken);
  if (
    !guestSession ||
    guestSession.convertedToUserId ||
    guestSession.retiredAt !== undefined
  ) {
    throwOrderError(
      'RESERVATION_EXPIRED',
      'Guest session is invalid or expired',
    );
  }

  return {
    type: 'guest' as const,
    guestSessionId: guestSession._id,
    email: guestSession.email,
    guestOwnerKey: `session:${guestSession._id}`,
  };
}

export async function openHandler(ctx: MutationCtx, args: OpenArgs) {
  const identity = await resolveCallerIdentity(ctx);
  if (identity.type !== 'user') {
    throwOrderError('FORBIDDEN', 'Authentication is required');
  }
  assertPaidOrderMinAmount(args.totalAmount);

  await rateLimiter.limit(ctx, 'orderOpen', {
    key: `${identity.userId}:${args.eventId}`,
    throws: true,
  });

  const order = await openPrimaryOrderState(ctx, {
    identity,
    eventId: args.eventId,
    quantity: args.quantity,
    tier: args.tier,
    amountCents: args.totalAmount,
    acknowledgedPaidOrderId: args.acknowledgedPaidOrderId,
  });

  return toOpenOrderResult(order);
}

export async function openForGuestHandler(
  ctx: MutationCtx,
  args: OpenForGuestArgs,
) {
  const identity = await resolveCallerIdentity(ctx, args.sessionToken);
  if (identity.type !== 'guest') {
    throwOrderError('FORBIDDEN', 'Guest session required');
  }
  assertPaidOrderMinAmount(args.totalAmount);

  const termsEvidence = getGuestTermsEvidence(args.termsAccepted);

  await rateLimiter.limit(ctx, 'orderOpenForGuest', {
    key: `${identity.guestOwnerKey}:${args.eventId}`,
    throws: true,
  });

  const order = await openPrimaryOrderState(ctx, {
    identity,
    eventId: args.eventId,
    quantity: args.quantity,
    tier: args.tier,
    amountCents: args.totalAmount,
    acknowledgedPaidOrderId: args.acknowledgedPaidOrderId,
    ...termsEvidence,
  });

  return toOpenOrderResult(order);
}

export async function openResaleHandler(
  ctx: MutationCtx,
  args: OpenResaleArgs,
) {
  const identity = await resolveCallerIdentity(ctx);
  if (identity.type !== 'user') {
    throwOrderError('FORBIDDEN', 'Authentication is required');
  }
  assertPaidOrderMinAmount(args.totalAmount);

  await rateLimiter.limit(ctx, 'orderOpenResale', {
    key: `${identity.userId}:${args.eventId}`,
    throws: true,
  });

  const order = await openResaleOrderState(ctx, {
    identity,
    eventId: args.eventId,
    tier: args.tier,
    amountCents: args.totalAmount,
    acknowledgedPaidOrderId: args.acknowledgedPaidOrderId,
  });

  return toOpenOrderResult(order);
}

export async function claimFreeTicketHandler(
  ctx: MutationCtx,
  args: ClaimFreeTicketArgs,
) {
  const identity = await resolveCallerIdentity(ctx);
  if (identity.type !== 'user') {
    throwOrderError('FORBIDDEN', 'Authentication is required');
  }

  const existingClaim = await resolveReplayableFreeClaim(ctx, identity, args);
  if (existingClaim) {
    return {success: true, orderId: existingClaim._id};
  }

  await rateLimiter.limit(ctx, 'orderClaimFreeTicket', {
    key: identity.userId,
    throws: true,
  });

  const order = await openPrimaryOrderState(ctx, {
    identity,
    eventId: args.eventId,
    quantity: args.quantity,
    tier: args.tier,
    amountCents: 0,
    idempotencyKey: args.idempotencyKey,
  });
  await completePrimaryOrderState(ctx, {
    orderId: order._id,
    note: 'free_ticket',
  });
  return {success: true, orderId: order._id};
}

export async function claimFreeTicketAsGuestHandler(
  ctx: MutationCtx,
  args: ClaimFreeTicketAsGuestArgs,
) {
  const identity = await resolveCallerIdentity(ctx, args.sessionToken);
  if (identity.type !== 'guest') {
    throwOrderError('FORBIDDEN', 'Guest session required');
  }

  // Reject refusal even if the idempotency key can replay an existing order.
  const termsEvidence = getGuestTermsEvidence(args.termsAccepted);

  const existingClaim = await resolveReplayableFreeClaim(ctx, identity, args);
  if (existingClaim) {
    return {success: true, orderId: existingClaim._id};
  }

  await rateLimiter.limit(ctx, 'orderClaimFreeTicketForGuest', {
    key: identity.guestOwnerKey,
    throws: true,
  });

  const order = await openPrimaryOrderState(ctx, {
    identity,
    eventId: args.eventId,
    quantity: args.quantity,
    tier: args.tier,
    amountCents: 0,
    ...termsEvidence,
    idempotencyKey: args.idempotencyKey,
  });
  await completePrimaryOrderState(ctx, {
    orderId: order._id,
    note: 'free_ticket',
  });
  return {success: true, orderId: order._id};
}

type Purchase =
  | ({kind: 'primary'} & OpenArgs)
  | ({kind: 'guest'} & OpenForGuestArgs)
  | ({kind: 'resale'} & OpenResaleArgs);

async function reserveCheckout(ctx: ActionCtx, purchase: Purchase) {
  switch (purchase.kind) {
    case 'primary': {
      const {kind: _, ...args} = purchase;
      return ctx.runMutation(api.orders.core.open, args);
    }
    case 'guest': {
      const {kind: _, ...args} = purchase;
      return ctx.runMutation(api.orders.core.openForGuest, args);
    }
    case 'resale': {
      const {kind: _, ...args} = purchase;
      return ctx.runMutation(api.orders.core.openResale, args);
    }
  }
}

async function reconcilePreviousCheckout(
  ctx: ActionCtx,
  id: Id<'ticket_orders'>,
): Promise<Doc<'ticket_orders'> | null> {
  await ctx.runMutation(internal.lib.rate_limits.applyOrderActionRateLimit, {
    name: 'orderStartCheckout',
    key: id,
  });
  await ctx.runAction(internal.stripe.actions.reconcileCheckoutSession, {
    orderId: id,
  });
  return ctx.runQuery(internal.orders.core.getInternal, {orderId: id});
}

export async function beginCheckoutHandler(
  ctx: ActionCtx,
  {
    purchase,
    checkoutTheme,
  }: {purchase: Purchase; checkoutTheme: CheckoutThemeMode},
): Promise<Infer<typeof beginCheckoutResultValidator>> {
  // Never chase competing tabs. One reconciliation permits one fresh,
  // transactional reservation check. Another conflict stops this request.
  for (let attempt = 0; ; attempt++) {
    try {
      const reservation = await reserveCheckout(ctx, purchase);
      const session = await startCheckoutHandler(ctx, {
        orderId: reservation.orderId,
        checkoutTheme,
        ...(purchase.kind === 'guest'
          ? {sessionToken: purchase.sessionToken}
          : {}),
      });
      return {kind: 'checkout', session};
    } catch (error: unknown) {
      if (!(error instanceof ConvexError) || !isRecord(error.data)) throw error;
      const {code, orderId, quantity, completedAt, stripeCheckoutSessionId} =
        error.data;
      if (typeof orderId !== 'string') throw error;
      const id = orderId as Id<'ticket_orders'>;
      if (
        code === 'EXISTING_PAID_ORDER' &&
        typeof quantity === 'number' &&
        typeof completedAt === 'number'
      ) {
        return {
          kind: 'already_paid',
          order: {orderId: id, quantity, completedAt},
        };
      }
      if (typeof stripeCheckoutSessionId !== 'string') throw error;
      const previous = {orderId: id, stripeCheckoutSessionId};
      if (code === 'ORDER_PAYMENT_CONFIRMING')
        return {kind: 'pending_confirmation', ...previous};
      if (code !== 'CHECKOUT_RECONCILIATION_REQUIRED') throw error;
      if (attempt > 0) return {kind: 'unconfirmed', ...previous};
      try {
        const order = await reconcilePreviousCheckout(ctx, id);
        if (order?.state === 'completed')
          return {
            kind: 'already_paid',
            order: {
              orderId: id,
              quantity: order.quantity,
              completedAt: order.completedAt ?? order._creationTime,
            },
          };
        if (order?.stripeCheckoutSessionState === 'closed') continue;
      } catch (err: unknown) {
        logger.warn('orders', 'Could not confirm previous checkout', err, {
          orderId: id,
        });
      }
      return {kind: 'unconfirmed', ...previous};
    }
  }
}

export async function startCheckoutHandler(
  ctx: ActionCtx,
  args: StartCheckoutArgs,
): Promise<CheckoutSessionResult> {
  await ctx.runMutation(internal.lib.rate_limits.applyOrderActionRateLimit, {
    name: 'orderStartCheckout',
    key: args.orderId,
  });

  const result: CheckoutSessionResult = await ctx.runAction(
    internal.stripe.actions.startTicketOrderCheckoutSession,
    args,
  );
  return result;
}

export async function syncCheckoutSessionHandler(
  ctx: ActionCtx,
  args: SyncCheckoutSessionArgs,
): Promise<CheckoutStatusResult> {
  await ctx.runMutation(internal.lib.rate_limits.applyOrderActionRateLimit, {
    name: 'orderSyncCheckoutSession',
    key: args.checkoutSessionId,
  });

  const result: CheckoutStatusResult = await ctx.runAction(
    internal.stripe.actions.syncTicketOrderCheckoutSession,
    args,
  );
  return result;
}

export async function getCheckoutStatusHandler(
  ctx: QueryCtx,
  args: GetCheckoutStatusArgs,
) {
  const identity = await resolveOrderCallerForQuery(ctx, args.sessionToken);
  const order = await getOrderForCaller(ctx.db, {
    orderId: args.orderId,
    identity,
  });
  return {
    orderId: order._id,
    state: order.state,
    kind: order.kind,
    expiresAt: order.expiresAt,
    completedAt: order.completedAt,
    releasedAt: order.releasedAt,
  };
}

export async function listMyOrdersHandler(ctx: QueryCtx) {
  const userId = await getAuthUserId(ctx);
  if (!userId) return [];

  const latestOrders: Doc<'ticket_orders'>[] = [];
  const query = ctx.db
    .query('ticket_orders')
    .withIndex('by_owner_user_event_state', (q) => q.eq('userId', userId));

  for await (const order of query) {
    latestOrders.push(order);
    latestOrders.sort((a, b) => b._creationTime - a._creationTime);
    if (latestOrders.length > 100) {
      latestOrders.pop();
    }
  }

  return latestOrders.map((order) => ({
    _id: order._id,
    eventId: order.eventId,
    kind: order.kind,
    state: order.state,
    quantity: order.quantity,
    tier: order.tier,
    amountCents: order.amountCents,
    expiresAt: order.expiresAt,
    completedAt: order.completedAt,
    releasedAt: order.releasedAt,
    releaseReason: order.releaseReason,
  }));
}

export async function getInternalHandler(ctx: QueryCtx, args: GetInternalArgs) {
  return await ctx.db.get('ticket_orders', args.orderId);
}

export async function getHeldInventoryReconciliationHandler(
  ctx: QueryCtx,
  args: GetHeldInventoryReconciliationArgs,
) {
  return await getPrimaryHeldInventoryReconciliation(ctx, args.eventId);
}

export async function normalizeTicketOrderIdHandler(
  ctx: QueryCtx,
  args: NormalizeTicketOrderIdArgs,
) {
  return ctx.db.normalizeId('ticket_orders', args.candidate);
}

export async function getByCheckoutSessionIdHandler(
  ctx: QueryCtx,
  args: GetByCheckoutSessionIdArgs,
) {
  return await ctx.db
    .query('ticket_orders')
    .withIndex('by_stripeCheckoutSessionId', (q) =>
      q.eq('stripeCheckoutSessionId', args.stripeCheckoutSessionId),
    )
    .first();
}

export async function getByStripePaymentIntentIdHandler(
  ctx: QueryCtx,
  args: GetByStripePaymentIntentIdArgs,
) {
  return await ctx.db
    .query('ticket_orders')
    .withIndex('by_stripePaymentIntentId', (q) =>
      q.eq('stripePaymentIntentId', args.stripePaymentIntentId),
    )
    .first();
}

export async function assertGuestCheckoutAccessHandler(
  ctx: QueryCtx,
  args: {
    orderId: Id<'ticket_orders'>;
    callerGuestSessionId: Id<'guest_sessions'>;
    callerGuestSessionToken: string;
    now: number;
  },
): Promise<null> {
  const order = await ctx.db.get('ticket_orders', args.orderId);
  if (!order) {
    throwOrderError('INVALID_STATE', 'Order not found');
  }
  await requireGuestCheckoutAccess(ctx, order, args);
  return null;
}

export async function beginCheckoutSessionCreationHandler(
  ctx: MutationCtx,
  args: BeginCheckoutSessionCreationArgs,
) {
  const order = await ctx.db.get('ticket_orders', args.orderId);
  if (!order) {
    throwOrderError('INVALID_STATE', 'Order not found');
  }

  const now = Date.now();
  if (args.callerGuestSessionId !== undefined) {
    if (!args.callerGuestSessionToken) {
      throwOrderError(
        'RESERVATION_EXPIRED',
        'Guest session is invalid or expired',
      );
    }
    await requireGuestCheckoutAccess(ctx, order, {
      callerGuestSessionId: args.callerGuestSessionId,
      callerGuestSessionToken: args.callerGuestSessionToken,
      now,
    });
  }

  if (order.state !== 'open') {
    throwOrderError('ORDER_NOT_OPEN', 'This reservation is no longer open');
  }
  if (order.expiresAt <= now) {
    throwOrderError('RESERVATION_EXPIRED', 'This reservation has expired');
  }

  if (order.stripeCheckoutSessionId) {
    return {
      kind: 'bound' as const,
      stripeCheckoutSessionId: order.stripeCheckoutSessionId,
      expiresAt: order.expiresAt,
      connectedAccountId: order.connectedAccountId ?? null,
    };
  }

  const expiresAtMs = Math.max(order.expiresAt, args.minExpiresAtMs);
  const existingRequest = order.stripeCheckoutSessionRequest;
  const shouldRefreshStaleRequest =
    existingRequest !== undefined &&
    args.replaceStaleExpiresAtMs !== undefined &&
    existingRequest.expiresAtMs === args.replaceStaleExpiresAtMs &&
    args.minExpiresAtMs > existingRequest.expiresAtMs;
  const request = shouldRefreshStaleRequest
    ? {
        ...existingRequest,
        expiresAtMs,
      }
    : (existingRequest ?? {
        expiresAtMs,
        checkoutTheme: args.checkoutTheme,
        eventName: args.eventName,
        ticketDescription: args.ticketDescription,
        ...(args.buyerEmail ? {buyerEmail: args.buyerEmail} : {}),
      });

  if (!existingRequest || shouldRefreshStaleRequest) {
    await ctx.db.patch('ticket_orders', args.orderId, {
      stripeCheckoutSessionState: 'creating',
      stripeCheckoutSessionRequest: request,
      expiresAt: request.expiresAtMs,
    });
  }

  return {
    kind: 'create' as const,
    request,
    expiresAt: request.expiresAtMs,
    connectedAccountId: order.connectedAccountId ?? null,
  };
}

export async function bindCheckoutSessionHandler(
  ctx: MutationCtx,
  args: BindCheckoutSessionArgs,
) {
  const order = await ctx.db.get('ticket_orders', args.orderId);
  if (!order) {
    throwOrderError('INVALID_STATE', 'Order not found');
  }

  if (args.callerGuestSessionId !== undefined) {
    if (!args.callerGuestSessionToken) {
      throwOrderError(
        'RESERVATION_EXPIRED',
        'Guest session is invalid or expired',
      );
    }
    await requireGuestCheckoutAccess(ctx, order, {
      callerGuestSessionId: args.callerGuestSessionId,
      callerGuestSessionToken: args.callerGuestSessionToken,
      now: Date.now(),
    });
  }

  if (order.state !== 'open') {
    throwOrderError('ORDER_NOT_OPEN', 'This reservation is no longer open');
  }

  if (
    order.stripeCheckoutSessionId &&
    order.stripeCheckoutSessionId !== args.stripeCheckoutSessionId
  ) {
    return {
      bound: false,
      orderId: order._id,
      clientSecret: '',
      stripeCheckoutSessionId: order.stripeCheckoutSessionId,
      expiresAt: order.expiresAt,
      connectedAccountId: order.connectedAccountId ?? null,
    };
  }

  const resolvedExpiresAt =
    args.expiresAt !== undefined && args.expiresAt > order.expiresAt
      ? args.expiresAt
      : order.expiresAt;

  const patch: {
    stripeCheckoutSessionId?: string;
    stripeCheckoutSessionState?: Doc<'ticket_orders'>['stripeCheckoutSessionState'];
    expiresAt?: number;
  } = {};
  if (order.stripeCheckoutSessionId !== args.stripeCheckoutSessionId) {
    patch.stripeCheckoutSessionId = args.stripeCheckoutSessionId;
  }
  if (
    order.stripeCheckoutSessionState === undefined ||
    order.stripeCheckoutSessionState === 'creating'
  ) {
    patch.stripeCheckoutSessionState = 'active';
  }
  if (resolvedExpiresAt !== order.expiresAt) {
    patch.expiresAt = resolvedExpiresAt;
  }
  if (Object.keys(patch).length > 0) {
    await ctx.db.patch('ticket_orders', args.orderId, patch);
  }

  return {
    bound: true,
    orderId: order._id,
    clientSecret: '',
    stripeCheckoutSessionId: args.stripeCheckoutSessionId,
    expiresAt: resolvedExpiresAt,
    connectedAccountId: order.connectedAccountId ?? null,
  };
}

export async function flagCheckoutForReviewHandler(
  ctx: MutationCtx,
  args: {orderId: Id<'ticket_orders'>; stripeCheckoutSessionId: string},
) {
  const order = await ctx.db.get('ticket_orders', args.orderId);
  if (
    order?.stripeCheckoutSessionId === args.stripeCheckoutSessionId &&
    order.state !== 'completed' &&
    order.stripeCheckoutSessionState !== 'closed' &&
    order.stripeCheckoutSessionState !== 'settled'
  ) {
    await ctx.db.patch('ticket_orders', order._id, {
      stripeCheckoutSessionState: 'needs_review',
    });
  }
  return null;
}

const CHECKOUT_RECONCILE_COOLDOWN_MS = 2 * 60_000;
const CHECKOUT_RECONCILE_SWEEP_BATCH_SIZE = 50;
const CHECKOUT_RECONCILE_SWEEP_SCAN_LIMIT = 200;

export async function sweepCheckoutSessionsHandler(ctx: MutationCtx) {
  const now = Date.now();
  const overdue = await ctx.db
    .query('ticket_orders')
    .withIndex('by_sessionState_and_expiresAt', (q) =>
      q.eq('stripeCheckoutSessionState', 'active').lte('expiresAt', now),
    )
    .take(CHECKOUT_RECONCILE_SWEEP_SCAN_LIMIT);
  const ready = overdue
    .filter(
      (order) =>
        (order.lastCheckoutReconcileAttemptAt ?? 0) <=
        now - CHECKOUT_RECONCILE_COOLDOWN_MS,
    )
    .slice(0, CHECKOUT_RECONCILE_SWEEP_BATCH_SIZE);
  if (ready.length) {
    await Promise.all(
      ready.map((order) =>
        ctx.db.patch('ticket_orders', order._id, {
          lastCheckoutReconcileAttemptAt: now,
        }),
      ),
    );
    await stripePool.enqueueActionBatch(
      ctx,
      internal.stripe.actions.reconcileCheckoutSession,
      ready.map((order) => ({orderId: order._id})),
      {retry: false},
    );
  }
  return null;
}

export async function expireHandler(ctx: MutationCtx, args: ExpireArgs) {
  const order = await ctx.db.get('ticket_orders', args.orderId);
  if (!order) return null;

  // Record Stripe-confirmed session closure even when the order was already
  // released locally (e.g. superseded or hold-expired before the webhook).
  const matchedBoundSession =
    args.stripeCheckoutSessionId !== undefined &&
    order.stripeCheckoutSessionId === args.stripeCheckoutSessionId;
  if (
    matchedBoundSession &&
    order.state !== 'completed' &&
    order.stripeCheckoutSessionState !== 'settled'
  ) {
    await ctx.db.patch('ticket_orders', args.orderId, {
      stripeCheckoutSessionState: 'closed',
    });
  }

  if (order.state !== 'open') return null;
  if (
    args.stripeCheckoutSessionId !== undefined &&
    order.stripeCheckoutSessionId !== args.stripeCheckoutSessionId
  ) {
    return null;
  }
  const now = Date.now();
  if (!args.force && order.expiresAt > now) {
    await ctx.scheduler.runAfter(
      Math.max(0, order.expiresAt - now + ORDER_RELEASE_GRACE_MS),
      internal.orders.core.expire,
      {orderId: args.orderId},
    );
    return null;
  }

  if (
    !args.force &&
    !matchedBoundSession &&
    order.stripeCheckoutSessionId &&
    order.stripeCheckoutSessionState !== 'closed' &&
    isUnresolvedCheckoutSessionOrder(order, now)
  ) {
    // Bring pre-deploy holds into the sweep even if this job crashes after commit.
    if (!order.stripeCheckoutSessionState) {
      await ctx.db.patch('ticket_orders', order._id, {
        stripeCheckoutSessionState: 'active',
      });
    }
    return null;
  }

  await releaseOrderState(ctx.db, {
    orderId: args.orderId,
    reason: 'expired',
    now,
  });
  return null;
}

export async function releaseForPaymentFailureHandler(
  ctx: MutationCtx,
  args: ReleaseForPaymentFailureArgs,
) {
  const order = await ctx.db.get('ticket_orders', args.orderId);
  if (order?.state !== 'open') {
    return null;
  }
  await releaseOrderState(ctx.db, {
    orderId: args.orderId,
    reason: 'payment_failed',
  });
  return null;
}

export async function completeReleasedOrderHandler(
  ctx: MutationCtx,
  args: PrepareStripeOrderSettlementArgs,
): Promise<null> {
  const order = await ctx.db.get('ticket_orders', args.orderId);
  if (!order) {
    throwOrderError('INVALID_STATE', 'Order not found');
  }

  const completion = {
    ...args,
    releasedOrder: 'caller-rolls-back-on-throw' as const,
  };
  if (order.kind === 'resale') {
    await completeResaleOrderState(ctx, completion);
  } else {
    await completePrimaryOrderState(ctx, completion);
  }
  return null;
}

export async function prepareStripeOrderSettlementHandler(
  ctx: MutationCtx,
  args: PrepareStripeOrderSettlementArgs,
) {
  const order = await ctx.db.get('ticket_orders', args.orderId);
  if (!order) {
    throwOrderError('INVALID_STATE', 'Order not found');
  }

  if (
    args.stripeCheckoutSessionId !== undefined &&
    order.stripeCheckoutSessionId !== undefined &&
    order.stripeCheckoutSessionId !== args.stripeCheckoutSessionId
  ) {
    logger.error('orders', 'Stripe settlement session mismatch on order', {
      orderId: order._id,
      boundSessionId: order.stripeCheckoutSessionId,
      receivedSessionId: args.stripeCheckoutSessionId,
      stripePaymentIntentId: args.stripePaymentIntentId,
    });
    throwOrderError(
      'INVALID_STATE',
      'Order is already bound to a different Checkout Session',
    );
  }

  if (
    (order.stripePaymentIntentId &&
      args.stripePaymentIntentId &&
      order.stripePaymentIntentId !== args.stripePaymentIntentId) ||
    (order.stripeChargeId &&
      args.stripeChargeId &&
      order.stripeChargeId !== args.stripeChargeId)
  ) {
    throwOrderError(
      'INVALID_STATE',
      'This order already has a different Stripe payment',
    );
  }

  if (order.state === 'completed') {
    if (
      (order.stripeCheckoutSessionId !== undefined ||
        args.stripeCheckoutSessionId !== undefined ||
        order.stripeCheckoutSessionState !== undefined) &&
      order.stripeCheckoutSessionState !== 'settled'
    ) {
      await ctx.db.patch('ticket_orders', order._id, {
        stripeCheckoutSessionId:
          order.stripeCheckoutSessionId ?? args.stripeCheckoutSessionId,
        stripeCheckoutSessionState: 'settled',
      });
    }
    return {
      ...toCheckoutStatus(order),
      outcome: 'completed' as const,
    };
  }

  // Run completion inside a nested mutation so any throw rolls back every
  // completion write (listing hold, tickets, inventory, queued seller refund)
  // before we release the order and commit the refund path below.
  // For an open order, only known non-fulfillable app errors (e.g. event
  // paused/cancelled/ended or seller ticket refunded) fall back to auto-refund;
  // unexpected errors still throw so Stripe can retry transiently.
  try {
    await ctx.runMutation(internal.orders.core.completeReleasedOrder, args);
  } catch (error: unknown) {
    const appErrorCode = getAppErrorCode(error);
    if (order.state === 'open' && appErrorCode === null) {
      throw error;
    }

    if (order.state === 'open') {
      await releaseOpenOrder(ctx.db, order, 'late_invalid', Date.now());
    }

    const lateInvalid = await prepareLateInvalidRefundState(ctx, {
      orderId: args.orderId,
      stripeCheckoutSessionId: args.stripeCheckoutSessionId,
      stripePaymentIntentId: args.stripePaymentIntentId,
      stripeChargeId: args.stripeChargeId,
      stripeEventId: args.stripeEventId,
    });
    const outcome = lateInvalid.refundNeedsSubmitting
      ? ('refund_required' as const)
      : ('already_refunded' as const);

    const logMessage = `${order.state === 'open' ? 'Open' : 'Late'} payment for ${order.kind} order ${args.orderId} could not be completed (${outcome})`;
    if (appErrorCode === null) {
      logger.error('orders', logMessage, error);
    } else {
      logger.warn('orders', logMessage, error);
    }

    return {
      ...toCheckoutStatus(lateInvalid.order),
      outcome,
      ...(lateInvalid.refundRequestId
        ? {refundRequestId: lateInvalid.refundRequestId}
        : {}),
      eventId: lateInvalid.order.eventId,
      refundedAmountCents: lateInvalid.refundedAmountCents,
      stripePaymentIntentId:
        args.stripePaymentIntentId ?? lateInvalid.stripePaymentIntentId,
      stripeChargeId: args.stripeChargeId ?? lateInvalid.stripeChargeId,
    };
  }

  const completedOrder = await ctx.db.get('ticket_orders', args.orderId);
  if (!completedOrder) {
    throwOrderError('INVALID_STATE', 'Completed order could not be loaded');
  }
  return {
    ...toCheckoutStatus(completedOrder),
    outcome: 'completed' as const,
  };
}

export async function settlePaidOrderFromStripeHandler(
  ctx: ActionCtx,
  args: PrepareStripeOrderSettlementArgs,
): Promise<CheckoutStatusResult> {
  const result: StripeOrderSettlementResult = await ctx.runMutation(
    internal.orders.core.prepareStripeOrderSettlement,
    args,
  );

  if (result.outcome === 'refund_required') {
    if (!result.refundRequestId) {
      throwOrderError(
        'INVALID_STATE',
        'Late invalid payment could not be refunded automatically',
      );
    }
    await ctx.runAction(internal.stripe.actions.submitRefundRequest, {
      requestId: result.refundRequestId,
    });
  }

  return {
    orderId: result.orderId,
    state: result.state,
    kind: result.kind,
    expiresAt: result.expiresAt,
    completedAt: result.completedAt,
    releasedAt: result.releasedAt,
  };
}

export async function recordFinancialEventHandler(
  ctx: MutationCtx,
  args: RecordFinancialEventArgs,
) {
  await appendFinancialEvent(ctx.db, args);
  return null;
}

type ApplyChargeRefundsArgs = {
  orderId: Id<'ticket_orders'>;
  refunds: {
    stripeRefundId: string;
    amountCents: number;
    preferredTicketIds: string[];
    processorFeeCents?: number;
    platformFeeCents?: number;
    connectedAccountNetCents?: number;
    /**
     * Braket asked for this refund and has already applied it to its own
     * tickets. It only counts toward the total.
     */
    alreadyApplied?: boolean;
  }[];
};

/**
 * Records every refund on a charge. The ledger keeps one row per refund id, so
 * known refunds add nothing. Tickets are counted from the given refunds,
 * because the ledger also keeps refunds that failed or were canceled later.
 *
 * Known refunds go first, then the oldest, so the running total credits each
 * new refund, and its email, with its own tickets. One transaction keeps that
 * order true: the app cannot record its own refund partway through.
 */
export async function applyChargeRefundsHandler(
  ctx: MutationCtx,
  args: ApplyChargeRefundsArgs,
) {
  const recordedRefundIds = new Set<string | undefined>();
  for await (const {stripeRefundId} of ctx.db
    .query('order_financial_events')
    .withIndex('by_order_and_kind', (q) =>
      q.eq('orderId', args.orderId).eq('kind', 'payment_refunded'),
    )) {
    recordedRefundIds.add(stripeRefundId);
  }
  const recordedThenOldestFirst = [...args.refunds].sort(
    (a, b) =>
      Number(recordedRefundIds.has(b.stripeRefundId)) -
      Number(recordedRefundIds.has(a.stripeRefundId)),
  );

  let refundedAmountCents = 0;
  const preferredTicketIds: string[] = [];
  for (const refund of recordedThenOldestFirst) {
    refundedAmountCents += refund.amountCents;
    if (refund.alreadyApplied) continue;
    preferredTicketIds.push(...refund.preferredTicketIds);
    await applyExternalRefundHandler(ctx, {
      orderId: args.orderId,
      refundedAmountCents,
      preferredTicketIds,
      stripeRefundId: refund.stripeRefundId,
      ledgerRefundAmountCents: refund.amountCents,
      processorFeeCents: refund.processorFeeCents,
      platformFeeCents: refund.platformFeeCents,
      connectedAccountNetCents: refund.connectedAccountNetCents,
    });
  }
  return null;
}

export async function applyExternalRefundHandler(
  ctx: MutationCtx,
  args: ApplyExternalRefundArgs,
) {
  const order = await ctx.db.get('ticket_orders', args.orderId);
  if (!order || order.state !== 'completed') {
    return null;
  }

  const financial = await loadOrderFinancial(ctx.db, order._id);
  const previousRefundedAmount = financial?.refundedAmountCents ?? 0;
  const nextRefundedAmount = Math.max(
    previousRefundedAmount,
    Math.min(order.amountCents, args.refundedAmountCents),
  );

  const refundDelta = Math.max(0, nextRefundedAmount - previousRefundedAmount);
  const ledgerRefundAmountCents = args.ledgerRefundAmountCents ?? refundDelta;
  if (
    ledgerRefundAmountCents > 0 ||
    (args.stripeRefundId && args.connectedAccountNetCents !== undefined)
  ) {
    await appendFinancialEvent(ctx.db, {
      orderId: order._id,
      eventId: order.eventId,
      kind: 'payment_refunded',
      amountCents:
        ledgerRefundAmountCents > 0 ? ledgerRefundAmountCents : undefined,
      stripePaymentIntentId: order.stripePaymentIntentId,
      stripeChargeId: order.stripeChargeId,
      stripeRefundId: args.stripeRefundId,
      processorFeeCents: args.processorFeeCents,
      platformFeeCents: args.platformFeeCents,
      connectedAccountNetCents: args.connectedAccountNetCents,
    });
  }

  // The ledger total after this application's append. Its growth is
  // exactly the money of a Stripe refund this order had not recorded yet:
  // the ledger holds one row per refund id, so redeliveries, echoes and
  // retries add nothing.
  const ledgerRefundedAfter =
    (await loadOrderFinancial(ctx.db, order._id))?.refundedAmountCents ?? 0;
  const newlyRecordedRefundCents = Math.max(
    0,
    ledgerRefundedAfter - previousRefundedAmount,
  );

  // Bounded to one order's tickets (product design: 1–10 per order).
  // eslint-disable-next-line @convex-dev/no-collect-in-query
  const orderTickets = await ctx.db
    .query('tickets')
    .withIndex('by_order', (q) => q.eq('orderId', args.orderId))
    .collect();
  orderTickets.sort((a, b) => a._creationTime - b._creationTime);

  const activeTickets = orderTickets.filter((ticket) =>
    isActiveTicketStatus(ticket.status),
  );
  const ticketIdsToRefundSet = args.ticketIdsToRefund
    ? new Set(args.ticketIdsToRefund)
    : null;
  // A resale pays the seller the ticket price minus a fee that stays on the
  // order. Count that fee as paid back, or the refunded total never covers the
  // resold ticket and the next refunded ticket stays valid.
  // A cancelled ticket whose money never arrived, or came back, does not use up
  // any of the refunded total.
  let keptResaleFeeCents = 0;
  let paidBackTicketCount = 0;
  if (!ticketIdsToRefundSet) {
    const unpaidTicketIds = await getTicketIdsWithReturnedRefund(
      ctx,
      order._id,
    );
    for (const ticket of orderTickets) {
      if (!isRefundedTicketStatus(ticket.status)) continue;
      if (unpaidTicketIds.has(ticket._id)) continue;
      const resale = await ctx.db
        .query('resale_listings')
        .withIndex('by_ticket_status', (q) =>
          q.eq('ticketId', ticket._id).eq('status', 'completed'),
        )
        .first();
      const sellerIsUnpaid =
        resale?.sellerRefundState !== undefined &&
        resale.sellerRefundState !== 'completed';
      if (sellerIsUnpaid) continue;
      paidBackTicketCount += 1;
      keptResaleFeeCents += resale?.resaleFeeCents ?? 0;
    }
  }
  const awaitingRefundTicketIds = await getTicketIdsAwaitingRefund(
    ctx.db,
    order._id,
  );
  const ticketsToRefund = ticketIdsToRefundSet
    ? activeTickets.filter((ticket) => ticketIdsToRefundSet.has(ticket._id))
    : (() => {
        // Auto-selection path (external/dashboard refunds with no explicit
        // ticket list, e.g. the Stripe `charge.refunded` webhook). Only
        // `valid` tickets may be invalidated here — `used` (checked-in)
        // tickets are preserved to keep attendance records intact and to
        // avoid freeing physically-occupied inventory, mirroring the admin
        // refund path in payments/refunds.ts. Slicing from valid-only tickets
        // also caps the selection when the refunded amount exceeds the value
        // of the remaining valid tickets, so a `used` ticket is never
        // invalidated to "fill" the refund (that is only ever done via the
        // explicit forceRefundAll path, which passes ticketIdsToRefund).
        const preferredTicketIds = new Set<string>(args.preferredTicketIds);
        const candidates = activeTickets
          .filter(
            (ticket) =>
              !awaitingRefundTicketIds.has(ticket._id) &&
              (isValidTicketStatus(ticket.status) ||
                preferredTicketIds.has(ticket._id)),
          )
          .sort(
            (a, b) =>
              Number(preferredTicketIds.has(b._id)) -
              Number(preferredTicketIds.has(a._id)),
          );
        const refundableTicketCount = calculateRefundedTicketCount(
          order.amountCents,
          order.quantity,
          args.refundedAmountCents + keptResaleFeeCents,
        );
        const newlyRefundableCount = Math.max(
          0,
          refundableTicketCount - paidBackTicketCount,
        );
        // A preferred ticket that was checked in after its refund started uses up
        // that refund, so no other ticket is cancelled in its place.
        return candidates
          .slice(0, newlyRefundableCount)
          .filter((ticket) => isValidTicketStatus(ticket.status));
      })();

  // Remember which tickets this refund paid for, in case it fails later.
  if (args.stripeRefundId) {
    const ledgerRow = await findExistingRefundFinancialEvent(ctx.db, {
      orderId: order._id,
      kind: 'payment_refunded',
      stripeRefundId: args.stripeRefundId,
    });
    const paidTicketIds = new Set([
      ...(ledgerRow?.ticketIds ?? []),
      ...(args.ticketIdsToRefund ?? ticketsToRefund.map((t) => t._id)),
    ]);
    if (ledgerRow && paidTicketIds.size > (ledgerRow.ticketIds?.length ?? 0)) {
      await ctx.db.patch('order_financial_events', ledgerRow._id, {
        ticketIds: [...paidTicketIds],
      });
    }
  }

  for (const ticket of ticketsToRefund) {
    await ctx.db.patch('tickets', ticket._id, {
      status: 'refunded',
      ...buildTicketRosterProjection({
        ticketId: ticket._id,
        status: 'refunded',
        attendeeName: ticket.rosterAttendeeName ?? null,
        email: ticket.rosterEmail ?? null,
        checkedInByName: ticket.rosterCheckedInByName ?? null,
      }),
    });

    // Cancel any open resale listings for the refunded ticket so they cannot
    // linger as zombie rows in availability or the 50-row listing scan.
    const now = Date.now();
    const listedResaleRows = ctx.db
      .query('resale_listings')
      .withIndex('by_ticket_status', (q) =>
        q.eq('ticketId', ticket._id).eq('status', 'listed'),
      );
    for await (const listing of listedResaleRows) {
      assertValidListingTransition(listing.status, 'cancelled');
      await ctx.db.patch(
        'resale_listings',
        listing._id,
        buildCancellationPatch({now}),
      );
    }

    // If a resale buyer acquired this ticket concurrently (e.g. an external
    // Stripe-dashboard refund webhook or narrow race across the Stripe call),
    // release their open buyer order so the pending listing is cancelled too
    // and any captured buyer payment auto-refunds through late settlement.
    const pendingResaleRows = await ctx.db
      .query('resale_listings')
      .withIndex('by_ticket_status', (q) =>
        q.eq('ticketId', ticket._id).eq('status', 'pending'),
      )
      .take(20);
    const pendingBuyerOrders = await Promise.all(
      pendingResaleRows.map((listing) =>
        listing.pendingOrderId
          ? ctx.db.get('ticket_orders', listing.pendingOrderId)
          : Promise.resolve(null),
      ),
    );
    for (let i = 0; i < pendingResaleRows.length; i += 1) {
      const listing = pendingResaleRows[i];
      const buyerOrder = pendingBuyerOrders[i];
      if (buyerOrder && buyerOrder.state === 'open') {
        await releaseOpenOrder(ctx.db, buyerOrder, 'cancelled', now);
      } else {
        await reopenResaleListing(ctx.db, listing._id);
        assertValidListingTransition('listed', 'cancelled');
        await ctx.db.patch(
          'resale_listings',
          listing._id,
          buildCancellationPatch({now}),
        );
      }
    }
  }

  const refundedUsedCount = ticketsToRefund.filter((ticket) =>
    isUsedTicketStatus(ticket.status),
  ).length;

  let event =
    order.kind === 'primary' && ticketsToRefund.length > 0
      ? await ctx.db.get('events', order.eventId)
      : null;
  if (order.kind === 'primary' && ticketsToRefund.length > 0) {
    const inventoryId = event?.inventoryId;
    if (event && inventoryId) {
      const inventory = await ctx.db.get('event_inventory', inventoryId);
      if (inventory && inventory.eventId === event._id) {
        // Every ticket of an order shares the order's tier.
        await ctx.db.patch('event_inventory', inventory._id, {
          soldCount: Math.max(0, inventory.soldCount - ticketsToRefund.length),
          tierCounts: withTicketTierCountDelta(inventory, order.tier, {
            sold: -ticketsToRefund.length,
          }),
        });
      }
    }
  }

  // Keep the check-in count aligned with active `used` tickets when a
  // force-refund invalidates already-checked-in tickets.
  if (refundedUsedCount > 0) {
    await decrementEventCheckInCount(ctx, order.eventId, refundedUsedCount);
  }

  if (args.refundedBy && args.auditAction) {
    event ??= await ctx.db.get('events', order.eventId);
    if (event) {
      await recordAuditLog(ctx, {
        organizerId: event.organizerId,
        actorId: args.refundedBy,
        type: args.auditAction,
        summary: `${args.auditSource ?? 'Refund'} for "${event.title}"`,
        eventId: event._id,
      });
    }
  }

  await confirmAppliedRefund(ctx, {
    order,
    stripeRefundId: args.stripeRefundId,
    newlyRecordedRefundCents,
    ticketsCancelled: ticketsToRefund.length,
    refundedTotalAfter: Math.max(nextRefundedAmount, ledgerRefundedAfter),
    ledgerRefundedAfter,
  });

  return null;
}

/** Cancelled tickets whose refund later failed and was never paid again. */
async function getTicketIdsWithReturnedRefund(
  ctx: MutationCtx,
  orderId: Id<'ticket_orders'>,
): Promise<Set<string>> {
  const paid = new Map<string, string[]>();
  const returned = new Set<string>();
  for await (const row of ctx.db
    .query('order_financial_events')
    .withIndex('by_order', (q) => q.eq('orderId', orderId))) {
    if (!row.stripeRefundId) continue;
    if (row.kind === 'payment_refunded')
      paid.set(row.stripeRefundId, row.ticketIds ?? []);
    if (row.kind === 'payment_refund_failed') returned.add(row.stripeRefundId);
  }
  const unpaid = new Set<string>();
  for (const refundId of returned)
    for (const ticketId of paid.get(refundId) ?? []) unpaid.add(ticketId);
  for (const [refundId, ticketIds] of paid) {
    if (returned.has(refundId)) continue;
    for (const ticketId of ticketIds) unpaid.delete(ticketId);
  }
  return unpaid;
}

/**
 * Newest-first cap on the per-ticket listing scan. A sold ticket has exactly
 * one completed listing and it is necessarily the newest (tickets cannot be
 * relisted after their sale marks them refunded), so a small newest-first
 * window is exact for any realistic relist/cancel history while keeping the
 * read bounded — this runs inside the refund state application, which must
 * never exceed transaction limits after Stripe has already moved money.
 */
const TICKET_LISTING_SCAN_LIMIT = 20;

/**
 * True when this money-only refund amount matches an in-flight resale
 * seller payout for one of the order's tickets. Used to recognize
 * seller-payout refunds arriving via `charge.refunded` before the resale
 * settlement records its financial event (after settlement, the payout's
 * ledger row already exists, so the webhook records no new money). Only
 * listings with status 'completed' and a sellerRefundState of 'pending' or
 * 'retrying' count: 'completed' payouts are already on the ledger and
 * 'failed' is terminal. Each Stripe refund is matched on its own amount, so
 * several payouts on one order are each recognized by their own webhook.
 */
async function matchesInFlightResaleSellerPayout(
  ctx: MutationCtx,
  orderTickets: Array<Doc<'tickets'>>,
  refundAmountCents: number,
): Promise<boolean> {
  for (const ticket of orderTickets) {
    const listings = await takeFromQuery(
      ctx.db
        .query('resale_listings')
        .withIndex('by_ticket', (q) => q.eq('ticketId', ticket._id))
        .order('desc'),
      TICKET_LISTING_SCAN_LIMIT,
    );
    const matched = listings.some(
      (listing) =>
        listing.status === 'completed' &&
        (listing.sellerRefundState === 'pending' ||
          listing.sellerRefundState === 'retrying') &&
        listing.sellerRefundAmountCents === refundAmountCents,
    );
    if (matched) return true;
  }
  return false;
}

/**
 * Buyer confirmation (CUJ 6.9 step 5) for one refund application.
 *
 * One money email per Stripe refund: the amount is the money this
 * application newly recorded on the ledger (that refund's own amount), plus
 * the tickets it cancelled. Stripe's cumulative `amount_refunded` is NOT
 * used for the amount: webhooks arrive in any order and admin actions
 * snapshot the total before refunding, so cumulative deltas mis-attribute
 * money between refunds. An application that records no new money but
 * cancels tickets (a force refund whose echo landed first, or a recorded
 * refund whose own ticket another refund had already cancelled) sends a
 * ticket-only email. Reruns that record nothing and cancel nothing (action
 * retries, webhook redeliveries) send nothing.
 *
 * Money-only refunds matching an in-flight resale seller payout are
 * suppressed: seller proceeds are paid as a Stripe refund against the
 * seller's original order, and when that `charge.refunded` webhook races
 * ahead of the resale settlement's financial event, the in-flight listing
 * is the only signal that the "refund" is really a sale payout.
 *
 * Enqueued inside the refund transaction so the confirmation commits
 * atomically with the refund state; delivery runs out-of-band and can never
 * roll back the accepted Stripe refund.
 */
async function confirmAppliedRefund(
  ctx: MutationCtx,
  args: {
    order: Doc<'ticket_orders'>;
    stripeRefundId: string | undefined;
    newlyRecordedRefundCents: number;
    ticketsCancelled: number;
    /** Best known refunded total after this application, uncapped. */
    refundedTotalAfter: number;
    /** Ledger refunded total after this application's own row. */
    ledgerRefundedAfter: number;
  },
): Promise<void> {
  const {order} = args;
  if (args.newlyRecordedRefundCents === 0 && args.ticketsCancelled === 0) {
    return;
  }

  // Post-application ticket state (this transaction's patches are visible).
  // Bounded to one order's tickets (product design: 1–10 per order).
  // eslint-disable-next-line @convex-dev/no-collect-in-query
  const orderTickets = await ctx.db
    .query('tickets')
    .withIndex('by_order', (q) => q.eq('orderId', order._id))
    .collect();

  if (
    args.ticketsCancelled === 0 &&
    (await matchesInFlightResaleSellerPayout(
      ctx,
      orderTickets,
      args.newlyRecordedRefundCents,
    ))
  ) {
    return;
  }

  const refundedTicketCount = orderTickets.filter((ticket) =>
    isRefundedTicketStatus(ticket.status),
  ).length;
  const isOrderFullyRefunded =
    order.amountCents > 0 && args.refundedTotalAfter >= order.amountCents;
  const event = await ctx.db.get('events', order.eventId);
  await sendRefundConfirmationEmail(ctx, {
    order,
    event,
    // The cumulative cancelled-ticket count is part of the key so a later
    // application of the SAME Stripe refund that cancels additional
    // tickets (a force refund whose webhook echo landed first and only
    // cancelled the valid tickets) sends corrective copy instead of being
    // suppressed as a duplicate.
    //
    // Without a Stripe refund id (zero-dollar cancellations, or a manual
    // money application), the ledger total after the application stands in
    // for the id so two such money refunds never share a key.
    refundDiscriminator: `${args.stripeRefundId ?? `zero-ledger-${args.ledgerRefundedAfter}`}-tickets-${refundedTicketCount}`,
    refundedAmountCents: args.newlyRecordedRefundCents,
    ticketsRefunded: args.ticketsCancelled,
    ticketsRemaining: orderTickets.filter((ticket) =>
      isActiveTicketStatus(ticket.status),
    ).length,
    validTicketsRemaining: orderTickets.filter((ticket) =>
      isValidTicketStatus(ticket.status),
    ).length,
    // Complete once no active ticket remains, or, for paid orders, once
    // every cent is back even if a checked-in ticket survives. The ticket
    // test matters for resellers: a kept resale fee means the refunded
    // total never reaches the order amount.
    isFullRefund:
      !orderTickets.some((ticket) => isActiveTicketStatus(ticket.status)) ||
      isOrderFullyRefunded,
    isOrderFullyRefunded,
  });
}

/**
 * Enqueue the buyer-facing refund confirmation for one applied refund.
 *
 * Idempotency: callers only reach this when the application recorded new
 * ledger money or cancelled tickets, which the ledger and ticket state make
 * once-only. The emailDedup guard (Stripe refund id, or `zero-ledger-{L}`
 * without one, plus the refunded-ticket count) additionally guards against
 * concurrent duplicates for 24h. The guard row commits in the same
 * transaction as the refund state, so a rolled-back application also rolls
 * back the guard and stays sendable.
 *
 * Failure containment is phase-ordered so the refund state application
 * (which must converge with the already-committed Stripe refund) can never
 * fail on email plumbing, and no failure mode burns the dedup slot:
 * 1. Resolve + render (no side effects) — errors log and skip; the slot is
 *    never consumed.
 * 2. Guard, then enqueue — an enqueue error releases the just-inserted
 *    dedup row in the same transaction and parks the rendered email in
 *    `refundConfirmationRetries`, so the refund still commits and the
 *    `retry pending refund confirmations` cron re-sends it after the refund
 *    state has converged. Delivery failures downstream of a successful
 *    enqueue are recorded in emailDeliveryFailures.
 */
async function sendRefundConfirmationEmail(
  ctx: MutationCtx,
  args: {
    order: Doc<'ticket_orders'>;
    event: Doc<'events'> | null;
    refundDiscriminator: string;
    refundedAmountCents: number;
    ticketsRefunded: number;
    ticketsRemaining: number;
    validTicketsRemaining: number;
    isFullRefund: boolean;
    isOrderFullyRefunded: boolean;
  },
): Promise<void> {
  const {order, event} = args;
  const dedupKey = `refund-confirmation-${order._id}-${args.refundDiscriminator}`;

  let recipient: string;
  let subject: string;
  let html: string;
  try {
    let resolvedRecipient: string | null = null;
    if (order.userId) {
      const user = await ctx.db.get('users', order.userId);
      resolvedRecipient = user?.email ?? null;
    } else if (order.guestSessionId) {
      const guestSession = await ctx.db.get(
        'guest_sessions',
        order.guestSessionId,
      );
      resolvedRecipient = guestSession?.email ?? null;
    }
    if (!resolvedRecipient) {
      logger.warn(
        'payments',
        'Refund confirmation skipped: order has no reachable recipient',
        {orderId: order._id, refundDiscriminator: args.refundDiscriminator},
      );
      return;
    }
    if (!event) {
      logger.warn(
        'payments',
        'Refund confirmation skipped: order event is missing',
        {orderId: order._id, refundDiscriminator: args.refundDiscriminator},
      );
      return;
    }
    recipient = resolvedRecipient;
    ({subject, html} = refundConfirmationTemplate({
      event: {
        title: event.title,
        date: event.date,
        endDate: event.endDate,
        location: event.location,
      },
      refundedAmountCents: args.refundedAmountCents,
      currency: order.currency,
      ticketsRefunded: args.ticketsRefunded,
      ticketsRemaining: args.ticketsRemaining,
      validTicketsRemaining: args.validTicketsRemaining,
      isFullRefund: args.isFullRefund,
      isOrderFullyRefunded: args.isOrderFullyRefunded,
      isFreeOrder: order.amountCents === 0,
      supportEmail: platformReplyToAddress(),
    }));
  } catch (error) {
    logger.error(
      'payments',
      'Refund confirmation rendering failed; refund state is unaffected and the dedup slot was not consumed',
      {
        orderId: order._id,
        refundDiscriminator: args.refundDiscriminator,
        error,
      },
    );
    return;
  }

  const rendered = {
    orderId: order._id,
    dedupKey,
    sourceId: `${order._id}:${args.refundDiscriminator}`,
    recipient,
    subject,
    html,
  };
  const {result, error} = await guardAndEnqueueRefundConfirmation(
    ctx,
    rendered,
  );
  if (result === 'failed') {
    // The helper already released the dedup key in this transaction; park
    // the rendered email so the retry cron sends it after the refund state
    // commits.
    await parkRefundConfirmationForRetry(
      ctx,
      rendered,
      error ?? 'unknown enqueue error',
    );
  }
}

export async function cancelOpenOrdersForEventHandler(
  ctx: MutationCtx,
  args: CancelOpenOrdersForEventArgs,
) {
  // Bounded to concurrent open holds for one event. Open orders have a
  // 30-minute TTL (ORDER_HOLD_EXPIRATION_MS) and each hold consumes
  // `event_inventory`, so the set is capped by event capacity. Silent
  // truncation here would leak inventory — we must release every hold.
  // eslint-disable-next-line @convex-dev/no-collect-in-query
  const openOrders = await ctx.db
    .query('ticket_orders')
    .withIndex('by_event_and_state', (q) =>
      q.eq('eventId', args.eventId).eq('state', 'open'),
    )
    .collect();

  for (const order of openOrders) {
    await releaseOrderState(ctx.db, {
      orderId: order._id,
      reason: 'cancelled',
    });
  }

  return openOrders.length;
}
