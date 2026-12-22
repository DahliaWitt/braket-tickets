import {internal} from '../../_generated/api';
import type {TicketTierId} from '@shared/domain/ticket-tier';
import {
  getTicketTierListName,
  resolveEventTicketTiers,
} from '../../lib/events/ticket_tiers';
import type {Doc, Id} from '../../_generated/dataModel';
import type {MutationCtx} from '../../_generated/server';
import {requireUser} from '../../lib/auth_identity';
import {getAuditRequestFields} from '../../lib/request_metadata';
import {findMatchingInQuery} from '../../lib/query_scan';
import {buildTicketRosterProjection} from '../../lib/ticket_roster_projection';
import {canEditEvent, canScanEvent} from '../../lib/access';
import {resolveAndCheckInByExternalRef} from './imported_tickets';
import {ADMIN_AUDIT_ACTIONS} from '../../lib/admin_audit_actions';
import {logger} from '../../lib/logger';
import {
  assertValidListingTransition,
  buildCancellationPatch,
  doesResaleListingLockTicket,
  isPendingResaleListingStatus,
} from '../../lib/resale_listing_transitions';
import {
  isValidTicketStatus,
  isUsedTicketStatus,
} from '../../lib/validators/ticketing';
import {EVENT_DATE_TIME_ZONE, formatEventDateTime} from '../../lib/timezone';

const platformTimeFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: EVENT_DATE_TIME_ZONE,
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
  hour12: true,
});

function formatPlatformTime(timestamp: number): string {
  return platformTimeFormatter.format(new Date(timestamp));
}

type TicketResult = {
  _id: Id<'tickets'>;
  _creationTime: number;
  userId?: Id<'users'>;
  eventId: Id<'events'>;
  guestSessionId?: Id<'guest_sessions'>;
  status: Doc<'tickets'>['status'];
  tier: TicketTierId;
  tierName: string;
  checkedInAt?: number;
  checkedInBy?: Id<'users'>;
  event?: {
    title: string;
    date: string;
    location?: string;
  };
  user?: {
    name?: string;
    email?: string;
  };
};

type GuestResult = {
  _id: Id<'guests'>;
  _creationTime: number;
  eventId: Id<'events'>;
  name: string;
  email?: string;
  type: Doc<'guests'>['type'];
  notes?: string;
  checkedInAt?: number;
  checkedInBy?: Id<'users'>;
  event?: {
    title: string;
    date: string;
    location?: string;
  };
};

type ImportedResult = {
  _id: Id<'importedTicketHolders'>;
  _creationTime: number;
  eventId: Id<'events'>;
  name: string;
  ticketTypeLabel?: string;
  sourceLabel: string;
  checkedInAt?: number;
  checkedInBy?: Id<'users'>;
  event?: {
    title: string;
    date: string;
    location?: string;
  };
};

type CheckInResult =
  | {
      success: true;
      message: string;
      ticket?: TicketResult;
      guest?: GuestResult;
      imported?: ImportedResult;
    }
  | {
      success: false;
      message: string;
      ticket?: TicketResult;
      guest?: GuestResult;
      imported?: ImportedResult;
    };

type CheckInScanSource = 'admin-ui' | 'door-scanner';

function getScanSource(isEditor: boolean): CheckInScanSource {
  return isEditor ? 'admin-ui' : 'door-scanner';
}

function failCheckIn(args: {
  message: string;
  ticket?: TicketResult;
  guest?: GuestResult;
  imported?: ImportedResult;
}): CheckInResult {
  return {
    success: false,
    message: args.message,
    ...(args.ticket ? {ticket: args.ticket} : {}),
    ...(args.guest ? {guest: args.guest} : {}),
    ...(args.imported ? {imported: args.imported} : {}),
  };
}

async function loadCheckInAuthorization(
  ctx: MutationCtx,
  args: {
    userId: Id<'users'>;
    eventId: Id<'events'>;
    missingEventLogMessage: string;
    operation: 'check-in' | 'revert';
    notFoundMessage: string;
  },
): Promise<
  | {
      success: true;
      event: Doc<'events'>;
      isEditor: boolean;
      auditSource: CheckInScanSource;
    }
  | {success: false; response: CheckInResult}
