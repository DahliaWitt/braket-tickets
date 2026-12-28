import type {Doc, Id} from '../../_generated/dataModel';
import type {MutationCtx} from '../../_generated/server';
import {internal} from '../../_generated/api';
import {
  ErrorMessages,
  throwConflict,
  throwInvalidState,
  throwNotFound,
} from '../../lib/errors';
import {logger} from '../../lib/logger';
import {
  appendFinancialEvent,
  findExistingRefundFinancialEvent,
} from '../../lib/orders/financial_events';
import {
  loadOrderFinancial,
  sumPaidRefundCents,
} from '../../lib/orders/financial_reporting';
import {
  markLateInvalidRefundedState,
  settleCheckoutSessionState,
} from '../../lib/orders/late_invalid';
import {
  getOrderTickets,
  getTicketRefundBlocker,
  hasPendingResaleListing,
} from '../../lib/payments/refund_queries';
import type {
  AdminRefundScope,
  RefundRequestStatus,
  StripeRefundSnapshot,
} from '../../lib/payments/refund_request_validators';
import {
  insertRefundRequest,
  isOpenRefundRequest,
  listOrderRefundRequests,
  replaceFailedRefundRequest,
  sumOpenRefundCents,
} from '../../lib/payments/refund_requests';
import {
  calculateLostProcessingFeeCents,
  calculateTicketShareCents,
  getProcessorFeeCents,
} from '../../lib/payments/refunds';
import {
  assertValidListingTransition,
  buildCancellationPatch,
  buildSellerRefundPendingPatch,
  buildSellerRefundResolvedPatch,
} from '../../lib/resale_listing_transitions';
import {enqueueRefundSubmission} from '../../lib/resale/settlement';
import {stripePool} from '../../lib/resilience';
import {
  isRefundedTicketStatus,
  isValidTicketStatus,
} from '../../lib/validators/ticketing';
import {applyExternalRefundHandler} from './core_handlers';

type RefundRequest = Doc<'refund_requests'>;

/** A queued refund this old has lost its submitter, so the sweep resubmits. */
const QUEUED_RETRY_AGE_MS = 5 * 60_000;
/** Backstop for a missed webhook. Stripe normally reports the result itself. */
const PENDING_RECHECK_AGE_MS = 60 * 60_000;
const SWEEP_BATCH_SIZE = 50;
const SWEEP_SCAN_SIZE = 500;

async function setStatus(
  ctx: MutationCtx,
  request: RefundRequest,
  status: RefundRequestStatus,
  fields: Partial<
    Pick<RefundRequest, 'stripeRefundId' | 'failureReason' | 'ticketIds'>
  > = {},
): Promise<void> {
  await ctx.db.patch('refund_requests', request._id, {
    ...fields,
    status,
    statusChangedAt: Date.now(),
  });
}

async function markSellerUnpaid(
  ctx: MutationCtx,
  request: RefundRequest,
  reason: string,
): Promise<void> {
  if (request.kind !== 'resale_seller' || !request.listingId) return;
  await ctx.db.patch('resale_listings', request.listingId, {
    sellerRefundState: 'failed',
    sellerRefundFailedAt: Date.now(),
    sellerRefundNextRetryAt: null,
    sellerRefundLastError: reason,
  });
}

/**
 * Records a buyer refund an admin asked for and claims its tickets and money,
 * so a second click or a second admin can't refund them again.
 */
