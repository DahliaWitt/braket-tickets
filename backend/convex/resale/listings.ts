import {v} from 'convex/values';
import type {DataModel} from '../_generated/dataModel';
import {
  internalAction,
  internalMutation,
  mutation,
  query,
} from '../_generated/server';
import {internal} from '../_generated/api';
import {getAuthUserId, requireUser} from '../lib/auth_identity';
import {isPlatformAdmin, loadEventOrThrow} from '../lib/access';
import {hasEventEnded} from '../lib/timezone';
import {
  MIN_STRIPE_CHARGE_CENTS,
  getTicketTierMaxCents,
} from '@shared/domain/ticket-tier';
import {rateLimiter} from '../lib/rate_limits';
import {findEventTicketTier} from '../lib/events/ticket_tiers';
import {isTierResalePayable} from '../lib/payments/pricing';
import {getGroupedResaleListingsByEvent} from '../lib/resale/read_models';
import {
  assertValidListingTransition,
  buildCancellationPatch,
  buildNewListingStatusFields,
} from '../lib/resale_listing_transitions';
import {isValidTicketStatus} from '../lib/validators/ticketing';
import {cancelQueuedListings} from '../lib/resale/queue';
import {cleanupStaleResaleListingsState} from '../lib/resale/cleanup';
import {
  notifySubscribersForListedTicketState,
  subscribeToResaleNotificationsState,
  unsubscribeFromResaleNotificationsState,
} from '../lib/resale/notifications';
import {
  handleSellerRefundCompletionState,
  processSellerRefundState,
  reconcileCompletedSellerRefundState,
  retryFailedSellerRefundState,
} from '../lib/resale/settlement';
import {
  resaleListingListValidator,
  resaleListingsByEventValidator,
} from '../lib/resale/validators';
import {stripePool} from '../lib/resilience';
import {
  throwConflict,
  throwForbidden,
  throwInvalidState,
  throwNotFound,
} from '../lib/errors';

export const continueQueueCancellation = internalMutation({
  args: {eventId: v.id('events')},
  returns: v.null(),
  handler: async (ctx, {eventId}) => {
    const event = await ctx.db.get('events', eventId);
    if (event) await cancelQueuedListings(ctx, event);
    return null;
  },
});

/**
 * List a ticket for resale.
 *
 * Creates a new resale listing in 'listed' status. The listing becomes
 * purchasable only when the event sells out and sales are active.
 *
 * Validates:
 * - User owns the ticket
 * - Ticket status is 'valid'
 * - Event has resale enabled
 * - No existing active listing for this ticket
 * - Ticket sales haven't ended
 * - Event date hasn't passed
 *
 * @param ticketId - The ticket to list for resale
 * @returns The ID of the created resale listing
 */
export const listTicketForResale = mutation({
  args: {ticketId: v.id('tickets'), confirmedFeePct: v.number()},
  returns: v.id('resale_listings'),
  handler: async (ctx, args) => {
    const {_id: userId} = await requireUser(ctx);

    await rateLimiter.limit(ctx, 'resaleListTicket', {
      key: userId,
      throws: true,
    });

    const ticket = await ctx.db.get('tickets', args.ticketId);
    if (!ticket) throwNotFound('Ticket');
    if (ticket.userId !== userId)
      throwForbidden('You can only list your own tickets');
    if (!isValidTicketStatus(ticket.status))
      throwInvalidState('Only valid tickets can be listed for resale');

    const event = await loadEventOrThrow(ctx, ticket.eventId);
    if (!event.resaleEnabled)
      throwInvalidState('Resale is not enabled for this event');

    if (args.confirmedFeePct !== (event.resaleFeePct ?? 0)) {
      throwConflict(
        'The resale fee changed. Review your refund and confirm again.',
      );
    }
    const salesStatus = event.ticketSalesStatus ?? 'active';
    if (salesStatus === 'ended') throwInvalidState('Ticket sales have ended');

    // Check the event hasn't ended (honors endDate for overnight events)
    if (hasEventEnded(event)) throwInvalidState('Event has already occurred');

    const tier = findEventTicketTier(event, ticket.tier);
    if (!tier) {
      throwInvalidState('This ticket tier is no longer available for resale');
    }
    if (!isTierResalePayable(tier)) {
      throwInvalidState(
        getTicketTierMaxCents(tier.pricing) === 0
          ? 'Free tickets cannot be listed for resale'
          : `Tickets below the $${(MIN_STRIPE_CHARGE_CENTS / 100).toFixed(2)} minimum cannot be listed for resale`,
      );
    }

    // Check for existing active listing (listed or pending) in O(1) via index.
    const [existingListed, existingPending] = await Promise.all([
      ctx.db
        .query('resale_listings')
        .withIndex('by_ticket_status', (q) =>
          q.eq('ticketId', args.ticketId).eq('status', 'listed'),
        )
        .first(),
      ctx.db
        .query('resale_listings')
        .withIndex('by_ticket_status', (q) =>
          q.eq('ticketId', args.ticketId).eq('status', 'pending'),
        )
        .first(),
    ]);
    if (existingListed || existingPending)
      throwConflict('This ticket is already listed for resale');

    const listingId = await ctx.db.insert('resale_listings', {
      ticketId: args.ticketId,
      eventId: ticket.eventId,
      sellerId: userId,
      tier: ticket.tier,
      ...buildNewListingStatusFields(),
    });

    await ctx.scheduler.runAfter(
      0,
      internal.resale.listings.notifySubscribersForListedTicket,
      {
        listingId,
        eventId: ticket.eventId,
        sellerId: userId,
      },
    );

    return listingId;
  },
});