> {
  const event = await ctx.db.get('events', args.eventId);
  if (!event) {
    logger.error('ticket_check_in', args.missingEventLogMessage, {
      userId: args.userId,
      operation: args.operation,
    });
    const response =
      args.operation === 'check-in'
        ? failCheckIn({message: args.notFoundMessage})
        : {success: false as const, message: args.notFoundMessage};
    return {
      success: false,
      response,
    };
  }

  const [canScan, isEditor] = await Promise.all([
    canScanEvent(ctx, args.userId, event),
    canEditEvent(ctx, args.userId, event),
  ]);
  const auditSource = getScanSource(isEditor);
  if (!canScan) {
    const response =
      args.operation === 'check-in'
        ? failCheckIn({message: args.notFoundMessage})
        : {success: false as const, message: args.notFoundMessage};
    return {
      success: false,
      response,
    };
  }

  return {success: true, event, isEditor, auditSource};
}

/**
 * Builds the rejection response when a scanned ticket or guest belongs to a
 * different event than the one selected on the scanner.
 *
 * Security boundary: only reveal the record's actual event when the caller is
 * also authorized to scan that event (for example, another published event in
 * the same community). For another organizer's event, a draft/cancelled event
 * scanned by door staff, or an orphaned event, return the uniform not-found
 * response so callers cannot probe ticket existence across tenants.
 */
async function buildWrongEventCheckInFailure(
  ctx: MutationCtx,
  args: {
    userId: Id<'users'>;
    recordEventId: Id<'events'>;
    scannedEvent: Doc<'events'>;
    recordLabel: 'ticket' | 'guest pass';
    notFoundMessage: string;
    missingEventLogMessage: string;
  },
): Promise<CheckInResult> {
  const recordEvent = await ctx.db.get('events', args.recordEventId);
  if (!recordEvent) {
    logger.error('ticket_check_in', args.missingEventLogMessage, {
      userId: args.userId,
      operation: 'check-in',
    });
    return failCheckIn({message: args.notFoundMessage});
  }

  if (!(await canScanEvent(ctx, args.userId, recordEvent))) {
    return failCheckIn({message: args.notFoundMessage});
  }

  const formattedDate = formatEventDateTime(recordEvent);
  return failCheckIn({
    message: `Wrong event — this ${args.recordLabel} is for "${recordEvent.title}" (${formattedDate}), not "${args.scannedEvent.title}".`,
  });
}

/**
 * External ticket fallback for the scanner. Runs ONLY after native ticket/guest
 * resolution has failed to find a match. Exact-matches the raw payload against
 * importedTicketHolders.externalRef for the scanned event only and checks it in
 * via the shared imported check-in logic (same scan authorization as native
 * tickets). Returns `null` when nothing matches so the caller keeps the
 * existing invalid-ticket behavior.
 */
async function tryExternalTicketFallback(
  ctx: MutationCtx,
  args: {
    event: Doc<'events'>;
    payload: string;
    userId: Id<'users'>;
  },
): Promise<CheckInResult | null> {
  const resolution = await resolveAndCheckInByExternalRef(ctx, {
    eventId: args.event._id,
    externalRef: args.payload,
    userId: args.userId,
  });
  if (!resolution.matched) return null;

  const {result} = resolution;
  const eventShape = {
    title: args.event.title,
    date: args.event.date,
    location: args.event.location,
  };

  if (!result.success) {
    return failCheckIn({message: result.message});
  }

  const {entry, alreadyCheckedIn} = result;
  const imported: ImportedResult = {
    _id: entry._id,
    _creationTime: entry._creationTime,
    eventId: entry.eventId,
    name: entry.name,
    ...(entry.ticketTypeLabel !== undefined
      ? {ticketTypeLabel: entry.ticketTypeLabel}
      : {}),
    sourceLabel: entry.sourceLabel,
    ...(entry.checkedInAt !== undefined
      ? {checkedInAt: entry.checkedInAt}
      : {}),
    ...(entry.checkedInBy !== undefined
      ? {checkedInBy: entry.checkedInBy}
      : {}),
    event: eventShape,
  };

  if (alreadyCheckedIn) {
    return failCheckIn({
      message:
        entry.checkedInAt !== undefined
          ? `Already checked in at ${formatPlatformTime(entry.checkedInAt)}`
          : 'Already checked in',
      imported,
    });
  }

  return {
    success: true,
    message: `Checked in: ${entry.name}`,
    imported,
  };
}

