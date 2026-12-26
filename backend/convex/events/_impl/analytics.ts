import type {Doc, Id} from '../../_generated/dataModel';
import type {MutationCtx, QueryCtx} from '../../_generated/server';
import type {PaginationOptions, PaginationResult} from 'convex/server';
import {stream} from 'convex-helpers/server/stream';
import schema from '../../schema';
import {ADMIN_AUDIT_ACTIONS} from '../../lib/admin_audit_actions';
import {insertAdminAuditLog} from '../../lib/admin_audit_log';
import {getAuthUserId} from '../../lib/auth_identity';
import {calculateEventInventory} from '../../lib/inventory';
import {getEventCheckInCount} from '../../lib/events/check_in_counter';
import {loadManagementDatasetWithinLimit} from '../../lib/management_limits';
import {
  getTicketTierListName,
  resolveEventTicketTiers,
} from '../../lib/events/ticket_tiers';
import type {EventTicketTier} from '@shared/domain/ticket-tier';
import {
  resolveEventAnalyticsAccess,
  type EventAnalyticsAccess,
} from '../../lib/access';
import {
  normalizeRosterText,
  toRosterStatus,
} from '../../lib/ticket_roster_projection';
import {type RosterStatus} from '../../lib/validators/ticketing';
import {throwAppError} from '../../lib/errors';
import {TICKET_STATUSES, type TicketStatus} from '@shared/domain/ticket-status';

const ROSTER_EXPORT_SIZE_CAP = 5000;
const HOUR_MS = 60 * 60 * 1000;
const ACTIVE_ROSTER_EXPORT_STATUSES = [
  'valid',
  'used',
] as const satisfies readonly TicketStatus[];

type RosterRow = {
  ticketId: Id<'tickets'>;
  attendeeName: string;
  email: string | null;
  tierName: string;
  purchaseDate: number;
  status: RosterStatus;
  checkedInAt: number | null;
  checkedInByName: string | null;
};

async function requireAnalyticsAccess(
  ctx: QueryCtx,
  eventId: Id<'events'>,
): Promise<EventAnalyticsAccess & {ticketTiers: EventTicketTier[]}> {
  const userId = await getAuthUserId(ctx);
  if (!userId) {
    throwAppError(
      'FORBIDDEN',
      'Not authorized to view analytics for this event',
    );
  }

  const event = await ctx.db.get('events', eventId);
  const access = await resolveEventAnalyticsAccess(ctx, userId, event);
  if (!access.authorized) {
    throwAppError(
      'FORBIDDEN',
      'Not authorized to view analytics for this event',
    );
  }

  // An authorized result implies the event exists.
  return {
    ...access,
    ticketTiers: event ? resolveEventTicketTiers(event) : [],
  };
}

async function getCanonicalSoldCount(
  db: QueryCtx['db'],
  event: Doc<'events'>,
): Promise<number> {
  const inventory = await calculateEventInventory(db, event._id);
  return inventory.soldCount;
}

function sortRosterRows(rows: RosterRow[]): void {
  rows.sort((a, b) => {
    const nameCmp = a.attendeeName.localeCompare(b.attendeeName);
    if (nameCmp !== 0) return nameCmp;
    return a.ticketId < b.ticketId ? -1 : a.ticketId > b.ticketId ? 1 : 0;
  });
}

function rosterRowFromProjectedTicket(
  ticket: Doc<'tickets'>,
  isDoorStaff: boolean,
  ticketTiers: ReadonlyArray<EventTicketTier>,
): RosterRow {
  return {
    ticketId: ticket._id,
    attendeeName: ticket.rosterAttendeeName ?? 'Unknown',
    email: isDoorStaff ? null : (ticket.rosterEmail ?? null),
    tierName: getTicketTierListName(ticketTiers, ticket.tier),
    purchaseDate: ticket._creationTime,
    status: ticket.rosterStatus ?? toRosterStatus(ticket.status),
    checkedInAt: ticket.checkedInAt ?? null,
    checkedInByName: ticket.rosterCheckedInByName ?? null,
  };
}

function ticketMatchesRosterSubstringSearch(
  ticket: Doc<'tickets'>,
  query: string,
  isDoorStaff: boolean,
): boolean {
  if ((ticket.rosterAttendeeNameLower ?? '').includes(query)) return true;
  if (!isDoorStaff && (ticket.rosterEmailLower ?? '').includes(query))
    return true;
  return false;
}

