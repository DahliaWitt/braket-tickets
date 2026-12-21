import {internal} from '../../_generated/api';
import {listOwnUnexpiredOpenOrders} from '../orders/release';
import {findEventTicketTier} from '../events/ticket_tiers';
import {countUserTicketsForEvent} from '../orders/inventory';
import {isTierResalePayable} from '../payments/pricing';
import {isOrganizerChargeReady} from '../stripe_connect_state';
import {acceptsResalePurchases} from './queue';
import {sellableListingTicket} from './helpers';
import type {Id} from '../../_generated/dataModel';
import type {MutationCtx} from '../../_generated/server';
import {resaleAvailableTemplate} from '../../email/templates';
import {canPurchaseEventForUser} from '../../lib/access/purchase';
import {calculateEventInventory} from '../../lib/inventory';
import {enqueueEmailDelivery} from '../../lib/email_delivery_wrapper';
import {hasEventEnded} from '../../lib/timezone';
import {
  throwForbidden,
  throwInvalidState,
  throwNotFound,
} from '../../lib/errors';

type ResaleNotificationMutationCtx = MutationCtx;

/**
 * Per-subscription cooldown applied to "resale ticket available" alerts.
 * `resale_notifications` rows are scoped per (userId, eventId), so this
 * suppresses repeat notifications for the same subscriber/event pair within
 * the window without affecting other events the subscriber follows.
 */
const NOTIFICATION_COOLDOWN_MS = 60 * 60 * 1000;

export async function notifySubscribersForListedTicketState(
  ctx: ResaleNotificationMutationCtx,
  args: {
    eventId: Id<'events'>;
    sellerId: Id<'users'>;
    listingId?: Id<'resale_listings'>;
    cursor?: string;
  },
): Promise<number> {
  const event = await ctx.db.get('events', args.eventId);
  if (
    !event ||
    !acceptsResalePurchases(event) ||
    event.status !== 'published' ||
    !args.listingId
  )
    return 0;
  const listing = await ctx.db.get('resale_listings', args.listingId);
  if (
    !listing ||
    listing.eventId !== event._id ||
    listing.sellerId !== args.sellerId
  )
    return 0;
  const ticket = await sellableListingTicket(ctx.db, listing);
  const tier = ticket && findEventTicketTier(event, ticket.tier);
  if (!tier || !isTierResalePayable(tier)) return 0;
  if (
    !isOrganizerChargeReady(await ctx.db.get('organizers', event.organizerId))
  )
    return 0;

  const salesStatus = event.ticketSalesStatus ?? 'active';
  if (salesStatus !== 'active' || hasEventEnded(event)) return 0;

  const {remaining: remainingTickets} = await calculateEventInventory(
    ctx.db,
    args.eventId,
  );
  if (remainingTickets > 0) return 0;

  const batch = await ctx.db
    .query('resale_notifications')
    .withIndex('by_event', (q) => q.eq('eventId', args.eventId))
    .paginate({numItems: 50, cursor: args.cursor ?? null});
  if (!batch.isDone) {
    await ctx.scheduler.runAfter(
      0,
      internal.resale.listings.notifySubscribersForListedTicket,
      {...args, cursor: batch.continueCursor},
    );
  }
  const subscribers = batch.page;

  const notifiedAt = Date.now();
  const eligibleSubscribers = subscribers.filter(
    (subscription) =>
      subscription.notifiedAt === undefined ||
      notifiedAt - subscription.notifiedAt >= NOTIFICATION_COOLDOWN_MS,
  );
  if (eligibleSubscribers.length === 0) return 0;

  const {subject, html} = resaleAvailableTemplate(
    {
      title: event.title,
      date: event.date,
      endDate: event.endDate,
      location: event.location,
    },
    args.eventId,
  );

  const results = await Promise.all(
    eligibleSubscribers.map(async (subscription) => {
      if (subscription.userId === args.sellerId) return 0;
      const access = await canPurchaseEventForUser(
        ctx,
        subscription.userId,
        event,
      );
      if (!access.allowed) {
        await ctx.db.delete('resale_notifications', subscription._id);
        return 0;
      }

      const owned = await countUserTicketsForEvent(
        ctx.db,
        subscription.userId,
        event._id,
      );
      if (owned >= (event.maxTicketsPerUser ?? 4)) return 0;

      const holds = await listOwnUnexpiredOpenOrders(
        ctx.db,
        {type: 'user', userId: subscription.userId},
        event._id,
        notifiedAt,
      );
      if (
        holds.length &&
        (await calculateEventInventory(ctx.db, event._id, holds)).remaining > 0
      )
        return 0;

      const user = await ctx.db.get('users', subscription.userId);
      if (!user) return 0;
      const canonicalEmail = user?.email?.trim();
      const deliveryEmail = canonicalEmail || subscription.email;

      await enqueueEmailDelivery(
        ctx,
        {to: deliveryEmail, subject, html},
        {
          source: 'resale_available',
          sourceId: args.eventId as string,
          recipient: deliveryEmail,
        },
      );

      await ctx.db.patch('resale_notifications', subscription._id, {
        notifiedAt,
        ...(canonicalEmail && canonicalEmail !== subscription.email
          ? {email: canonicalEmail}
          : {}),
      });
      return 1;
    }),
  );

  return results.reduce<number>((sum, count) => sum + count, 0);
}

export async function subscribeToResaleNotificationsState(
  ctx: ResaleNotificationMutationCtx,
  args: {eventId: Id<'events'>; userId: Id<'users'>},
): Promise<Id<'resale_notifications'>> {
  const event = await ctx.db.get('events', args.eventId);
  if (!event) throwNotFound('Event');

  const access = await canPurchaseEventForUser(ctx, args.userId, event);
  if (!access.allowed) {
    throwForbidden('Not authorized to subscribe to this event');
  }

  const user = await ctx.db.get('users', args.userId);
  if (!user?.email) throwInvalidState('Email required for notifications');

  const existing = await ctx.db
    .query('resale_notifications')
    .withIndex('by_user_event', (q) =>
      q.eq('userId', args.userId).eq('eventId', args.eventId),
    )
    .first();
  if (existing) return existing._id;

  return ctx.db.insert('resale_notifications', {
    userId: args.userId,
    eventId: args.eventId,
    email: user.email,
  });
}

export async function unsubscribeFromResaleNotificationsState(
  db: Pick<MutationCtx['db'], 'query' | 'delete'>,
  args: {eventId: Id<'events'>; userId: Id<'users'>},
): Promise<void> {
  const existing = await db
    .query('resale_notifications')
    .withIndex('by_user_event', (q) =>
      q.eq('userId', args.userId).eq('eventId', args.eventId),
    )
    .first();

  if (existing) {
    await db.delete('resale_notifications', existing._id);
  }
}

export async function removeBuyerResaleNotificationSubscription(
  db: Pick<MutationCtx['db'], 'query' | 'delete'>,
  args: {eventId: Id<'events'>; userId: Id<'users'> | undefined},
): Promise<void> {
  if (!args.userId) return;
  await unsubscribeFromResaleNotificationsState(db, {
    eventId: args.eventId,
    userId: args.userId,
  });
}
