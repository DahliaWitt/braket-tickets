import type {Doc, Id} from '../../_generated/dataModel';
import type {QueryCtx} from '../../_generated/server';
import {throwNotFound} from '../../lib/errors';
import {calculateTicketShareCents} from './refunds';
import {
  isRefundedTicketStatus,
  isUsedTicketStatus,
  isValidTicketStatus,
} from '../../lib/validators/ticketing';

type RefundQueryCtx = Pick<QueryCtx, 'db'>;

export async function getOrderTickets(
  ctx: RefundQueryCtx,
  orderId: Id<'ticket_orders'>,
) {
  // Bounded to one order's tickets (product design: 1–10 per order).
  // eslint-disable-next-line @convex-dev/no-collect-in-query
  return await ctx.db
    .query('tickets')
    .withIndex('by_order', (q) => q.eq('orderId', orderId))
    .collect();
}

export async function getTicketShareCents(
  ctx: RefundQueryCtx,
  order: Doc<'ticket_orders'>,
  ticketId: Id<'tickets'>,
): Promise<number> {
  const tickets = await getOrderTickets(ctx, order._id);
  return calculateTicketShareCents(
    order,
    tickets.findIndex((ticket) => ticket._id === ticketId),
  );
}

export async function hasPendingResaleListing(
  ctx: RefundQueryCtx,
  ticketId: Id<'tickets'>,
): Promise<boolean> {
  const pending = await ctx.db
    .query('resale_listings')
    .withIndex('by_ticket_status', (q) =>
      q.eq('ticketId', ticketId).eq('status', 'pending'),
    )
    .first();
  return pending !== null;
}

/** Why an admin can't refund this one ticket, or null if they can. */
export async function getTicketRefundBlocker(
  ctx: RefundQueryCtx,
  ticketId: Id<'tickets'>,
): Promise<string | null> {
  const ticket = await ctx.db.get('tickets', ticketId);
  if (!ticket) throwNotFound('Ticket');
  if (isRefundedTicketStatus(ticket.status)) return 'Ticket already refunded';
  if (isUsedTicketStatus(ticket.status))
    return 'Used tickets require force refund';
  if (!isValidTicketStatus(ticket.status)) return 'Ticket cannot be refunded';
  if (await hasPendingResaleListing(ctx, ticket._id))
    return 'Ticket has a resale checkout in progress';
  return null;
}
