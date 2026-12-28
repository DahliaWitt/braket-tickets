import {v} from 'convex/values';
import {pick} from 'convex-helpers';
import {internalQuery, query} from '../_generated/server';
import type {Doc} from '../_generated/dataModel';
import {getAuthUserId} from '../lib/auth_identity';
import {canonicalEventDocValidator} from '../lib/events/validators';
import {toEventDocShape} from '../lib/events/read_models';
import {batchGetDocuments, batchGetUsers} from '../lib/batch_utils';
import {
  publicTicketFields,
  publicTicketKeys,
  ticketDocValidator,
} from '../lib/tickets/validators';
import {isVisibleInMyTicketsStatus} from '../lib/validators/ticketing';
import {requireEventForRoster} from '../lib/access';
import {calculateResaleSellerSettlement} from '../lib/resale/helpers';

const resaleSellerSettlementValidator = v.object({
  sellerPaidAmount: v.number(),
  resaleFeeCents: v.number(),
  sellerRefundAmount: v.number(),
  lostProcessingFeeCents: v.number(),
});

/** Drops columns that `publicTicketFields` does not list, which Convex would reject. */
function toPublicTicketShape(ticket: Doc<'tickets'>) {
  return pick(ticket, ['_id', '_creationTime', ...publicTicketKeys]);
}

function toTicketUserShape(user: Doc<'users'>) {
  return {
    _id: user._id,
    name: user.name,
    email: user.email,
    image: user.image,
  };
}

/**
 * Retrieves all tickets belonging to the authenticated user.
 * Joins event data to each ticket for display purposes.
 *
 * @returns Array of tickets with an embedded `event` object.
 */
export const getMyTickets = query({
  args: {},
  returns: v.array(
    v.object({
      ...publicTicketFields,
      event: v.nullable(canonicalEventDocValidator),
      resaleSellerSettlement: v.optional(resaleSellerSettlementValidator),
    }),
  ),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];

    const allTickets = await ctx.db
      .query('tickets')
      .withIndex('by_user', (q) => q.eq('userId', userId))
      .take(500);

    const tickets = allTickets.filter((ticket) =>
      isVisibleInMyTicketsStatus(ticket.status),
    );

    const eventIds = tickets.map((ticket) => ticket.eventId);
    const orderIds = tickets
      .map((ticket) => ticket.orderId)
      .filter((orderId): orderId is NonNullable<typeof orderId> =>
        Boolean(orderId),
      );
    const [eventMap, orderMap] = await Promise.all([
      batchGetDocuments(ctx, 'events', eventIds),
      batchGetDocuments(ctx, 'ticket_orders', orderIds),
    ]);

    return tickets.map((ticket) => {
      const event = eventMap.get(ticket.eventId);
      const order = ticket.orderId ? orderMap.get(ticket.orderId) : undefined;
      return {
        ...toPublicTicketShape(ticket),
        event: event ? toEventDocShape(event) : null,
        ...(event && order
          ? {
              resaleSellerSettlement: calculateResaleSellerSettlement(
                order,
                undefined,
                event.resaleFeePct,
              ),
            }
          : {}),
      };
    });
  },
});

/**
 * Lists all tickets for a specific event.
 * Accessible by admins and door staff assigned to the event.
 * Joins user data to each ticket to display attendee names.
 *
 * @param eventId - The ID of the event to list tickets for.
 * @throws Error if the user is not an admin or assigned door staff.
 */
export const listByEvent = query({
  args: {eventId: v.id('events')},
  returns: v.array(
    v.object({
      ...publicTicketFields,
      user: v.nullable(
        v.object({
          _id: v.id('users'),
          name: v.optional(v.string()),
          email: v.optional(v.string()),
          image: v.optional(v.string()),
        }),
      ),
    }),
  ),
  handler: async (ctx, args) => {
    await requireEventForRoster(ctx, args.eventId);

    const tickets = await ctx.db
      .query('tickets')
      .withIndex('by_event_status', (q) => q.eq('eventId', args.eventId))
      .take(10000);

    const userIds = tickets
      .map((ticket) => ticket.userId)
      .filter((id): id is NonNullable<typeof id> => id !== undefined);
    const userMap = await batchGetUsers(ctx, userIds);

    const guestSessionIds = tickets
      .map((ticket) => ticket.guestSessionId)
      .filter((id): id is NonNullable<typeof id> => id !== undefined);
    const guestSessionMap = await batchGetDocuments(
      ctx,
      'guest_sessions',
      guestSessionIds,
    );

    return tickets.map((ticket) => {
      const user = ticket.userId ? userMap.get(ticket.userId) : undefined;
      const guestSession = ticket.guestSessionId
        ? guestSessionMap.get(ticket.guestSessionId)
        : undefined;

      return {
        ...toPublicTicketShape(ticket),
        user: user ? toTicketUserShape(user) : null,
        guestEmail: guestSession?.email,
      };
    });
  },
});

/**
 * Internal helper to fetch a ticket by its ID.
 * Used by buyer-facing PDF download action.
 */
export const getByIdInternal = internalQuery({
  args: {id: v.id('tickets')},
  returns: v.nullable(ticketDocValidator),
  handler: async (ctx, args) => {
    return await ctx.db.get('tickets', args.id);
  },
});

/**
 * Internal helper to get all tickets for a specific order.
 * Useful for multi-ticket purchases where one order maps to multiple ticket records.
 */
export const getTicketsByOrderInternal = internalQuery({
  args: {orderId: v.id('ticket_orders')},
  returns: v.array(ticketDocValidator),
  handler: async (ctx, args) => {
    // Bounded to one order's tickets (product design: 1–10 per order).
    // eslint-disable-next-line @convex-dev/no-collect-in-query
    return await ctx.db
      .query('tickets')
      .withIndex('by_order', (q) => q.eq('orderId', args.orderId))
      .collect();
  },
});