export async function checkIn(
  ctx: MutationCtx,
  args: {
    ticketId?: string;
    guestId?: string;
    eventId: Id<'events'>;
  },
): Promise<CheckInResult> {
  const user = await requireUser(ctx);
  const userId = user._id;

  const defaultNotFoundMessage =
    args.guestId && !args.ticketId
      ? 'Guest ticket not found'
      : 'Ticket not found';

  // Authorize on the selected event BEFORE touching ticket, guest, or imported
  // records so unauthorized callers cannot probe IDs or barcode formats.
  const scannedAuthorization = await loadCheckInAuthorization(ctx, {
    userId,
    eventId: args.eventId,
    missingEventLogMessage: 'check-in attempted against missing selected event',
    operation: 'check-in',
    notFoundMessage: defaultNotFoundMessage,
  });
  if (!scannedAuthorization.success) return scannedAuthorization.response;

  const {event: scannedEvent, auditSource} = scannedAuthorization;

  const ticketId = args.ticketId
    ? ctx.db.normalizeId('tickets', args.ticketId)
    : null;
  const guestId = args.guestId
    ? ctx.db.normalizeId('guests', args.guestId)
    : null;

  // The raw payload for the external fallback: the scanner sends the barcode as
  // `ticketId` (its default for non-prefixed payloads), so prefer that; fall
  // back to the `guestId` raw string if that path was taken instead.
  const rawPayload = args.ticketId ?? args.guestId ?? null;

  const tryFallback = async (): Promise<CheckInResult | null> => {
    if (rawPayload === null) return null;
    return tryExternalTicketFallback(ctx, {
      event: scannedEvent,
      payload: rawPayload,
      userId,
    });
  };

  if (args.ticketId && !ticketId) {
    // A non-normalizable payload is today's "any non-prefixed string is a
    // candidate ticket id" case — try the external fallback before rejecting.
    const fallback = await tryFallback();
    if (fallback) return fallback;
    return failCheckIn({
      message: 'Invalid Ticket QR Code',
    });
  }

  if (args.guestId && !guestId) {
    const fallback = await tryFallback();
    if (fallback) return fallback;
    return failCheckIn({
      message: 'Invalid Guest QR Code',
    });
  }

  if (ticketId) {
    const ticket = await ctx.db.get('tickets', ticketId);
    if (!ticket) {
      const fallback = await tryFallback();
      if (fallback) return fallback;
      return failCheckIn({
        message: 'Ticket not found',
      });
    }

    if (ticket.eventId !== args.eventId) {
      return buildWrongEventCheckInFailure(ctx, {
        userId,
        recordEventId: ticket.eventId,
        scannedEvent,
        recordLabel: 'ticket',
        notFoundMessage: 'Ticket not found',
        missingEventLogMessage: 'orphaned ticket references missing event',
      });
    }

    const event = scannedEvent;

    if (!isValidTicketStatus(ticket.status)) {
      return failCheckIn({
        message: `Ticket is ${ticket.status}. Cannot check in.`,
        ticket: {
          _id: ticket._id,
          _creationTime: ticket._creationTime,
          userId: ticket.userId,
          eventId: ticket.eventId,
          status: ticket.status,
          tier: ticket.tier,
          tierName: getTicketTierListName(
            resolveEventTicketTiers(event),
            ticket.tier,
          ),
          checkedInAt: ticket.checkedInAt,
          checkedInBy: ticket.checkedInBy,
          event: {
            title: event.title,
            date: event.date,
            location: event.location,
          },
        },
      });
    }

    const activeResaleListing = await findMatchingInQuery(
      ctx.db
        .query('resale_listings')
        .withIndex('by_ticket', (q) => q.eq('ticketId', ticketId)),
      (listing) => doesResaleListingLockTicket(listing.status),
    );

    if (activeResaleListing) {
      if (isPendingResaleListingStatus(activeResaleListing.status)) {
        return failCheckIn({
          message:
            'RESALE IN PROGRESS — This ticket is currently being purchased by another user. ' +
            'The ticket holder has listed this ticket for resale. Do NOT allow entry.',
        });
      }

      assertValidListingTransition(activeResaleListing.status, 'cancelled');
      await ctx.db.patch(
        'resale_listings',
        activeResaleListing._id,
        buildCancellationPatch({now: Date.now()}),
      );
    }

    const checkedInAt = Date.now();
    const [freshTicket, freshEvent] = await Promise.all([
      ctx.db.get('tickets', ticketId),
      ctx.db.get('events', ticket.eventId),
    ]);
    if (!freshTicket || !isValidTicketStatus(freshTicket.status)) {
      return failCheckIn({
        message: freshTicket
          ? `Ticket status changed to ${freshTicket.status}`
          : 'Ticket not found',
      });
    }
    if (!freshEvent) {
      return failCheckIn({
        message: 'Event not found',
      });
    }

    const [, , ticketUser] = await Promise.all([
      ctx.db.patch('tickets', ticketId, {
        status: 'used',
        checkedInBy: userId,
        checkedInAt,
        ...buildTicketRosterProjection({
          ticketId,
          status: 'used',
          attendeeName: freshTicket.rosterAttendeeName ?? null,
          email: freshTicket.rosterEmail ?? null,
          checkedInByName: user?.name ?? null,
        }),
      }),
      ctx.db.patch('events', freshTicket.eventId, {
        checkedInCount: (freshEvent.checkedInCount ?? 0) + 1,
        lastCheckInAt: checkedInAt,
      }),
      freshTicket.userId
        ? ctx.db.get('users', freshTicket.userId)
        : Promise.resolve(null),
    ]);

    const auditFields = await getAuditRequestFields(ctx);
    await ctx.scheduler.runAfter(
      0,
      internal.communities.management.audit.recordCheckIn,
      {
        adminId: userId,
        action: 'ticket.check-in',
        ...auditFields,
        eventId: freshTicket.eventId,
        organizerId: freshEvent.organizerId,
        source: auditSource,
      },
    );

    return {
      success: true,
      message: `Successfully checked in: ${event.title}`,
      ticket: {
        _id: ticket._id,
        _creationTime: ticket._creationTime,
        userId: ticket.userId,
        eventId: ticket.eventId,
        status: 'used' as const,
        tier: ticket.tier,
        tierName: getTicketTierListName(
          resolveEventTicketTiers(event),
          ticket.tier,
        ),
        checkedInAt,
        checkedInBy: userId,
        event: {
          title: event.title,
          date: event.date,
          location: event.location,
        },
        user: ticketUser
          ? {
              name: ticketUser.name,
              email: ticketUser.email,
            }
          : undefined,
      },
    };
  }

  if (guestId) {
    const guest = await ctx.db.get('guests', guestId);
    if (!guest) {
      const fallback = await tryFallback();
      if (fallback) return fallback;
      return failCheckIn({
        message: 'Guest ticket not found',
      });
    }

    if (guest.eventId !== args.eventId) {
      return buildWrongEventCheckInFailure(ctx, {
        userId,
        recordEventId: guest.eventId,
        scannedEvent,
        recordLabel: 'guest pass',
        notFoundMessage: 'Guest ticket not found',
        missingEventLogMessage: 'orphaned guest references missing event',
      });
    }

    const event = scannedEvent;

    if (guest.checkedInAt) {
      return failCheckIn({
        message: `Guest already checked in at ${formatPlatformTime(guest.checkedInAt)}`,
        guest: {
          _id: guest._id,
          _creationTime: guest._creationTime,
          eventId: guest.eventId,
          name: guest.name,
          email: guest.email,
          type: guest.type,
          notes: guest.notes,
          checkedInAt: guest.checkedInAt,
          checkedInBy: guest.checkedInBy,
          event: {
            title: event.title,
            date: event.date,
            location: event.location,
          },
        },
      });
    }

    const checkedInAt = Date.now();

    await ctx.db.patch('guests', guestId, {
      checkedInBy: userId,
      checkedInAt,
    });

    const auditFields = await getAuditRequestFields(ctx);
    await ctx.scheduler.runAfter(
      0,
      internal.communities.management.audit.recordCheckIn,
      {
        adminId: userId,
        action: 'guest.check-in',
        ...auditFields,
        eventId: guest.eventId,
        organizerId: event.organizerId,
        source: auditSource,
      },
    );

    return {
      success: true,
      message: `Guest Checked In: ${guest.name}`,
      guest: {
        _id: guest._id,
        _creationTime: guest._creationTime,
        eventId: guest.eventId,
        name: guest.name,
        email: guest.email,
        type: guest.type,
        notes: guest.notes,
        checkedInAt,
        checkedInBy: userId,
        event: {
          title: event.title,
          date: event.date,
          location: event.location,
        },
      },
    };
  }

  return failCheckIn({
    message: 'No ticket or guest ID provided',
  });
}