async function paginateRosterTickets(
  ctx: QueryCtx,
  args: {
    eventId: Id<'events'>;
    includeRefunded: boolean;
    paginationOpts: PaginationOptions;
  },
): Promise<PaginationResult<Doc<'tickets'>>> {
  const ticketQuery = args.includeRefunded
    ? ctx.db
        .query('tickets')
        .withIndex('by_event_and_roster_sort', (q) =>
          q.eq('eventId', args.eventId),
        )
    : ctx.db
        .query('tickets')
        .withIndex('by_event_and_roster_active_and_sort', (q) =>
          q.eq('eventId', args.eventId).eq('rosterIsActive', true),
        );

  return await ticketQuery.paginate(args.paginationOpts);
}

export async function getEventCheckInSummary(
  ctx: QueryCtx,
  args: {eventId: Id<'events'>},
): Promise<{
  totalActive: number;
  checkedIn: number;
  rate: number;
  lastCheckInAt: number | null;
}> {
  await requireAnalyticsAccess(ctx, args.eventId);

  const event = await ctx.db.get('events', args.eventId);
  if (!event) {
    throwAppError('NOT_FOUND', 'Event not found');
  }

  const [totalActive, shardedCount, latestCheckedInTicket] = await Promise.all([
    getCanonicalSoldCount(ctx.db, event),
    getEventCheckInCount(ctx, event._id),
    ctx.db
      .query('tickets')
      .withIndex('by_event_status_checkedInAt', (q) =>
        q.eq('eventId', args.eventId).eq('status', 'used').gt('checkedInAt', 0),
      )
      .order('desc')
      .first(),
  ]);
  const checkedIn = Math.max(0, (event.checkedInCount ?? 0) + shardedCount);
  const rate = totalActive > 0 ? checkedIn / totalActive : 0;
  const lastCheckInAt = latestCheckedInTicket?.checkedInAt ?? null;

  return {totalActive, checkedIn, rate, lastCheckInAt};
}

export async function getEventCheckInPostMortem(
  ctx: QueryCtx,
  args: {eventId: Id<'events'>},
): Promise<{
  peakHourStartsAt: number | null;
  peakHourCount: number;
  totalCheckedIn: number;
}> {
  await requireAnalyticsAccess(ctx, args.eventId);

  const scans = await loadManagementDatasetWithinLimit({
    dataset: 'tickets',
    load: (limit) =>
      ctx.db
        .query('tickets')
        .withIndex('by_event_status_checkedInAt', (q) =>
          q
            .eq('eventId', args.eventId)
            .eq('status', 'used')
            .gt('checkedInAt', 0),
        )
        .take(limit),
  });

  let totalCheckedIn = 0;
  const buckets = new Map<number, number>();
  for (const {checkedInAt: ts} of scans) {
    if (ts === undefined) continue;
    totalCheckedIn += 1;
    const windowStart = Math.floor(ts / HOUR_MS) * HOUR_MS;
    buckets.set(windowStart, (buckets.get(windowStart) ?? 0) + 1);
  }

  let peakHourStartsAt: number | null = null;
  let peakHourCount = 0;
  for (const [windowStart, count] of buckets) {
    if (count > peakHourCount) {
      peakHourCount = count;
      peakHourStartsAt = windowStart;
    }
  }

  return {peakHourStartsAt, peakHourCount, totalCheckedIn};
}

export async function getEventAttendeeRosterPage(
  ctx: QueryCtx,
  args: {
    eventId: Id<'events'>;
    includeRefunded: boolean;
    paginationOpts: PaginationOptions;
  },
): Promise<{
  page: RosterRow[];
  isDone: boolean;
  continueCursor: string;
  splitCursor?: string | null;
  pageStatus?: 'SplitRecommended' | 'SplitRequired' | null;
}> {
  const {isDoorStaff, ticketTiers} = await requireAnalyticsAccess(
    ctx,
    args.eventId,
  );

  const result = await paginateRosterTickets(ctx, args);
  return {
    ...result,
    page: result.page.map((ticket) =>
      rosterRowFromProjectedTicket(ticket, isDoorStaff, ticketTiers),
    ),
  };
}

export async function searchEventAttendeesPage(
  ctx: QueryCtx,
  args: {
    eventId: Id<'events'>;
    query: string;
    includeRefunded: boolean;
    paginationOpts: PaginationOptions;
  },
): Promise<{
  page: RosterRow[];
  isDone: boolean;
  continueCursor: string;
}> {
  if (args.query.trim() === '') {
    throwAppError('INVALID_ARG', 'Search query must not be empty');
  }

  const {isDoorStaff, ticketTiers} = await requireAnalyticsAccess(
    ctx,
    args.eventId,
  );

  const normalizedQuery = normalizeRosterText(args.query);

  // Convex allows only one `.paginate()` per function execution, so we cannot
  // loop over roster pages to fill a search page. Instead, use a single
  // convex-helpers stream that reads across as many underlying rows as needed,
  // applying the substring filter inside the stream.
  const ticketStream = args.includeRefunded
    ? stream(ctx.db, schema)
        .query('tickets')
        .withIndex('by_event_and_roster_sort', (q) =>
          q.eq('eventId', args.eventId),
        )
    : stream(ctx.db, schema)
        .query('tickets')
        .withIndex('by_event_and_roster_active_and_sort', (q) =>
          q.eq('eventId', args.eventId).eq('rosterIsActive', true),
        );

  const result = await ticketStream
    .filterWith(async (ticket) =>
      ticketMatchesRosterSubstringSearch(ticket, normalizedQuery, isDoorStaff),
    )
    .paginate(args.paginationOpts);

  return {
    page: result.page.map((ticket) =>
      rosterRowFromProjectedTicket(ticket, isDoorStaff, ticketTiers),
    ),
    isDone: result.isDone,
    continueCursor: result.continueCursor,
  };
}