export async function openAdminRefundHandler(
  ctx: MutationCtx,
  args: {
    orderId: Id<'ticket_orders'>;
    scope: AdminRefundScope;
    requestedBy: Id<'users'>;
  },
): Promise<{
  requestId: Id<'refund_requests'> | null;
  amountCents: number;
  ticketCount: number;
  lostProcessingFeeCents: number;
}> {
  const {scope} = args;
  const order = await ctx.db.get('ticket_orders', args.orderId);
  if (!order) throwNotFound('Order');
  const financial = await loadOrderFinancial(ctx.db, order._id);
  if (
    order.state !== 'completed' ||
    order.quantity <= 0 ||
    (order.amountCents > 0 && !financial)
  ) {
    throwInvalidState(ErrorMessages.INVALID_STATE('order cannot be refunded'));
  }

  const tickets = await getOrderTickets(ctx, order._id);
  const openRequests = (
    await listOrderRefundRequests(ctx.db, order._id)
  ).filter(isOpenRefundRequest);
  const failed = openRequests.filter(
    (r) => r.kind === 'admin' && r.status === 'failed',
  );
  const inFlight = openRequests.filter(
    (r) => r.kind === 'admin' && r.status !== 'failed',
  );
  const inFlightTicketIds = new Set(inFlight.flatMap((r) => r.ticketIds));

  let selected: Doc<'tickets'>[];
  if (scope.kind === 'ticket') {
    if (inFlightTicketIds.has(scope.ticketId)) {
      throwConflict('A refund for this ticket is already in progress');
    }
    const blocker = await getTicketRefundBlocker(ctx, scope.ticketId);
    if (blocker) throwInvalidState(ErrorMessages.INVALID_STATE(blocker));
    selected = tickets.filter((ticket) => ticket._id === scope.ticketId);
  } else if (scope.kind === 'unused') {
    selected = tickets.filter(
      (ticket) =>
        isValidTicketStatus(ticket.status) &&
        !inFlightTicketIds.has(ticket._id),
    );
    if (selected.length === 0 && inFlight.length > 0) {
      throwConflict('A refund for this order is already in progress');
    }
  } else {
    if (inFlight.length > 0) {
      throwConflict('A refund for this order is already in progress');
    }
    selected = tickets.filter(
      (ticket) => !isRefundedTicketStatus(ticket.status),
    );
  }

  // A failed refund is made good as a whole, so its money can't be split
  // between a new refund and a debt that is still open.
  const selectedIds = new Set<string>(selected.map((ticket) => ticket._id));
  const selectedShareCents = tickets.reduce(
    (sum, ticket, index) =>
      selectedIds.has(ticket._id)
        ? sum + calculateTicketShareCents(order, index)
        : sum,
    0,
  );
  const replaced =
    scope.kind === 'all'
      ? failed
      : failed.filter(
          (r) =>
            r.ticketIds.length > 0 &&
            // Money beyond these tickets is owed for something else.
            r.amountCents <= selectedShareCents &&
            r.ticketIds.every((id) => selectedIds.has(id)),
        );
  const splitsFailedRefund = failed.some(
    (r) =>
      !replaced.includes(r) && r.ticketIds.some((id) => selectedIds.has(id)),
  );
  if (splitsFailedRefund) {
    throwInvalidState(
      'An earlier refund covering this ticket failed. Refund the whole order to try again.',
    );
  }

  for (const ticket of selected) {
    if (await hasPendingResaleListing(ctx, ticket._id)) {
      throwInvalidState(
        'Cannot refund while a ticket in this order has a resale checkout in progress',
      );
    }
  }

  const paidBackCents = financial?.refundedAmountCents ?? 0;
  const remainingCents = Math.max(
    0,
    order.amountCents -
      paidBackCents -
      sumOpenRefundCents(openRequests.filter((r) => !replaced.includes(r))),
  );
  const amountCents =
    scope.kind === 'all'
      ? remainingCents
      : Math.min(selectedShareCents, remainingCents);

  if (scope.kind === 'all' && amountCents === 0 && selected.length === 0) {
    throwInvalidState(
      ErrorMessages.INVALID_STATE('order has no remaining refundable balance'),
    );
  }
  if (
    scope.kind === 'unused' &&
    (selected.length === 0 || (amountCents === 0 && order.amountCents > 0))
  ) {
    throwInvalidState(
      ErrorMessages.INVALID_STATE('no unused tickets available for refund'),
    );
  }
  if (amountCents > 0 && !order.stripePaymentIntentId) {
    throwInvalidState(ErrorMessages.INVALID_STATE('order cannot be refunded'));
  }
  // Another unpaid refund has claimed money that these tickets need. If it
  // failed, they would have been cancelled without being paid for. A resale
  // seller's money was never meant for them.
  const sellerCents = sumOpenRefundCents(
    openRequests.filter((r) => r.kind === 'resale_seller'),
  );
  if (
    amountCents <
    Math.min(
      selectedShareCents,
      order.amountCents - paidBackCents - sellerCents,
    )
  ) {
    throwConflict('Another refund on this order has not been paid yet');
  }

  // Take the tickets off resale now, so nobody can buy one while Stripe works.
  const now = Date.now();
  for (const ticket of selected) {
    for await (const listing of ctx.db
      .query('resale_listings')
      .withIndex('by_ticket_status', (q) =>
        q.eq('ticketId', ticket._id).eq('status', 'listed'),
      )) {
      assertValidListingTransition(listing.status, 'cancelled');
      await ctx.db.patch(
        'resale_listings',
        listing._id,
        buildCancellationPatch({now}),
      );
    }
  }

  const processorFee = {
    totalAmount: order.amountCents,
    storedProcessorFeeCents: financial?.originalProcessorFeeCents,
  };
  const result = {
    amountCents,
    ticketCount: selected.length,
    lostProcessingFeeCents:
      scope.kind === 'all'
        ? getProcessorFeeCents({
            amount: order.amountCents,
            storedProcessorFeeCents: financial?.originalProcessorFeeCents,
          })
        : calculateLostProcessingFeeCents({
            ...processorFee,
            refundedAmount: amountCents,
          }),
  };
  const audit = {
    ticket: {
      auditAction: 'ticket.refund',
      auditSource: 'Refunded a ticket',
    },
    unused: {
      auditAction: 'payment.refund',
      auditSource: `Refunded ${selected.length} ticket(s)`,
    },
    all: {
      auditAction: 'payment.force-refund-all',
      auditSource: `Force refunded ${selected.length} ticket(s)`,
    },
  } as const;
  const ticketIds = [
    ...new Set([
      ...selected.map((ticket) => ticket._id),
      ...replaced.flatMap((r) => r.ticketIds),
    ]),
  ];

  for (const request of replaced) await setStatus(ctx, request, 'closed');
  if (amountCents === 0) {
    await applyExternalRefundHandler(ctx, {
      orderId: order._id,
      refundedAmountCents: paidBackCents,
      ticketIdsToRefund: ticketIds,
      refundedBy: args.requestedBy,
      ...audit[scope.kind],
    });
    return {requestId: null, ...result};
  }

  const requestId = await insertRefundRequest(ctx.db, order, {
    kind: 'admin',
    amountCents,
    ticketIds,
    replacesRequestIds: replaced.map((request) => request._id),
    requestedBy: args.requestedBy,
    ...audit[scope.kind],
  });
  return {requestId, ...result};
}