export async function revertCheckIn(
  ctx: MutationCtx,
  args: {
    ticketId: Id<'tickets'>;
  },
): Promise<{success: boolean; message: string}> {
  const {_id: userId} = await requireUser(ctx);

  const ticket = await ctx.db.get('tickets', args.ticketId);
  if (!ticket) {
    return {success: false, message: 'Ticket not found'};
  }

  const authorization = await loadCheckInAuthorization(ctx, {
    userId,
    eventId: ticket.eventId,
    missingEventLogMessage: 'orphaned ticket references missing event',
    operation: 'revert',
    notFoundMessage: 'Ticket not found',
  });
  if (!authorization.success) return authorization.response;

  const {isEditor} = authorization;

  if (!isUsedTicketStatus(ticket.status)) {
    return {
      success: false,
      message: `Cannot revert check-in: ticket is ${ticket.status}`,
    };
  }

  const auditSource = isEditor ? 'admin-ui' : 'door-scanner';

  const [freshTicket, freshEvent] = await Promise.all([
    ctx.db.get('tickets', args.ticketId),
    ctx.db.get('events', ticket.eventId),
  ]);

  if (!freshTicket || !isUsedTicketStatus(freshTicket.status)) {
    return {
      success: false,
      message: freshTicket
        ? `Ticket status changed to ${freshTicket.status}`
        : 'Ticket not found',
    };
  }

  if (!freshEvent) {
    return {success: false, message: 'Event not found'};
  }

  await ctx.db.patch('tickets', args.ticketId, {
    status: 'valid',
    checkedInBy: undefined,
    checkedInAt: undefined,
    ...buildTicketRosterProjection({
      ticketId: args.ticketId,
      status: 'valid',
      attendeeName: freshTicket.rosterAttendeeName ?? null,
      email: freshTicket.rosterEmail ?? null,
      checkedInByName: null,
    }),
  });

  await ctx.db.patch('events', freshTicket.eventId, {
    checkedInCount: Math.max(0, (freshEvent.checkedInCount ?? 0) - 1),
  });

  const auditFields = await getAuditRequestFields(ctx);
  await ctx.scheduler.runAfter(
    0,
    internal.communities.management.audit.logAdminAccess,
    {
      adminId: userId,
      action: ADMIN_AUDIT_ACTIONS.TICKET_CHECK_IN_REVERT,
      ...auditFields,
      eventId: freshTicket.eventId,
      organizerId: freshEvent.organizerId,
      source: auditSource,
    },
  );

  return {success: true, message: 'Check-in reverted successfully'};
}