export async function getRecentCheckIns(
  ctx: QueryCtx,
  args: {eventId: Id<'events'>; limit?: number},
): Promise<
  Array<{
    ticketId: Id<'tickets'>;
    attendeeName: string;
    tierName: string;
    checkedInAt: number;
    checkedInByName: string | null;
  }>
> {
  const {ticketTiers} = await requireAnalyticsAccess(ctx, args.eventId);

  const limit = Math.min(Math.trunc(args.limit ?? 20), 100);
  if (!(limit > 0)) return [];

  const checkedIn = await ctx.db
    .query('tickets')
    .withIndex('by_event_status_checkedInAt', (q) =>
      q.eq('eventId', args.eventId).eq('status', 'used').gt('checkedInAt', 0),
    )
    .order('desc')
    .take(limit);

  return Promise.all(
    checkedIn.map(async (ticket) => {
      const [attendeeUser, checkedInByUser, guestSession] = await Promise.all([
        ticket.userId
          ? ctx.db.get('users', ticket.userId)
          : Promise.resolve(null),
        ticket.checkedInBy
          ? ctx.db.get('users', ticket.checkedInBy)
          : Promise.resolve(null),
        ticket.guestSessionId
          ? ctx.db.get('guest_sessions', ticket.guestSessionId)
          : Promise.resolve(null),
      ]);

      let attendeeName = 'Unknown';
      if (attendeeUser) {
        attendeeName = attendeeUser.name ?? attendeeUser.email ?? 'Unknown';
      } else if (guestSession) {
        attendeeName = guestSession.email;
      }

      return {
        ticketId: ticket._id,
        attendeeName,
        tierName: getTicketTierListName(ticketTiers, ticket.tier),
        checkedInAt: ticket.checkedInAt as number,
        checkedInByName: checkedInByUser?.name ?? null,
      };
    }),
  );
}

export async function _getEventAttendeeRosterInternal(
  ctx: QueryCtx,
  args: {
    eventId: Id<'events'>;
    includeRefunded: boolean;
  },
): Promise<RosterRow[]> {
  const statuses = args.includeRefunded
    ? TICKET_STATUSES
    : ACTIVE_ROSTER_EXPORT_STATUSES;
  const tickets: Array<Doc<'tickets'>> = [];
  for (const status of statuses) {
    const remaining = ROSTER_EXPORT_SIZE_CAP + 1 - tickets.length;
    if (remaining <= 0) break;
    const rows = await ctx.db
      .query('tickets')
      .withIndex('by_event_status', (q) =>
        q.eq('eventId', args.eventId).eq('status', status),
      )
      .take(remaining);
    tickets.push(...rows);
  }

  if (tickets.length > ROSTER_EXPORT_SIZE_CAP) {
    throwAppError(
      'EXPORT_TOO_LARGE',
      'Roster exceeds export size limit. Contact support for a chunked export.',
    );
  }

  const event = await ctx.db.get('events', args.eventId);
  const ticketTiers = event ? resolveEventTicketTiers(event) : [];
  const rows = tickets.map((ticket) =>
    rosterRowFromProjectedTicket(ticket, false, ticketTiers),
  );
  sortRosterRows(rows);

  return rows;
}

export async function recordRosterExport(
  ctx: MutationCtx,
  args: {
    adminId: Id<'users'>;
    eventId: Id<'events'>;
    organizerId: Id<'organizers'>;
    rowCount: number;
    includeRefunded: boolean;
  },
): Promise<null> {
  await insertAdminAuditLog(
    {db: ctx.db, meta: ctx.meta},
    {
      adminId: args.adminId,
      action: ADMIN_AUDIT_ACTIONS.EVENT_ROSTER_EXPORTED,
      eventId: args.eventId,
      organizerId: args.organizerId,
      source: JSON.stringify({
        rowCount: args.rowCount,
        includeRefunded: args.includeRefunded,
      }),
    },
  );
  return null;
}