async function loadPaidBackCents(
  ctx: MutationCtx,
  orderId: Id<'ticket_orders'>,
): Promise<number> {
  // eslint-disable-next-line @convex-dev/no-collect-in-query -- one order's ledger
  const ledger = await ctx.db
    .query('order_financial_events')
    .withIndex('by_order', (q) => q.eq('orderId', orderId))
    .collect();
  return sumPaidRefundCents(ledger);
}

/**
 * Last check before asking Stripe to pay, in case money left the payment some
 * other way since, such as a refund in Stripe's dashboard. Returns the amount
 * to send, or null to send nothing.
 */
export async function beginRefundSubmissionHandler(
  ctx: MutationCtx,
  args: {requestId: Id<'refund_requests'>},
): Promise<number | null> {
  const request = await ctx.db.get('refund_requests', args.requestId);
  if (request?.status !== 'queued') return null;
  const order = await ctx.db.get('ticket_orders', request.orderId);
  if (!order) return null;

  const otherOpen = (await listOrderRefundRequests(ctx.db, order._id)).filter(
    (r) => r._id !== request._id,
  );
  const remainingCents =
    order.amountCents -
    (await loadPaidBackCents(ctx, order._id)) -
    sumOpenRefundCents(otherOpen);

  let {amountCents} = request;
  if (amountCents > remainingCents) {
    // The amount can only change before Stripe has seen this request's key.
    const isLatePayment = request.kind === 'late_payment';
    if (isLatePayment && remainingCents <= 0) {
      await setStatus(ctx, request, 'closed', {
        failureReason: 'The money was already refunded in Stripe',
      });
      await settleCheckoutSessionState(ctx, order);
      return null;
    }
    if (!isLatePayment || request.submittedAt !== undefined) {
      await recordRefundRejectedHandler(ctx, {
        requestId: request._id,
        reason: 'Less money is left on the payment than this refund needs',
      });
      return null;
    }
    amountCents = remainingCents;
  }

  await ctx.db.patch('refund_requests', request._id, {
    amountCents,
    submittedAt: request.submittedAt ?? Date.now(),
  });
  return amountCents;
}

