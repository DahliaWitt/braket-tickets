import type {Doc, Id} from '../../_generated/dataModel';
import type {QueryCtx} from '../../_generated/server';
import {loadManagementDatasetWithinLimit} from '../../lib/management_limits';
import {isActiveTicketStatus} from '../../lib/validators/ticketing';

export function loadManagementTickets(
  ctx: QueryCtx,
  eventId: Id<'events'>,
  remainingRows?: number,
) {
  return loadManagementDatasetWithinLimit({
    dataset: 'tickets',
    remainingRows,
    load: (limit) =>
      ctx.db
        .query('tickets')
        .withIndex('by_event_status', (q) => q.eq('eventId', eventId))
        .take(limit),
  });
}

export function countActiveTicketsByOrder(tickets: Doc<'tickets'>[]) {
  const counts = new Map<Id<'ticket_orders'>, number>();
  for (const {orderId, status} of tickets) {
    if (!orderId) continue;
    // A zero count distinguishes a fully cancelled order from one without ticket rows.
    counts.set(
      orderId,
      (counts.get(orderId) ?? 0) + (isActiveTicketStatus(status) ? 1 : 0),
    );
  }
  return counts;
}
