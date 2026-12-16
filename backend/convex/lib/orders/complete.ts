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
import {reopenResaleListing} from '../resale/helpers';
import {finalizeResaleState} from '../resale/settlement';
import {assertEventStillFulfillable, throwOrderError} from './access';
import {appendFinancialEvent} from './financial_events';
import {
  assertInventoryCanCoverQuantity,
  requireEventWithInventory,
} from './inventory';
import {patchOrderState} from './release';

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

export async function completePrimaryOrderState(
  ctx: MutationCtx,
  args: {
    orderId: Id<'ticket_orders'>;
    stripePaymentIntentId?: string;
    stripeChargeId?: string;
    stripeEventId?: string;
    now?: number;
    note?: string;
  },
): Promise<Doc<'ticket_orders'>> {
  const order = await ctx.db.get('ticket_orders', args.orderId);
  if (!order || order.kind !== 'primary') {
    throwOrderError('INVALID_STATE', 'Primary order not found');
  }

  const now = args.now ?? Date.now();
  if (order.state === 'completed') {
    return order;
  }

  const {event, inventory} = await requireEventWithInventory(
    {db: ctx.db},
    order.eventId,
  );

  if (order.state === 'open') {
    assertEventStillFulfillable(event);
    await ctx.db.patch('event_inventory', inventory._id, {
      heldCount: Math.max(0, inventory.heldCount - order.quantity),
      soldCount: inventory.soldCount + order.quantity,
    });
  } else if (order.releaseReason === 'expired') {
    assertEventStillFulfillable(event);
    assertInventoryCanCoverQuantity({
      event,
      inventory,
      quantity: order.quantity,
    });
    await ctx.db.patch('event_inventory', inventory._id, {
      soldCount: inventory.soldCount + order.quantity,
    });
  } else {
    throwOrderError('INVALID_STATE', 'Order can no longer be completed');
  }

  await patchOrderState(ctx.db, order, {
    state: 'completed',
    releaseReason: undefined,
    completedAt: now,
    releasedAt: undefined,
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
  // Two-write pattern: insert tickets to obtain ticketId, then patch
  // roster projection fields. buildTicketRosterProjection computes
  // `rosterSortKey` using the real ticketId (see
  // lib/ticket_roster_projection.ts), so the projection cannot be spread
  // into the insert.
  const ticketInserts = Array.from({length: order.quantity}, () =>
    ctx.db.insert('tickets', {
      ...extractOwnerFieldsFromOrder(order),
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
          attendeeName: attendeeUser?.name ?? guestSession?.email ?? null,
          email: attendeeUser?.email ?? guestSession?.email ?? null,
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
    email: attendeeUser?.email ?? guestSession?.email,
    userId: order.userId,
  });

  const completedOrder = await ctx.db.get('ticket_orders', order._id);
  if (!completedOrder) {
    throwOrderError('INVALID_STATE', 'Completed order could not be loaded');
  }

  await enqueueTicketEmailForOrder(ctx, completedOrder);

  return completedOrder;
}

export async function completeResaleOrderState(
  ctx: MutationCtx,
  args: {
    orderId: Id<'ticket_orders'>;
    stripePaymentIntentId?: string;
    stripeChargeId?: string;
    stripeEventId?: string;
    now?: number;
    note?: string;
  },
): Promise<Doc<'ticket_orders'>> {
  const order = await ctx.db.get('ticket_orders', args.orderId);
  if (!order || order.kind !== 'resale' || !order.resaleListingId) {
    throwOrderError('INVALID_STATE', 'Resale order not found');
  }

  const now = args.now ?? Date.now();
  if (order.state === 'completed') {
    return order;
  }

  const {event} = await requireEventWithInventory({db: ctx.db}, order.eventId);
  // The sold-out gate runs only when the resale order opens
  // (openResaleOrderState). Do not re-run it here: once the buyer has paid,
  // primary inventory freeing up (an expired or cancelled primary hold) must
  // not block delivery of the resale ticket they already reserved.
  assertEventStillFulfillable(event);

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

  let reacquiredListing = false;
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
      reacquiredListing = true;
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

  try {
    await finalizeResaleState(ctx, {
      orderId: order._id,
      now,
    });
  } catch (error: unknown) {
    // prepareStripeOrderSettlementHandler turns a failure on a released order
    // into a late-invalid refund and commits the transaction. Undo the
    // re-acquire above so the listing does not stay `pending` on a refunded
    // order until the stale-listing cron reopens it.
    if (reacquiredListing) {
      const current = await ctx.db.get('resale_listings', listing._id);
      if (
        current &&
        isPendingResaleListingStatus(current.status) &&
        current.pendingOrderId === order._id
      ) {
        await reopenResaleListing(ctx.db, listing._id);
      }
    }
    throw error;
  }

  await patchOrderState(ctx.db, order, {
    state: 'completed',
    releaseReason: undefined,
    completedAt: now,
    releasedAt: undefined,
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
