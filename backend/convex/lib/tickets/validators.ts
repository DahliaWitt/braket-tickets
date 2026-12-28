import {v} from 'convex/values';
import {pick} from 'convex-helpers';
import {systemFields} from 'convex-helpers/validators';
import {
  rosterStatusValidator,
  ticketStatusValidator,
  ticketTierIdValidator,
} from '../validators/ticketing';

/** `tickets` table columns; schema.ts builds the table from these. */
export const ticketFields = {
  /**
   * Owner of the ticket. Required for authenticated users, absent for guest
   * checkout tickets (which use guestSessionId instead). At least one of
   * userId or guestSessionId is always present.
   */
  userId: v.optional(v.id('users')),
  eventId: v.id('events'),
  /**
   * Canonical order that issued or now owns this ticket.
   */
  orderId: v.optional(v.id('ticket_orders')),
  /**
   * Guest session that owns this ticket (guest checkout flow).
   * Present only for tickets purchased without an account.
   * When a guest later creates an account, their tickets are migrated
   * by setting userId and clearing guestSessionId.
   */
  guestSessionId: v.optional(v.id('guest_sessions')),
  /**
   * Lowercased buyer email captured at guest issuance. Anchors the
   * per-email ticket cap (lib/orders/open.ts) independently of guest
   * session lifecycle — sessions are retired (credentials cleared) or
   * deleted by cleanup and re-entry hygiene, but the cap must survive. Set only for guest-issued tickets and
   * retained through guest→user migration so the cap survives conversion.
   */
  guestEmailLower: v.optional(v.string()),

  /**
   * - valid: Usable ticket.
   * - used: Already checked in.
   * - refunded: Payment refunded, ticket invalid.
   * - expired: Time limited ticket expired (rare).
   */
  status: ticketStatusValidator,
  /**
   * Id of the event ticket tier this ticket was sold under (see
   * `events.ticketTiers`). Tickets from before custom tiers carry the legacy
   * ids 'regular', 'notaflof', or 'supporter'.
   */
  tier: ticketTierIdValidator,

  qrCode: v.optional(v.string()), // Data URL or text content
  checkedInAt: v.optional(v.number()), // Timestamp
  checkedInBy: v.optional(v.id('users')), // Admin who checked in
  rosterAttendeeName: v.optional(v.string()),
  rosterAttendeeNameLower: v.optional(v.string()),
  rosterEmail: v.optional(v.nullable(v.string())),
  rosterEmailLower: v.optional(v.nullable(v.string())),
  rosterCheckedInByName: v.optional(v.nullable(v.string())),
  rosterStatus: rosterStatusValidator,
  rosterIsActive: v.optional(v.boolean()),
  rosterSortKey: v.optional(v.string()),
};

/** Raw `tickets` document, for internal functions that return it unstripped. */
export const ticketDocValidator = v.object({
  ...systemFields('tickets'),
  ...ticketFields,
});

/**
 * Ticket columns returned to clients. Lists each one on purpose: a new column
 * stays private until it is added here.
 */
export const publicTicketKeys = [
  'userId',
  'eventId',
  'orderId',
  'guestSessionId',
  'guestEmailLower',
  'status',
  'tier',
  'qrCode',
  'checkedInAt',
  'checkedInBy',
  'rosterAttendeeName',
  'rosterAttendeeNameLower',
  'rosterEmail',
  'rosterEmailLower',
  'rosterCheckedInByName',
  'rosterStatus',
  'rosterIsActive',
  'rosterSortKey',
] satisfies (keyof typeof ticketFields)[];

/** Public ticket shape, plus the guest email joined at read time. */
export const publicTicketFields = {
  ...systemFields('tickets'),
  ...pick(ticketFields, publicTicketKeys),
  guestEmail: v.optional(v.string()),
};
