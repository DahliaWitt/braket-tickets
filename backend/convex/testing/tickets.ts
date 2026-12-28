import {v} from 'convex/values';
import type {Id} from '../_generated/dataModel';
import type {MutationCtx} from '../_generated/server';
import {buildTicketRosterProjection} from '../lib/ticket_roster_projection';
import {
  callerTrustSourceValidator,
  ticketStatusValidator,
  ticketTierIdValidator,
} from '../lib/validators/ticketing';
import type {TicketTierId} from '@shared/domain/ticket-tier';
import type {TicketStatus} from '@shared/domain/ticket-status';
import {testingMutation} from './wrappers';
import {insertSeedOrder} from './orders';
import {incrementEventCheckInCount} from '../lib/events/check_in_counter';
import {withTicketTierCountDelta} from '../lib/orders/inventory';

interface InsertSeedTicketArgs {
  userId?: Id<'users'>;
  eventId: Id<'events'>;
  orderId?: Id<'ticket_orders'>;
  status: TicketStatus;
  tier: TicketTierId;
  guestSessionId?: Id<'guest_sessions'>;
  checkedInAt?: number;
  checkedInBy?: Id<'users'>;
  /**
   * Leaves sold and check-in counts alone. Only for tests that seed thousands
   * of tickets and never read those counts.
   */
  skipCounts?: boolean;
}

/* eslint-disable no-raw-db-mutations/no-raw-db-mutation -- Test seed helper:
 * creates ticket fixtures and derived inventory/roster projections in one place. */
export async function insertSeedTicket(
  ctx: MutationCtx,
  args: InsertSeedTicketArgs,
): Promise<Id<'tickets'>> {
  // Mirror production issuance: guest tickets are anchored by the buyer
  // email so the per-email ticket cap survives session deletion.
  const guestSession = args.guestSessionId
    ? await ctx.db.get('guest_sessions', args.guestSessionId)
    : null;
  const ticketId = await ctx.db.insert('tickets', {
    userId: args.userId,
    eventId: args.eventId,
    orderId: args.orderId,
    status: args.status,
    tier: args.tier,
    guestSessionId: args.guestSessionId,
    ...(guestSession
      ? {guestEmailLower: guestSession.email.toLowerCase()}
      : {}),
    qrCode: `demo-qr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    checkedInAt: args.checkedInAt,
    checkedInBy: args.checkedInBy,
  });

  if (!args.skipCounts && (args.status === 'valid' || args.status === 'used')) {
    const event = await ctx.db.get('events', args.eventId);
    if (event) {
      if (args.checkedInAt !== undefined) {
        await incrementEventCheckInCount(ctx, args.eventId);
      }
      if (event.inventoryId) {
        const inventory = await ctx.db.get(
          'event_inventory',
          event.inventoryId,
        );
        if (inventory && inventory.eventId === args.eventId) {
          await ctx.db.patch('event_inventory', inventory._id, {
            soldCount: inventory.soldCount + 1,
            tierCounts: withTicketTierCountDelta(inventory, args.tier, {
              sold: 1,
            }),
          });
        }
      }
    }
  }

  const ticket = await ctx.db.get('tickets', ticketId);
  if (ticket) {
    const [user, guestSession, checkedInByUser] = await Promise.all([
      ticket.userId
        ? ctx.db.get('users', ticket.userId)
        : Promise.resolve(null),
      ticket.guestSessionId
        ? ctx.db.get('guest_sessions', ticket.guestSessionId)
        : Promise.resolve(null),
      ticket.checkedInBy
        ? ctx.db.get('users', ticket.checkedInBy)
        : Promise.resolve(null),
    ]);

    await ctx.db.patch(
      'tickets',
      ticketId,
      buildTicketRosterProjection({
        ticketId,
        status: ticket.status,
        attendeeName: user?.name ?? guestSession?.email ?? null,
        email: user?.email ?? guestSession?.email ?? null,
        checkedInByName: checkedInByUser?.name ?? null,
      }),
    );
  }

  return ticketId;
}
/* eslint-enable no-raw-db-mutations/no-raw-db-mutation */

/**
 * Seeds a ticket for a user and event.
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const seedTicket = testingMutation({
  args: {
    userId: v.id('users'),
    eventId: v.id('events'),
    orderId: v.optional(v.id('ticket_orders')),
    status: ticketStatusValidator,
    tier: ticketTierIdValidator,
    guestSessionId: v.optional(v.id('guest_sessions')),
    trustSource: v.optional(callerTrustSourceValidator),
    trustViaOrganizerId: v.optional(v.id('organizers')),
    checkedInAt: v.optional(v.number()),
  },
  returns: v.id('tickets'),
  handler: async (ctx, args) => {
    let orderId = args.orderId;

    // Auto-create an order when none is provided so callers that only care
    // about the ticket itself do not have to create one manually.
    if (!orderId) {
      if (!args.trustSource) {
        throw new Error(
          'Test seed error: seedTicket auto-create requires explicit trustSource',
        );
      }

      const result = await insertSeedOrder(ctx, {
        userId: args.userId,
        eventId: args.eventId,
        amount: 0,
        quantity: 1,
        status: 'completed',
        tier: args.tier,
        guestSessionId: args.guestSessionId,
        trustSource: args.trustSource,
        trustViaOrganizerId: args.trustViaOrganizerId,
      });
      orderId = result.orderId;
    }

    return insertSeedTicket(ctx, {
      userId: args.userId,
      eventId: args.eventId,
      orderId,
      status: args.status,
      tier: args.tier,
      guestSessionId: args.guestSessionId,
      checkedInAt: args.checkedInAt,
    });
  },
});

/**
 * Sets a ticket's status and keeps its roster projection in step. It does
 * not touch `event_inventory`: production refunds also lower `soldCount`,
 * so do not use it for tests that depend on sold-out or inventory math.
 * Use it to simulate a ticket being refunded or restored outside the path
 * under test.
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const setTicketStatus = testingMutation({
  args: {
    ticketId: v.id('tickets'),
    status: ticketStatusValidator,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const ticket = await ctx.db.get('tickets', args.ticketId);
    if (!ticket) throw new Error('Ticket not found');
    // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Test seed helper: simulate a ticket status change outside the flow under test.
    await ctx.db.patch('tickets', args.ticketId, {
      status: args.status,
      ...buildTicketRosterProjection({
        ticketId: args.ticketId,
        status: args.status,
        attendeeName: ticket.rosterAttendeeName ?? null,
        email: ticket.rosterEmail ?? null,
        checkedInByName: ticket.rosterCheckedInByName ?? null,
      }),
    });
    return null;
  },
});

export const seedGuestTicketWithoutOrder = testingMutation({
  args: {
    eventId: v.id('events'),
    guestSessionId: v.id('guest_sessions'),
  },
  returns: v.id('tickets'),
  handler: async (ctx, args) =>
    insertSeedTicket(ctx, {...args, status: 'valid', tier: 'regular'}),
});

/**
 * Deletes a ticket row, so a test can pass a well-formed ID that no longer
 * exists. No production mutation deletes tickets.
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const deleteTicketLeavingReferences = testingMutation({
  args: {ticketId: v.id('tickets')},
  returns: v.null(),
  handler: async ({db}, {ticketId}) => {
    // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Missing-row state: no production mutation deletes tickets
    await db.delete('tickets', ticketId);
    return null;
  },
});