/** Stripe refused the refund outright, so it never existed there. */
export async function recordRefundRejectedHandler(
  ctx: MutationCtx,
  args: {requestId: Id<'refund_requests'>; reason: string},
): Promise<null> {
  const request = await ctx.db.get('refund_requests', args.requestId);
  if (request?.status !== 'queued') return null;
  logger.error('payments', 'Stripe refused a refund', {
    requestId: request._id,
    orderId: request.orderId,
    kind: request.kind,
    reason: args.reason,
  });
  // Stripe often refuses to refund a card again after one refund to it failed.
  // The money those refunds were for is still owed.
  const replaced = await Promise.all(
    (request.replacesRequestIds ?? []).map((id) =>
      ctx.db.get('refund_requests', id),
    ),
  );
  for (const failed of replaced) {
    if (failed) await setStatus(ctx, failed, 'failed');
  }
  const isAdmin = request.kind === 'admin';
  const isReplacement = replaced.length > 0;
  await setStatus(
    ctx,
    request,
    isAdmin || isReplacement ? 'closed' : 'failed',
    {
      failureReason: args.reason,
    },
  );
  await markSellerUnpaid(ctx, request, args.reason);
  if (!isAdmin) return null;

  // Its tickets are free again. Money sent another way meanwhile, such as in
  // Stripe's dashboard, may already have paid for them.
  const financial = await loadOrderFinancial(ctx.db, request.orderId);
  await applyExternalRefundHandler(ctx, {
    orderId: request.orderId,
    refundedAmountCents: financial?.refundedAmountCents ?? 0,
  });

  // The admin who asked sees a refusal that comes at once, and the ticket stays
  // usable. They were told a later one is pending, so it stays owed until
  // someone deals with it.
  const isAdminWatching =
    Date.now() - request.statusChangedAt < QUEUED_RETRY_AGE_MS;
  if (isReplacement || isAdminWatching) return null;
  const tickets = await getOrderTickets(ctx, request.orderId);
  const isPaidAnotherWay =
    request.ticketIds.length > 0 &&
    tickets.every(
      (ticket) =>
        !request.ticketIds.includes(ticket._id) ||
        isRefundedTicketStatus(ticket.status),
    );
  if (!isPaidAnotherWay)
    await setStatus(ctx, request, 'failed', {failureReason: args.reason});
  return null;
}

function balanceFields(refund: StripeRefundSnapshot) {
  return {
    processorFeeCents: refund.processorFeeCents,
    platformFeeCents: refund.platformFeeCents,
    connectedAccountNetCents: refund.connectedAccountNetCents,
  };
}

