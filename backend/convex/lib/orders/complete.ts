import type {Doc, Id} from '../../_generated/dataModel';
import type {MutationCtx} from '../../_generated/server';
import {scheduleBroadcastCatchup} from '../../lib/broadcast_catchup';
import {isTestEnvironment, isUnitTestRuntime} from '../../lib/environment';
import {
  assertValidListingTransition,
  buildAcquirePatch,
  isListedResaleListingStatus,
  isPendingResaleListingStatus,
} from '../../lib/resale_listing_transitions';
import {enqueueTicketEmailDelivery} from '../../lib/email_delivery_wrapper';
import {buildTicketRosterProjection} from '../../lib/ticket_roster_projection';
import {finalizeResaleState} from '../resale/settlement';
import {assertEventStillFulfillable, throwOrderError} from './access';
import {appendFinancialEvent} from './financial_events';
import {
  assertInventoryCanCoverQuantity,
  withTicketTierCountDelta,
  requireEventWithInventory,
} from './inventory';
import {assertLateOrderTicketLimit} from './open';
import {patchOrderState} from './release';
import {findEventTicketTier} from '../events/ticket_tiers';

function extractOwnerFieldsFromOrder(
  order: Pick<Doc<'ticket_orders'>, 'userId' | 'guestSessionId'>,
): {userId?: Id<'users'>; guestSessionId?: Id<'guest_sessions'>} {
  return {
    userId: order.userId,
    guestSessionId: order.guestSessionId,
  };
}

async function enqueueTicketEmailForOrder(
  ctx: MutationCtx,
  order: Doc<'ticket_orders'>,
): Promise<void> {
  if (isTestEnvironment() || isUnitTestRuntime()) {
    return;
  }

  await enqueueTicketEmailDelivery(ctx, {orderId: order._id});
}

/**
 * Opt-in for completing a released (expired) order. Completion writes before
 * its last step that can throw, and the settlement path turns a failed
 * completion of a released order into a refund that still commits. Passing
 * this value asserts that a throw rolls back every write made here. The
 * one caller that does is the `internal.orders.core.completeReleasedOrder`
 * mutation, which the settlement path invokes with `ctx.runMutation` (a
 * sub-transaction). The type only makes the opt-in explicit; it cannot
 * check that the caller really rolls back.
 */
export type ReleasedOrderCompletion = 'caller-rolls-back-on-throw';

type CompleteOrderArgs = {
  orderId: Id<'ticket_orders'>;
  stripeCheckoutSessionId?: string;
  stripePaymentIntentId?: string;
  stripeChargeId?: string;
  stripeEventId?: string;
  now?: number;
  note?: string;
  /** Required to complete a released order. See ReleasedOrderCompletion. */
  releasedOrder?: ReleasedOrderCompletion;
};

function assertMatchingCheckoutSession(
  order: Pick<Doc<'ticket_orders'>, 'stripeCheckoutSessionId'>,
  stripeCheckoutSessionId: string | undefined,
): void {
  if (
    stripeCheckoutSessionId !== undefined &&
    order.stripeCheckoutSessionId !== undefined &&
    order.stripeCheckoutSessionId !== stripeCheckoutSessionId
  ) {
    throwOrderError(
      'INVALID_STATE',
      'Order is already bound to a different Checkout Session',
    );
  }
}

/**
 * Rejects a released order before any write unless the caller opted in.
 * Without the opt-in a caller that catches the error and commits cannot
 * leave a half-completed order behind, because nothing was written.
 */
function assertReleasedCompletionAllowed(
  order: Pick<Doc<'ticket_orders'>, 'state'>,
  releasedOrder: ReleasedOrderCompletion | undefined,
): void {
  if (
    order.state === 'released' &&
    releasedOrder !== 'caller-rolls-back-on-throw'
  ) {
    throwOrderError(
      'INVALID_STATE',
      'Released orders complete through internal.orders.core.completeReleasedOrder',
    );
  }
}