/**
 * Cancel a resale listing.
 *
 * Sellers (and platform admins) can cancel a 'listed' resale listing. Listings
 * in 'pending', 'completed', or 'cancelled' status cannot be cancelled — the
 * FSM rejects non-listed transitions (pending protects buyers mid-checkout;
 * completed/cancelled are terminal).
 *
 * @param listingId - The listing to cancel
 */
export const cancelResaleListing = mutation({
  args: {listingId: v.id('resale_listings')},
  returns: v.null(),
  handler: async (ctx, args) => {
    const {_id: userId} = await requireUser(ctx);

    await rateLimiter.limit(ctx, 'resaleCancelListing', {
      key: userId,
      throws: true,
    });

    const listing = await ctx.db.get('resale_listings', args.listingId);
    if (!listing) throwNotFound('Listing');

    // Authorization: seller or root admin
    if (listing.sellerId !== userId) {
      if (!(await isPlatformAdmin(ctx, userId)))
        throwForbidden('You can only cancel your own listings');
    }

    assertValidListingTransition(listing.status, 'cancelled');
    await ctx.db.patch(
      'resale_listings',
      args.listingId,
      buildCancellationPatch({now: Date.now()}),
    );
    return null;
  },
});

/**
 * Get the current user's resale listings for an event.
 *
 * Returns all listings (any status) for the authenticated user and event,
 * ordered by creation time (newest first).
 *
 * @param eventId - The event to check
 * @returns Array of the user's resale listings
 */
export const getMyResaleListings = query({
  args: {eventId: v.id('events')},
  returns: resaleListingListValidator,
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];

    // Bounded to one user's resale listings on one event. A user can own at most
    // `event.maxTicketsPerUser` tickets (default 4, ≤ 10 in practice), and
    // each ticket yields at most one resale listing.
    // eslint-disable-next-line @convex-dev/no-collect-in-query
    return ctx.db
      .query('resale_listings')
      .withIndex('by_seller_event', (q) =>
        q.eq('sellerId', userId).eq('eventId', args.eventId),
      )
      .collect();
  },
});

/**
 * Get the current user's resale listings for multiple events.
 *
 * Returns listings grouped by event ID for the authenticated user.
 * This supports realtime tickets page subscriptions with a single query.
 */
export const getMyResaleListingsBatch = query({
  args: {eventIds: v.array(v.id('events'))},
  returns: resaleListingsByEventValidator,
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId || args.eventIds.length === 0) return {};

    return getGroupedResaleListingsByEvent(ctx.db, userId, args.eventIds);
  },
});

const sellerRefundResultValidator = v.object({
  stripeRefundId: v.string(),
  processorFeeCents: v.optional(v.number()),
  platformFeeCents: v.optional(v.number()),
  connectedAccountNetCents: v.optional(v.number()),
});

/**
 * Process a seller refund via Stripe.
 * Durable order/listing state changes happen in the workpool completion mutation.
 *
 * @internal
 */
export const processSellerRefund = internalAction({
  args: {
    sellerOrderId: v.id('ticket_orders'),
    sellerOrderStripePaymentIntentId: v.optional(v.string()),
    listingId: v.id('resale_listings'),
    eventId: v.id('events'),
    refundAmountCents: v.number(),
    lostProcessingFeeCents: v.number(),
    idempotencyKey: v.string(),
  },
  returns: sellerRefundResultValidator,
  handler: async (ctx, args) => await processSellerRefundState(ctx, args),
});