async function applyPaidRequest(
  ctx: MutationCtx,
  order: Doc<'ticket_orders'>,
  request: RefundRequest,
  refund: StripeRefundSnapshot,
): Promise<void> {
  const balance = balanceFields(refund);
  // A released order has no tickets to cancel, only money to count.
  switch (order.state === 'completed' ? request.kind : 'late_payment') {
    case 'admin': {
      const financial = await loadOrderFinancial(ctx.db, order._id);
      await applyExternalRefundHandler(ctx, {
        orderId: order._id,
        refundedAmountCents:
          (financial?.refundedAmountCents ?? 0) + request.amountCents,
        stripeRefundId: refund.stripeRefundId,
        ledgerRefundAmountCents: request.amountCents,
        // Nobody chose tickets for a refund made in Stripe's dashboard, so
        // cancel as many as the money covers.
        ticketIdsToRefund:
          request.ticketIds.length > 0 ? request.ticketIds : undefined,
        refundedBy: request.requestedBy,
        auditAction: request.auditAction,
        auditSource: request.auditSource,
        ...balance,
      });
      return;
    }
    case 'late_payment':
      await markLateInvalidRefundedState(ctx, {
        orderId: order._id,
        stripeRefundId: refund.stripeRefundId,
        refundedAmountCents: request.amountCents,
        ...balance,
      });
      return;
    case 'resale_seller':
      await appendFinancialEvent(ctx.db, {
        orderId: order._id,
        eventId: order.eventId,
        kind: 'payment_refunded',
        amountCents: request.amountCents,
        stripePaymentIntentId: order.stripePaymentIntentId,
        stripeChargeId: order.stripeChargeId,
        stripeRefundId: refund.stripeRefundId,
        connectedAccountId: order.connectedAccountId,
        ticketIds: request.ticketIds,
        note: `resale_seller_refund_lost_fee:${request.lostProcessingFeeCents ?? 0}`,
        ...balance,
      });
      if (request.listingId) {
        await ctx.db.patch(
          'resale_listings',
          request.listingId,
          buildSellerRefundResolvedPatch({now: Date.now()}),
        );
      }
  }
}

/** Cancels out a refund the ledger counted as paid. False if it never was. */
async function returnRecordedRefund(
  ctx: MutationCtx,
  order: Doc<'ticket_orders'>,
  refund: StripeRefundSnapshot,
): Promise<Doc<'order_financial_events'> | null> {
  const paid = await findExistingRefundFinancialEvent(ctx.db, {
    orderId: order._id,
    kind: 'payment_refunded',
    stripeRefundId: refund.stripeRefundId,
  });
  if (!paid) return null;
  await appendFinancialEvent(ctx.db, {
    orderId: order._id,
    eventId: order.eventId,
    kind: 'payment_refund_failed',
    amountCents: paid.amountCents,
    stripePaymentIntentId: order.stripePaymentIntentId,
    stripeChargeId: order.stripeChargeId,
    stripeRefundId: refund.stripeRefundId,
    connectedAccountId: paid.connectedAccountId,
    connectedAccountNetCents: refund.returnedNetCents,
    note: refund.failureReason,
  });
  if (
    refund.returnedNetCents !== undefined &&
    paid.connectedAccountNetCents !== undefined &&
    refund.returnedNetCents !== -paid.connectedAccountNetCents
  ) {
    logger.warn('payments', 'Failed refund returned a different amount', {
      orderId: order._id,
      stripeRefundId: refund.stripeRefundId,
      takenNetCents: paid.connectedAccountNetCents,
      returnedNetCents: refund.returnedNetCents,
    });
  }
  return paid;
}

/**
 * Moves one recorded refund forward to what Stripe says now. Reports can arrive
 * late, twice or out of order, so a request never moves backwards.
 */