export async function completePrimaryOrderState(
  ctx: MutationCtx,
  args: CompleteOrderArgs,
): Promise<Doc<'ticket_orders'>> {
  const order = await ctx.db.get('ticket_orders', args.orderId);
  if (!order || order.kind !== 'primary') {
    throwOrderError('INVALID_STATE', 'Primary order not found');
  }

  const now = args.now ?? Date.now();
  assertMatchingCheckoutSession(order, args.stripeCheckoutSessionId);
  if (order.state === 'completed') {
    return order;
  }
  assertReleasedCompletionAllowed(order, args.releasedOrder);

  const {event, inventory} = await requireEventWithInventory(
    {db: ctx.db},
    order.eventId,
  );

  if (order.state === 'open') {
    assertEventStillFulfillable(event);
    await ctx.db.patch('event_inventory', inventory._id, {
      heldCount: Math.max(0, inventory.heldCount - order.quantity),
      soldCount: inventory.soldCount + order.quantity,
      tierCounts: withTicketTierCountDelta(inventory, order.tier, {
        held: -order.quantity,
        sold: order.quantity,
      }),
    });
  } else if (order.releaseReason === 'expired') {
    assertEventStillFulfillable(event);
    await assertLateOrderTicketLimit(ctx.db, order, event, now);
    // An expired hold no longer protects its tier from removal. If the
    // organizer removed it since, refund instead of issuing tickets for a
    // tier the event does not have.
    if (!findEventTicketTier(event, order.tier)) {
      throwOrderError(
        'INVALID_STATE',
        'This ticket tier is no longer sold for this event',
      );
    }
    assertInventoryCanCoverQuantity({
      event,
      inventory,
      quantity: order.quantity,
    });
    // A payment that lands after its hold expired is honored whenever the
    // event still has capacity. The tier's own limit and whether its sales
    // were stopped are not re-checked: going over a limit, or selling just
    // past a stop, beats refunding a buyer who already paid.
    await ctx.db.patch('event_inventory', inventory._id, {
      soldCount: inventory.soldCount + order.quantity,
      tierCounts: withTicketTierCountDelta(inventory, order.tier, {
        sold: order.quantity,
      }),
    });
  } else {
    throwOrderError('INVALID_STATE', 'Order can no longer be completed');
  }

  const resolvedSessionId =
    order.stripeCheckoutSessionId ?? args.stripeCheckoutSessionId;
  await patchOrderState(ctx.db, order, {
    state: 'completed',
    releaseReason: undefined,
    completedAt: now,
    releasedAt: undefined,
    stripeCheckoutSessionId: resolvedSessionId,
    stripeCheckoutSessionState:
      resolvedSessionId !== undefined ||
      order.stripeCheckoutSessionState !== undefined
        ? 'settled'
        : undefined,
    stripePaymentIntentId:
      args.stripePaymentIntentId ?? order.stripePaymentIntentId,
    stripeChargeId: args.stripeChargeId ?? order.stripeChargeId,
  });

  const [attendeeUser, guestSession] = await Promise.all([
    order.userId ? ctx.db.get('users', order.userId) : Promise.resolve(null),
    order.guestSessionId
      ? ctx.db.get('guest_sessions', order.guestSessionId)
      : Promise.resolve(null),
  ]);
  // Prefer the order's snapshot: the guest session may already be retired
  // (cleanup cron / re-entry hygiene) or deleted when a delayed payment
  // settles. The session read is the fallback for orders opened before the
  // snapshot existed.
  const guestEmail = order.guestEmailLower ?? guestSession?.email ?? null;
  // Two-write pattern: insert tickets to obtain ticketId, then patch
  // roster projection fields. buildTicketRosterProjection computes
  // `rosterSortKey` using the real ticketId (see
  // lib/ticket_roster_projection.ts), so the projection cannot be spread
  // into the insert.
  const ticketInserts = Array.from({length: order.quantity}, () =>
    ctx.db.insert('tickets', {
      ...extractOwnerFieldsFromOrder(order),
      // Anchor guest tickets to the buyer email so the per-email ticket cap
      // survives guest session deletion (see countActiveOwnedTicketsForEvent).
      ...(order.guestSessionId && guestEmail
        ? {guestEmailLower: guestEmail.toLowerCase()}
        : {}),
      eventId: order.eventId,
      orderId: order._id,
      status: 'valid',
      tier: order.tier,
    }),
  );
  const ticketIds = await Promise.all(ticketInserts);
  await Promise.all(
    ticketIds.map((ticketId) =>
      ctx.db.patch(
        'tickets',
        ticketId,
        buildTicketRosterProjection({
          ticketId,
          status: 'valid',
          attendeeName: attendeeUser?.name ?? guestEmail,
          email: attendeeUser?.email ?? guestEmail,
          checkedInByName: null,
        }),
      ),
    ),
  );

  await appendFinancialEvent(ctx.db, {
    orderId: order._id,
    eventId: order.eventId,
    kind: 'payment_captured',
    amountCents: order.amountCents,
    stripePaymentIntentId: args.stripePaymentIntentId,
    stripeChargeId: args.stripeChargeId,
    stripeEventId: args.stripeEventId,
    note: args.note,
    occurredAt: now,
  });

  // Catch the buyer up on broadcasts sent before they joined the audience.
  // The `state === 'completed'` early-return above prevents double-scheduling
  // on webhook retries.
  await scheduleBroadcastCatchup(ctx, {
    eventId: order.eventId,
    email: attendeeUser?.email ?? guestEmail ?? undefined,
    userId: order.userId,
  });

  const completedOrder = await ctx.db.get('ticket_orders', order._id);
  if (!completedOrder) {
    throwOrderError('INVALID_STATE', 'Completed order could not be loaded');
  }

  await enqueueTicketEmailForOrder(ctx, completedOrder);

  return completedOrder;
}

