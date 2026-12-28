import {eventStartInstantMs} from '@shared/event-time';
import type {QueryCtx} from '../../_generated/server';
import {isPublishedCommunity} from '../../lib/community_status';
import {summarizeEventOrderFinancials} from '../../lib/orders/financial_reporting';
import {collectAllQueryUnsafe} from '../../lib/query_scan';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
/** Keeps the charts readable on a deployment that just started. */
const MIN_WEEKS = 12;

const emptyFigures = () => ({
  grossCents: 0,
  refundedCents: 0,
  platformFeeCents: 0,
  ticketsSold: 0,
  people: 0,
  events: 0,
  communities: 0,
});

type Figures = ReturnType<typeof emptyFigures>;

export async function loadPlatformStats(
  db: QueryCtx['db'],
  weeksEndAt: number,
) {
  // Deliberate full scans: totals need every row, and only a root admin opening
  // the overview page runs this. Convex rejects the query past 32,000 rows or
  // 16 MiB, so it fails visibly instead of undercounting. Move to
  // @convex-dev/aggregate if that happens.
  const [users, organizers, events, inventories, orders, ledger] =
    await Promise.all([
      collectAllQueryUnsafe(db.query('users')),
      collectAllQueryUnsafe(db.query('organizers')),
      collectAllQueryUnsafe(db.query('events')),
      collectAllQueryUnsafe(db.query('event_inventory')),
      collectAllQueryUnsafe(
        db
          .query('ticket_orders')
          .withIndex('by_state_and_expiresAt', (q) =>
            q.eq('state', 'completed'),
          ),
      ),
      collectAllQueryUnsafe(db.query('order_financial_events')),
    ]);

  const now = Date.now();
  const total = emptyFigures();
  // Users come back oldest first, so the weeks reach back to the first signup.
  const firstSignup = users[0]?._creationTime ?? weeksEndAt;
  const weekCount = Math.max(
    MIN_WEEKS,
    Math.ceil((weeksEndAt - firstSignup) / WEEK_MS),
  );
  const weeks = Array.from({length: weekCount}, emptyFigures);

  const add = (time: number, figures: Partial<Figures>) => {
    const week =
      weeks[weekCount - 1 - Math.floor((weeksEndAt - time) / WEEK_MS)];
    for (const key of Object.keys(figures) as (keyof Figures)[]) {
      const amount = figures[key] ?? 0;
      total[key] += amount;
      if (week) week[key] += amount;
    }
  };

  for (const user of users) add(user._creationTime, {people: 1});

  const publishedCommunities = organizers.filter(isPublishedCommunity);
  for (const community of publishedCommunities) {
    add(community._creationTime, {communities: 1});
  }

  const publishedEvents = events.filter(({status}) => status === 'published');
  // An unreadable date falls outside every week but still counts in the total.
  const startOf = ({date}: {date: string}) => eventStartInstantMs(date) ?? 0;
  for (const event of publishedEvents) add(startOf(event), {events: 1});

  const connectedOrderIds = new Set(
    orders.filter((order) => order.connectedAccountId).map(({_id}) => _id),
  );
  for (const order of summarizeEventOrderFinancials(orders, ledger)) {
    add(order.createdAt, {
      grossCents: order.capturedAmountCents,
      refundedCents: order.refundedAmountCents,
      platformFeeCents: connectedOrderIds.has(order.orderId)
        ? order.platformFeeCents
        : 0,
      // A resale hands over a ticket that its primary order already counted.
      ticketsSold: order.kind === 'primary' ? order.quantity : 0,
    });
  }

  return {
    total,
    weeks,
    activeTickets: inventories.reduce((sum, row) => sum + row.soldCount, 0),
    upcomingEvents: publishedEvents.filter((event) => startOf(event) > now)
      .length,
    draftCommunities: organizers.length - publishedCommunities.length,
  };
}