async function settleRequest(
  ctx: MutationCtx,
  order: Doc<'ticket_orders'>,
  request: RefundRequest,
  refund: StripeRefundSnapshot,
): Promise<void> {
  const {stripeRefundId} = refund;
  // A failed request can be made good by a different refund, never by its own.
  const isUnpaid =
    request.status === 'queued' ||
    request.status === 'pending' ||
    ((request.status === 'failed' || request.status === 'closed') &&
      request.stripeRefundId !== stripeRefundId);

  if (refund.status === 'pending') {
    if (!isUnpaid || request.status === 'pending') return;
    await setStatus(ctx, request, 'pending', {stripeRefundId});
    if (request.kind === 'late_payment')
      await settleCheckoutSessionState(ctx, order);
    return;
  }

  if (refund.status === 'succeeded') {
    if (isUnpaid) {
      await setStatus(ctx, request, 'succeeded', {stripeRefundId});
      await applyPaidRequest(ctx, order, request, refund);
    } else if (request.status === 'succeeded') {
      // A repeat can still bring fee details that were missing the first time.
      await appendFinancialEvent(ctx.db, {
        orderId: order._id,
        eventId: order.eventId,
        kind: 'payment_refunded',
        stripeRefundId,
        ...balanceFields(refund),
      });
    }
    return;
  }

  if (!isUnpaid && request.status !== 'succeeded') return;
  const paid = await returnRecordedRefund(ctx, order, refund);
  const reason = refund.failureReason ?? 'unknown';
  await setStatus(ctx, request, 'failed', {
    stripeRefundId,
    failureReason: reason,
    // A dashboard refund only gets its tickets once it is paid.
    ticketIds: paid?.ticketIds ?? request.ticketIds,
  });
  await markSellerUnpaid(ctx, request, `Stripe refund failed: ${reason}`);
  logger.error('payments', 'A refund failed and the money is still owed', {
    requestId: request._id,
    orderId: order._id,
    kind: request.kind,
    stripeRefundId,
    reason,
  });
}

async function findRequestForRefund(
  ctx: MutationCtx,
  requests: readonly RefundRequest[],
  refund: StripeRefundSnapshot,
  recorded: Doc<'order_financial_events'> | null,
): Promise<RefundRequest | undefined> {
  const linked = requests.find(
    (r) => r.stripeRefundId === refund.stripeRefundId,
  );
  if (linked) return linked;
  const sameAmount = requests.filter(
    (r) => r.amountCents === refund.amountCents,
  );
  // Stripe can still pay a request Braket had given up on.
  const named = sameAmount.find(
    (r) =>
      r._id === refund.requestId &&
      !r.stripeRefundId &&
      (r.status !== 'closed' || refund.status !== 'failed'),
  );
  if (named) return named;
  if (refund.requestId || refund.status === 'failed') return undefined;
  // No label: made in Stripe's dashboard, or by Braket before requests existed.
  // It pays the same card on the same order, so an equal amount can settle a
  // debt.
  const listings = await Promise.all(
    sameAmount.map((r) =>
      r.listingId ? ctx.db.get('resale_listings', r.listingId) : null,
    ),
  );
  return sameAmount.find((r, index) => {
    const isUnlinkedDebt = isOpenRefundRequest(r) && !r.stripeRefundId;
    const soldAt = listings[index]?.completedAt ?? 0;
    // Money sent before this ticket was resold was for something else.
    if (refund.createdAtSeconds < Math.floor(soldAt / 1000)) return false;
    if (recorded) {
      // Already counted. Only a seller the previous release paid, whose request
      // did not exist yet, still has to be linked to it.
      return (
        r.kind === 'resale_seller' &&
        isUnlinkedDebt &&
        !recorded.ticketIds?.length &&
        recorded.occurredAt >= soldAt
      );
    }
    if (r.status === 'failed') return true;
    // An admin's own refund is still on its way, unless it replaces a failed one.
    return r.kind === 'admin'
      ? r.status === 'queued' && !!r.replacesRequestIds?.length
      : isUnlinkedDebt;
  });
}

/**
 * Brings an order in line with every refund Stripe has for its payment, given
 * oldest first. Refunds Braket did not ask for are recorded as external.
 */
