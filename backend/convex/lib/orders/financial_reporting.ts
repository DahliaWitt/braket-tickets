import type {Doc, Id} from '../../_generated/dataModel';
import type {QueryCtx} from '../../_generated/server';
import {loadManagementDatasetWithinLimit} from '../management_limits';
import {
  calculateLostProcessingFeeCents,
  calculateRefundedTicketCount,
  calculateRetainedPlatformFeeCents,
  getProcessorFeeCents,
} from '../payments/refunds';

type ReportingDb = Pick<QueryCtx['db'], 'get' | 'query'>;

export type TicketOrderForReporting = Pick<
  Doc<'ticket_orders'>,
  | '_id'
  | '_creationTime'
  | 'completedAt'
  | 'eventId'
  | 'guestSessionId'
  | 'kind'
  | 'quantity'
  | 'tier'
  | 'tierPricingKind'
  | 'amountCents'
  | 'userId'
>;

export type EventOrderFinancial = {
  orderId: Id<'ticket_orders'>;
  eventId: Id<'events'>;
  userId?: Id<'users'>;
  guestSessionId?: Id<'guest_sessions'>;
  kind: Doc<'ticket_orders'>['kind'];
  tier: Doc<'ticket_orders'>['tier'];
  /** See `ticket_orders.tierPricingKind`; absent on older orders. */
  tierPricingKind?: Doc<'ticket_orders'>['tierPricingKind'];
  quantity: number;
  capturedAmountCents: number;
  refundedAmountCents: number;
  recognizedQuantity: number;
  originalProcessorFeeCents: number;
  processorFeeCents: number;
  platformFeeCents: number;
  lostProcessingFeeCents: number;
  netRevenueCents: number;
  status: 'completed' | 'refunded';
  createdAt: number;
};

/** Money Stripe has paid back, leaving out refunds that later failed. */
export function sumPaidRefundCents(
  financialEvents: ReadonlyArray<
    Pick<Doc<'order_financial_events'>, 'kind' | 'amountCents'>
  >,
): number {
  return financialEvents.reduce((sum, event) => {
    if (event.kind === 'payment_refunded')
      return sum + (event.amountCents ?? 0);
    if (event.kind === 'payment_refund_failed')
      return sum - (event.amountCents ?? 0);
    return sum;
  }, 0);
}

export function summarizeOrderFinancials(
  order: TicketOrderForReporting,
  financialEvents: Array<Doc<'order_financial_events'>>,
): EventOrderFinancial | null {
  const hasCaptureEvent = financialEvents.some(
    (event) => event.kind === 'payment_captured',
  );
  const capturedAmountCents = financialEvents.reduce((sum, event) => {
    if (event.kind !== 'payment_captured') {
      return sum;
    }

    return sum + (event.amountCents ?? 0);
  }, 0);

  if (!hasCaptureEvent && order.amountCents > 0) {
    return null;
  }

  if (
    capturedAmountCents < 0 ||
    (capturedAmountCents === 0 && order.amountCents > 0)
  ) {
    return null;
  }

  const refundedAmountCents = Math.min(
    capturedAmountCents,
    sumPaidRefundCents(financialEvents),
  );

  const totalProcessorFeeCents = getProcessorFeeCents({
    amount: capturedAmountCents,
  });
  const lostProcessingFeeCents = calculateLostProcessingFeeCents({
    refundedAmount: refundedAmountCents,
    totalAmount: capturedAmountCents,
  });
  const processorFeeCents =
    refundedAmountCents >= capturedAmountCents
      ? 0
      : Math.max(0, totalProcessorFeeCents - lostProcessingFeeCents);
  const retainedGrossCents = Math.max(
    0,
    capturedAmountCents - refundedAmountCents,
  );
  const platformFeeCents =
    calculateRetainedPlatformFeeCents(retainedGrossCents);
  const refundedTicketCount = calculateRefundedTicketCount(
    order.amountCents,
    order.quantity,
    refundedAmountCents,
  );
  const recognizedQuantity = Math.max(0, order.quantity - refundedTicketCount);

  return {
    orderId: order._id,
    eventId: order.eventId,
    userId: order.userId,
    guestSessionId: order.guestSessionId,
    kind: order.kind,
    tier: order.tier,
    ...(order.tierPricingKind !== undefined
      ? {tierPricingKind: order.tierPricingKind}
      : {}),
    quantity: order.quantity,
    capturedAmountCents,
    refundedAmountCents,
    recognizedQuantity,
    originalProcessorFeeCents: totalProcessorFeeCents,
    processorFeeCents,
    platformFeeCents,
    lostProcessingFeeCents,
    netRevenueCents:
      capturedAmountCents -
      refundedAmountCents -
      processorFeeCents -
      platformFeeCents -
      lostProcessingFeeCents,
    status:
      capturedAmountCents > 0 && refundedAmountCents >= capturedAmountCents
        ? 'refunded'
        : 'completed',
    createdAt: order.completedAt ?? order._creationTime,
  };
}

export function summarizeEventOrderFinancials(
  orders: TicketOrderForReporting[],
  financialEvents: Array<Doc<'order_financial_events'>>,
): EventOrderFinancial[] {
  const financialEventsByOrder = new Map<
    Id<'ticket_orders'>,
    Array<Doc<'order_financial_events'>>
  >();

  for (const financialEvent of financialEvents) {
    const orderEvents =
      financialEventsByOrder.get(financialEvent.orderId) ?? [];
    orderEvents.push(financialEvent);
    financialEventsByOrder.set(financialEvent.orderId, orderEvents);
  }

  const summarizedOrders: EventOrderFinancial[] = [];
  for (const order of orders) {
    const summarizedOrder = summarizeOrderFinancials(
      order,
      financialEventsByOrder.get(order._id) ?? [],
    );
    if (summarizedOrder) {
      summarizedOrders.push(summarizedOrder);
    }
  }

  return summarizedOrders;
}

export function loadCompletedEventOrders(
  db: ReportingDb,
  eventId: Id<'events'>,
  pricingBudget?: number,
) {
  return loadManagementDatasetWithinLimit({
    dataset: pricingBudget === undefined ? 'orders' : 'pricingOrders',
    remainingRows: pricingBudget,
    load: (limit) =>
      db
        .query('ticket_orders')
        .withIndex('by_event_and_state', (q) =>
          q.eq('eventId', eventId).eq('state', 'completed'),
        )
        .take(limit),
  });
}

export function loadEventFinancialEvents(
  db: ReportingDb,
  eventId: Id<'events'>,
) {
  return loadManagementDatasetWithinLimit({
    dataset: 'orderFinancialEvents',
    load: (limit) =>
      db
        .query('order_financial_events')
        .withIndex('by_event', (q) => q.eq('eventId', eventId))
        .take(limit),
  });
}

export async function loadOrderFinancial(
  db: ReportingDb,
  orderId: Id<'ticket_orders'>,
): Promise<EventOrderFinancial | null> {
  const order = await db.get('ticket_orders', orderId);
  if (!order || order.state !== 'completed') {
    return null;
  }

  const financialEvents: Array<Doc<'order_financial_events'>> = [];
  for await (const financialEvent of db
    .query('order_financial_events')
    .withIndex('by_order', (q) => q.eq('orderId', orderId))) {
    financialEvents.push(financialEvent);
  }

  return summarizeOrderFinancials(order, financialEvents);
}
