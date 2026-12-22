import type {Doc, Id} from '../../_generated/dataModel';
import type {QueryCtx} from '../../_generated/server';
import {throwInvalidState, throwNotFound} from '../../lib/errors';
import {calculateTicketShareCents} from './refunds';
import {loadOrderFinancial} from '../orders/financial_reporting';
import {
  isRefundedTicketStatus,
  isUsedTicketStatus,
  isValidTicketStatus,
} from '../../lib/validators/ticketing';

type RefundQueryCtx = Pick<QueryCtx, 'db'>;

export type SingleTicketRefundInfo = {
  refundAmount: number;
  canRefund: boolean;
  reason?: string;
  orderId?: Id<'ticket_orders'>;
  orderStripePaymentIntentId?: string;
  orderAmount?: number;
  orderProcessorFee?: number;
  orderEventId?: Id<'events'>;
};

export type RefundableAmountInfo = {
  refundableAmount: number;
  validTicketCount: number;
  totalTicketCount: number;
};

async function getOrderTickets(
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

export async function assertNoPendingResaleListingsForOrder(
  ctx: RefundQueryCtx,
  orderId: Id<'ticket_orders'>,
): Promise<void> {
  const tickets = await getOrderTickets(ctx, orderId);
  for (const ticket of tickets) {
    if (!isRefundedTicketStatus(ticket.status)) {
      if (await hasPendingResaleListing(ctx, ticket._id)) {
        throwInvalidState(
          'Cannot refund while a ticket in this order has a resale checkout in progress',
        );
      }
    }
  }
}

export async function getSingleTicketRefundInfo(
  ctx: RefundQueryCtx,
  ticketId: Id<'tickets'>,
): Promise<SingleTicketRefundInfo> {
  const ticket = await ctx.db.get('tickets', ticketId);
  if (!ticket) throwNotFound('Ticket');

  if (isRefundedTicketStatus(ticket.status)) {
    return {
      refundAmount: 0,
      canRefund: false,
      reason: 'Ticket already refunded',
    };
  }

  if (isUsedTicketStatus(ticket.status)) {
    return {
      refundAmount: 0,
      canRefund: false,
      reason: 'Used tickets require force refund',
    };
  }

  if (!isValidTicketStatus(ticket.status)) {
    return {
      refundAmount: 0,
      canRefund: false,
      reason: 'Ticket cannot be refunded',
    };
  }

  if (await hasPendingResaleListing(ctx, ticket._id)) {
    return {
      refundAmount: 0,
      canRefund: false,
      reason: 'Ticket has a resale checkout in progress',
    };
  }

  if (!ticket.orderId) {
    return {
      refundAmount: 0,
      canRefund: false,
      reason: 'Ticket has no order',
    };
  }

  const order = await ctx.db.get('ticket_orders', ticket.orderId);
  if (!order || order.state !== 'completed') {
    return {
      refundAmount: 0,
      canRefund: false,
      reason: 'Order not found',
    };
  }
  if (order.quantity <= 0) {
    return {
      refundAmount: 0,
      canRefund: false,
      reason: 'Order has no refundable tickets',
    };
  }
  const financial = await loadOrderFinancial(ctx.db, order._id);
  if (!financial) {
    return {
      refundAmount: 0,
      canRefund: false,
      reason: 'Order has no captured payment',
    };
  }

  const refundAmount = Math.min(
    await getTicketShareCents(ctx, order, ticket._id),
    Math.max(0, order.amountCents - financial.refundedAmountCents),
  );

  return {
    refundAmount,
    canRefund: true,
    orderId: order._id,
    orderStripePaymentIntentId: order.stripePaymentIntentId,
    orderAmount: order.amountCents,
    orderProcessorFee: financial.originalProcessorFeeCents,
    orderEventId: order.eventId,
  };
}

export async function getRefundableAmountForOrder(
  ctx: RefundQueryCtx,
  orderId: Id<'ticket_orders'>,
): Promise<RefundableAmountInfo> {
  const order = await ctx.db.get('ticket_orders', orderId);
  if (!order) throwNotFound('Order');

  const tickets = await getOrderTickets(ctx, orderId);
  const totalTicketCount = tickets.length;
  const validTickets = tickets.filter((ticket) =>
    isValidTicketStatus(ticket.status),
  );
  for (const ticket of validTickets) {
    if (await hasPendingResaleListing(ctx, ticket._id)) {
      throwInvalidState(
        'Cannot refund while a ticket in this order has a resale checkout in progress',
      );
    }
  }
  const validTicketCount = validTickets.length;
  const financial = await loadOrderFinancial(ctx.db, orderId);
  const validTicketShares = tickets.reduce(
    (total, ticket, index) =>
      isValidTicketStatus(ticket.status)
        ? total + calculateTicketShareCents(order, index)
        : total,
    0,
  );

  return {
    refundableAmount: Math.min(
      validTicketShares,
      Math.max(0, order.amountCents - (financial?.refundedAmountCents ?? 0)),
    ),
    validTicketCount,
    totalTicketCount,
  };
}