export async function syncStripeRefundsHandler(
  ctx: MutationCtx,
  args: {orderId: Id<'ticket_orders'>; refunds: StripeRefundSnapshot[]},
): Promise<null> {
  const order = await ctx.db.get('ticket_orders', args.orderId);
  if (!order) return null;

  const external: {refund: StripeRefundSnapshot; isNew: boolean}[] = [];
  for (const refund of args.refunds) {
    const requests = await listOrderRefundRequests(ctx.db, order._id);
    const recorded = await findExistingRefundFinancialEvent(ctx.db, {
      orderId: order._id,
      kind: 'payment_refunded',
      stripeRefundId: refund.stripeRefundId,
    });
    const request = await findRequestForRefund(ctx, requests, refund, recorded);
    if (request) {
      await settleRequest(ctx, order, request, refund);
    } else if (refund.status === 'succeeded') {
      external.push({refund, isNew: !recorded});
    } else if (refund.status === 'pending') {
      if (!recorded) await trackPendingExternalRefund(ctx, order, refund);
    } else {
      await recordFailedExternalRefund(ctx, order, refund);
    }
  }

  if (order.state !== 'completed') {
    // No tickets to cancel, but a late payment refunded in the dashboard must
    // count, or Braket would try to pay it again.
    for (const {refund} of external) {
      if (order.releaseReason !== 'late_invalid') break;
      await markLateInvalidRefundedState(ctx, {
        orderId: order._id,
        stripeRefundId: refund.stripeRefundId,
        refundedAmountCents: refund.amountCents,
        ...balanceFields(refund),
      });
    }
    return null;
  }
  for (const {refund, isNew} of external) {
    const financial = await loadOrderFinancial(ctx.db, order._id);
    await applyExternalRefundHandler(ctx, {
      orderId: order._id,
      refundedAmountCents:
        (financial?.refundedAmountCents ?? 0) +
        (isNew ? refund.amountCents : 0),
      stripeRefundId: refund.stripeRefundId,
      ledgerRefundAmountCents: refund.amountCents,
      ...balanceFields(refund),
    });
  }
  return null;
}

/**
 * A refund Braket has no request for is waiting at Stripe. Track it, so its
 * money can't be refunded a second time meanwhile. Its tickets are chosen by
 * amount once Stripe pays.
 */
async function trackPendingExternalRefund(
  ctx: MutationCtx,
  order: Doc<'ticket_orders'>,
  refund: StripeRefundSnapshot,
): Promise<void> {
  if (!order.stripePaymentIntentId) return;
  await insertRefundRequest(ctx.db, order, {
    kind: 'admin',
    amountCents: refund.amountCents,
    ticketIds: [],
    stripeRefundId: refund.stripeRefundId,
    status: 'pending',
  });
}

/**
 * A refund made outside Braket was recorded as paid and then failed. Nothing
 * tracks that debt yet, so open one for an admin to make good.
 */
async function recordFailedExternalRefund(
  ctx: MutationCtx,
  order: Doc<'ticket_orders'>,
  refund: StripeRefundSnapshot,
): Promise<void> {
  // Already handled, and possibly made good by another refund since.
  const alreadyReturned = await findExistingRefundFinancialEvent(ctx.db, {
    orderId: order._id,
    kind: 'payment_refund_failed',
    stripeRefundId: refund.stripeRefundId,
  });
  if (alreadyReturned) return;
  const paid = await returnRecordedRefund(ctx, order, refund);
  if (!paid?.amountCents || !order.stripePaymentIntentId) return;
  const requestId = await insertRefundRequest(ctx.db, order, {
    kind: 'admin',
    amountCents: paid.amountCents,
    ticketIds: paid.ticketIds ?? [],
    stripeRefundId: refund.stripeRefundId,
    status: 'failed',
    failureReason: refund.failureReason,
  });
  logger.error('payments', 'A refund failed and the money is still owed', {
    requestId,
    orderId: order._id,
    kind: 'external',
    stripeRefundId: refund.stripeRefundId,
  });
}