const sellerRefundWorkContextValidator = v.object({
  sellerOrderId: v.id('ticket_orders'),
  sellerOrderStripePaymentIntentId: v.optional(v.string()),
  listingId: v.id('resale_listings'),
  eventId: v.id('events'),
  refundAmountCents: v.number(),
  lostProcessingFeeCents: v.number(),
  idempotencyKey: v.string(),
  retryCount: v.number(),
});

/**
 * Durable completion handler for seller refund work items.
 *
 * Marks the seller order refunded only after processor confirmation and
 * re-enqueues failed work with backoff instead of silently stopping.
 *
 * @internal
 */
export const onSellerRefundComplete = stripePool.defineOnComplete<
  DataModel,
  typeof sellerRefundWorkContextValidator,
  typeof sellerRefundResultValidator
>({
  context: sellerRefundWorkContextValidator,
  returnValue: sellerRefundResultValidator,
  handler: async (ctx, args) => {
    await handleSellerRefundCompletionState(ctx, args);
  },
});

/**
 * Operator recovery mutation: re-enqueues a completed resale listing whose
 * seller refund moved to `failed` after retries were exhausted. Reuses the
 * original deterministic Stripe idempotency key so Stripe cannot double-refund.
 *
 * @internal - Run by operators after reconciling Stripe refund state
 */
export const retryFailedSellerRefund = internalMutation({
  args: {listingId: v.id('resale_listings')},
  returns: v.null(),
  handler: async (ctx, args) =>
    await retryFailedSellerRefundState(ctx, {listingId: args.listingId}),
});

/**
 * Operator reconciliation mutation: records an already-issued Stripe refund
 * against the seller's order ledger and marks a `failed` resale listing's
 * `sellerRefundState` as `completed` without calling Stripe.
 *
 * @internal - Run by operators when Stripe confirms the refund already settled
 */
export const reconcileCompletedSellerRefund = internalMutation({
  args: {
    listingId: v.id('resale_listings'),
    stripeRefundId: v.string(),
    processorFeeCents: v.optional(v.number()),
    platformFeeCents: v.optional(v.number()),
    connectedAccountNetCents: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) =>
    await reconcileCompletedSellerRefundState(ctx, args),
});

/**
 * Queue resale availability emails for subscribers when a ticket is listed.
 *
 * @internal
 */
export const notifySubscribersForListedTicket = internalMutation({
  args: {
    eventId: v.id('events'),
    sellerId: v.id('users'),
    // Jobs scheduled by an older deployment lack an exact listing to verify.
    listingId: v.optional(v.id('resale_listings')),
    cursor: v.optional(v.string()),
  },
  returns: v.number(),
  handler: async (ctx, args) =>
    await notifySubscribersForListedTicketState(ctx, args),
});

/**
 * Subscribe to resale notifications for an event.
 *
 * Creates a notification record so the user is alerted when resale tickets
 * become available for a sold-out event. Idempotent — returns existing
 * subscription if already subscribed.
 *
 * @param eventId - The event to subscribe to
 * @returns The notification subscription ID
 */
export const subscribeToResaleNotifications = mutation({
  args: {eventId: v.id('events')},
  returns: v.id('resale_notifications'),
  handler: async (ctx, args) => {
    const {_id: userId} = await requireUser(ctx);

    // Rate limit: 10 subscriptions per user per minute
    await rateLimiter.limit(ctx, 'subscribeResaleNotifications', {
      key: userId,
      throws: true,
    });

    return await subscribeToResaleNotificationsState(ctx, {
      eventId: args.eventId,
      userId,
    });
  },
});

/**
 * Unsubscribe from resale notifications for an event.
 *
 * Removes the notification subscription. No-op if not subscribed.
 *
 * @param eventId - The event to unsubscribe from
 */
export const unsubscribeFromResaleNotifications = mutation({
  args: {eventId: v.id('events')},
  returns: v.null(),
  handler: async (ctx, args) => {
    const {_id: userId} = await requireUser(ctx);

    await unsubscribeFromResaleNotificationsState(ctx.db, {
      eventId: args.eventId,
      userId,
    });
    return null;
  },
});

/**
 * Cleanup stale resale listings stuck in 'pending' status.
 *
 * Reverts listings whose linked order has expired
 * back to 'listed' so they re-enter the FIFO queue. This handles cases where
 * the buyer abandoned checkout or payment processing timed out.
 *
 * @internal - Called by the cleanup cron job
 */
export const cleanupStaleResaleListings = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => await cleanupStaleResaleListingsState(ctx),
});