/**
 * Completes a paid resale order: re-acquires the listing for an expired
 * order, transfers the ticket, then marks the order completed.
 *
 * Writes start before the last step that can throw (the listing re-acquire,
 * then the ticket transfer inside finalizeResaleState). A released order is
 * rejected before any write unless `releasedOrder` is passed; see
 * ReleasedOrderCompletion.
 */
export async function completeResaleOrderState(
  ctx: MutationCtx,
  args: CompleteOrderArgs,
): Promise<Doc<'ticket_orders'>> {
  const order = await ctx.db.get('ticket_orders', args.orderId);
  if (!order || order.kind !== 'resale' || !order.resaleListingId) {
    throwOrderError('INVALID_STATE', 'Resale order not found');
  }

  const now = args.now ?? Date.now();
  assertMatchingCheckoutSession(order, args.stripeCheckoutSessionId);
  if (order.state === 'completed') {
    return order;
  }
  assertReleasedCompletionAllowed(order, args.releasedOrder);

  const {event} = await requireEventWithInventory({db: ctx.db}, order.eventId);
  // The sold-out gate runs only when the resale order opens
  // (openResaleOrderState). Do not re-run it here: once the buyer has paid,
  // primary inventory freeing up (an expired or cancelled primary hold) must
  // not block delivery of the resale ticket they already reserved.
  assertEventStillFulfillable(event);

  if (order.releaseReason === 'expired') {
    await assertLateOrderTicketLimit(ctx.db, order, event, now);
  }

  const listing = await ctx.db.get('resale_listings', order.resaleListingId);
  if (!listing) {
    throwOrderError('LISTING_UNAVAILABLE', 'Resale listing not found');
  }

  // Only open orders and orders released by checkout expiry can complete.
  // Any other released order (late_invalid, payment_failed, ...) has already
  // been refunded or abandoned, so redelivering its payment must not issue a
  // ticket. Mirrors the guard in completePrimaryOrderState.
  if (order.state === 'released' && order.releaseReason !== 'expired') {
    throwOrderError('INVALID_STATE', 'Order can no longer be completed');
  }

  if (order.state === 'released' && order.releaseReason === 'expired') {
    if (isListedResaleListingStatus(listing.status)) {
      if (!order.userId) {
        throwOrderError('INVALID_STATE', 'Resale order missing buyer userId');
      }
      assertValidListingTransition(listing.status, 'pending');
      await ctx.db.patch(
        'resale_listings',
        listing._id,
        buildAcquirePatch({
          buyerId: order.userId,
          pendingOrderId: order._id,
        }),
      );
    } else if (
      !isPendingResaleListingStatus(listing.status) ||
      listing.pendingOrderId !== order._id
    ) {
      throwOrderError(
        'LISTING_UNAVAILABLE',
        'Resale listing is no longer available',
      );
    }
  }

  await finalizeResaleState(ctx, {
    orderId: order._id,
    now,
  });

  const resolvedSessionId =
    order.stripeCheckoutSessionId ?? args.stripeCheckoutSessionId;
  await patchOrderState(ctx.db, order, {
    state: 'completed',
    releaseReason: undefined,
    completedAt: now,
    releasedAt: undefined,
    stripeCheckoutSessionId: resolvedSessionId,
    stripeCheckoutSessionState:
      resolvedSessionId !== undefined ||
      order.stripeCheckoutSessionState !== undefined
        ? 'settled'
        : undefined,
    stripePaymentIntentId:
      args.stripePaymentIntentId ?? order.stripePaymentIntentId,
    stripeChargeId: args.stripeChargeId ?? order.stripeChargeId,
  });

  await appendFinancialEvent(ctx.db, {
    orderId: order._id,
    eventId: order.eventId,
    kind: 'payment_captured',
    amountCents: order.amountCents,
    stripePaymentIntentId: args.stripePaymentIntentId,
    stripeChargeId: args.stripeChargeId,
    stripeEventId: args.stripeEventId,
    note: args.note,
    occurredAt: now,
  });

  const completedOrder = await ctx.db.get('ticket_orders', order._id);
  if (!completedOrder) {
    throwOrderError(
      'INVALID_STATE',
      'Completed resale order could not be loaded',
    );
  }

  return completedOrder;
}