/** Operator tool: pays a failed refund again. */
export async function retryFailedRefundHandler(
  ctx: MutationCtx,
  args: {requestId: Id<'refund_requests'>},
): Promise<Id<'refund_requests'>> {
  const request = await ctx.db.get('refund_requests', args.requestId);
  if (!request) throwNotFound('Refund request');
  if (request.status !== 'failed') {
    throwInvalidState('Only a failed refund can be retried');
  }
  const requestId = await replaceFailedRefundRequest(ctx.db, request);
  if (request.listingId) {
    await ctx.db.patch(
      'resale_listings',
      request.listingId,
      buildSellerRefundPendingPatch(),
    );
  }
  await enqueueRefundSubmission(ctx, requestId);
  return requestId;
}

/**
 * Operator tool: the person was paid outside Stripe. The money counts as paid
 * back, or the next refund on the order would send it again.
 */
export async function closeFailedRefundHandler(
  ctx: MutationCtx,
  args: {requestId: Id<'refund_requests'>; note: string},
): Promise<null> {
  const request = await ctx.db.get('refund_requests', args.requestId);
  if (!request) throwNotFound('Refund request');
  if (request.status !== 'failed') {
    throwInvalidState('Only a failed refund can be closed by hand');
  }
  const order = await ctx.db.get('ticket_orders', request.orderId);
  if (!order) throwNotFound('Order');
  await setStatus(ctx, request, 'closed', {failureReason: args.note});
  // Stripe may have paid some or all of it back since.
  const unpaidCents = Math.min(
    request.amountCents,
    order.amountCents - (await loadPaidBackCents(ctx, order._id)),
  );
  if (unpaidCents > 0) {
    await appendFinancialEvent(ctx.db, {
      orderId: order._id,
      eventId: order.eventId,
      kind: 'payment_refunded',
      amountCents: unpaidCents,
      ticketIds: request.ticketIds,
      note: args.note,
    });
  }
  if (request.kind === 'admin') {
    // The money is recorded above, so this only cancels tickets: the ones the
    // refund was for, or as many as the money covers if nobody chose any.
    const financial = await loadOrderFinancial(ctx.db, order._id);
    await applyExternalRefundHandler(ctx, {
      orderId: order._id,
      refundedAmountCents: financial?.refundedAmountCents ?? 0,
      ticketIdsToRefund:
        request.ticketIds.length > 0 ? request.ticketIds : undefined,
    });
  }
  if (request.listingId) {
    await ctx.db.patch(
      'resale_listings',
      request.listingId,
      buildSellerRefundResolvedPatch({now: Date.now()}),
    );
  }
  return null;
}

/** Resubmits refunds with no confirmed answer and rechecks slow ones. */
export async function sweepRefundRequestsHandler(
  ctx: MutationCtx,
): Promise<null> {
  const now = Date.now();
  const olderThan = async (status: 'queued' | 'pending', ageMs: number) => {
    const waiting = await ctx.db
      .query('refund_requests')
      .withIndex('by_status_and_statusChangedAt', (q) =>
        q.eq('status', status).lt('statusChangedAt', now - ageMs),
      )
      .take(SWEEP_SCAN_SIZE);
    // Start anywhere, so refunds that wait for weeks can't hold back the rest.
    const start = Math.floor(Math.random() * waiting.length);
    return [...waiting.slice(start), ...waiting.slice(0, start)].slice(
      0,
      SWEEP_BATCH_SIZE,
    );
  };
  const [queued, pending] = await Promise.all([
    olderThan('queued', QUEUED_RETRY_AGE_MS),
    olderThan('pending', PENDING_RECHECK_AGE_MS),
  ]);
  if (queued.length > 0) {
    await stripePool.enqueueActionBatch(
      ctx,
      internal.stripe.actions.submitRefundRequest,
      queued.map((request) => ({requestId: request._id})),
      {retry: false},
    );
  }
  const pendingOrderIds = [...new Set(pending.map((r) => r.orderId))];
  if (pendingOrderIds.length > 0) {
    await stripePool.enqueueActionBatch(
      ctx,
      internal.stripe.actions.reconcileOrderRefunds,
      pendingOrderIds.map((orderId) => ({orderId})),
      {retry: false},
    );
  }
  return null;
}
