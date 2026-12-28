import {v} from 'convex/values';
import {literals} from 'convex-helpers/validators';
import {
  eventStatusValidator,
  eventVisibilityValueValidator,
  eventVisibilityValidator,
  ticketSalesStatusValidator,
} from '../../lib/validators/events';
import {
  eventTicketTierValidator,
  ticketStatusValidator,
  ticketTierIdValidator,
  ticketTierInputValidator,
} from '../../lib/validators/ticketing';
import {guestTypeValidator} from '../../lib/validators/guests';
import {resaleListingFields} from '../../lib/resale/validators';
export {publicEventCardValidator} from '@shared/contracts/public-event';

/**
 * Event as returned to clients: the stored document with its pricing exposed
 * as resolved `ticketTiers` (see `toEventDocShape`), never the raw legacy
 * pricing columns.
 */
export const eventDocFields = {
  _id: v.id('events'),
  _creationTime: v.number(),
  title: v.string(),
  description: v.optional(v.string()),
  date: v.string(),
  endDate: v.optional(v.string()),
  location: v.optional(v.string()),
  poster: v.optional(v.id('_storage')),
  ticketTiers: v.array(eventTicketTierValidator),
  totalTickets: v.number(),
  maxTicketsPerUser: v.optional(v.number()),
  organizerId: v.id('organizers'),
  ticketSalesStatus: ticketSalesStatusValidator,
  status: eventStatusValidator,
  resaleEnabled: v.optional(v.boolean()),
  resaleFeePct: v.optional(v.number()),
  visibility: eventVisibilityValueValidator,
  inventoryId: v.optional(v.id('event_inventory')),
  checkedInCount: v.optional(v.number()),
  lastCheckInAt: v.optional(v.nullable(v.number())),
};

export const eventDocValidator = v.object(eventDocFields);

const canonicalEventFields = {
  ...eventDocFields,
};

export const canonicalEventDocValidator = v.object(canonicalEventFields);

export const eventWithPosterUrlValidator = v.object({
  ...canonicalEventFields,
  posterUrl: v.nullable(v.string()),
  isSoldOut: v.optional(v.boolean()),
});

export const adminEventListItemValidator = v.object({
  ...canonicalEventFields,
  posterUrl: v.nullable(v.string()),
  isSoldOut: v.optional(v.boolean()),
  soldCount: v.optional(v.number()),
  hasAnyTickets: v.optional(v.boolean()),
  hasCompletedOrders: v.optional(v.boolean()),
});

export const eventGetDetailValidator = v.object({
  ...canonicalEventFields,
  posterUrl: v.nullable(v.string()),
  organizer: v.nullable(
    v.object({
      _id: v.id('organizers'),
      name: v.string(),
      slug: v.optional(v.string()),
      logoUrl: v.optional(v.string()),
      email: v.optional(v.string()),
      contactInfo: v.optional(v.string()),
      codeOfConduct: v.optional(v.string()),
    }),
  ),
  organizerPaymentReady: v.boolean(),
  isPlatformOrganizer: v.boolean(),
});

/**
 * Per-tier sales shown in the event editor, keyed by tier id, one entry per
 * tier on the event. Organizer-only and advisory; the tier-list mutation
 * decides.
 *
 * - `soldCount`: the tier's sold count from `event_inventory.tierCounts`
 *   (defined on `calculateTicketTierCounts`), or `null` while the event's
 *   per-tier counts are not built yet (an event that sold before per-tier
 *   counting, before its backfill or first tier edit). Read `null` as
 *   "unknown", not as zero.
 * - `canRemove`: no ticket and no open checkout references the tier, so a
 *   save may leave it out. `false` whenever `soldCount` is `null`. It says
 *   nothing about the tier being the last one: a save may replace the only
 *   tier, as long as the submitted list still has at least one.
 */
export const ticketTierStatsValidator = v.record(
  ticketTierIdValidator,
  v.object({
    soldCount: v.nullable(v.number()),
    canRemove: v.boolean(),
  }),
);

export const eventEditDetailValidator = v.object({
  ...canonicalEventFields,
  posterUrl: v.nullable(v.string()),
  organizerPaymentReady: v.boolean(),
  isPlatformOrganizer: v.boolean(),
  ticketTierStats: ticketTierStatsValidator,
});

export const guestFields = {
  _id: v.id('guests'),
  _creationTime: v.number(),
  eventId: v.id('events'),
  name: v.string(),
  email: v.optional(v.string()),
  type: guestTypeValidator,
  notes: v.optional(v.string()),
  emailedAt: v.optional(v.number()),
  emailSendLockedAt: v.optional(v.nullable(v.number())),
  checkedInAt: v.optional(v.number()),
  checkedInBy: v.optional(v.id('users')),
};

export const guestValidator = v.object(guestFields);

const revenueObject = v.object({
  grossCents: v.number(),
  processingFeeCents: v.number(),
  platformFeeCents: v.number(),
  refundedCents: v.number(),
  lostProcessingFeeCents: v.number(),
  netCents: v.number(),
});

/**
 * Sales for one ticket tier. One row per tier on the event, in tier order,
 * followed by any tier that still has tickets but is no longer on the event.
 */
const tierBreakdownObject = v.object({
  tierId: ticketTierIdValidator,
  name: v.string(),
  /** The tier's own ticket limit, when it has one. */
  limit: v.optional(v.number()),
  /** Active (valid or used) tickets in this tier. */
  ticketCount: v.number(),
  grossCents: v.number(),
  netCents: v.number(),
  /** Tickets recognized as revenue (excludes refunded). */
  quantity: v.number(),
});

const checkInStatsObject = v.object({
  checkedIn: v.number(),
  checkInRate: v.number(),
  buckets: v.array(
    v.object({
      time: v.number(),
      count: v.number(),
    }),
  ),
});

const purchaseObject = v.object({
  id: v.id('ticket_orders'),
  userId: v.optional(v.id('users')),
  userName: v.string(),
  userEmail: v.optional(v.string()),
  quantity: v.number(),
  amount: v.number(),
  refundedAmountCents: v.optional(v.number()),
  tier: ticketTierIdValidator,
  tierName: v.string(),
  status: literals('completed', 'refunded'),
  createdAt: v.number(),
  tickets: v.array(
    v.object({
      id: v.id('tickets'),
      status: ticketStatusValidator,
      /** Set while a refund for this ticket is unpaid. */
      refundState: v.optional(literals('pending', 'failed')),
      tier: ticketTierIdValidator,
      tierName: v.string(),
    }),
  ),
});

/**
 * Imported (external) ticket-holder counts for the management summary. These
 * are NEW, SEPARATE fields — they never move a sales/financial number.
 * `total` = all imported entries for the event; `checkedIn` = those with a
 * check-in timestamp; `bySource` = per-source breakdown (RA, External, ...).
 * Native sales metrics (soldCount, tierCounts, revenue, sell-through) remain
 * computed over native purchases ONLY.
 */
const importedSummaryObject = v.object({
  total: v.number(),
  checkedIn: v.number(),
  bySource: v.array(
    v.object({
      sourceLabel: v.string(),
      total: v.number(),
      checkedIn: v.number(),
    }),
  ),
});

export const tierPricingStatsValidator = v.array(
  v.object({
    tier: ticketTierIdValidator,
    tierName: v.string(),
    count: v.number(),
    min: v.number(),
    max: v.number(),
    mean: v.number(),
    median: v.number(),
    mode: v.array(v.number()),
  }),
);

export const managementSummaryValidator = v.object({
  event: v.object({
    ...canonicalEventFields,
    paidOutAt: v.optional(v.number()),
  }),
  soldCount: v.number(),
  heldCount: v.number(),
  remainingCount: v.number(),
  isSoldOut: v.boolean(),
  totalTickets: v.number(),
  tierBreakdown: v.array(tierBreakdownObject),
  tierPricingStats: tierPricingStatsValidator,
  revenue: revenueObject,
  salesByDay: v.array(
    v.object({
      date: v.string(),
      quantity: v.number(),
    }),
  ),
  checkInStats: checkInStatsObject,
  imported: importedSummaryObject,
});

export const managementPurchasesValidator = v.object({
  event: canonicalEventDocValidator,
  purchases: v.array(purchaseObject),
});

export const managementResaleValidator = v.object({
  event: canonicalEventDocValidator,
  resaleMetrics: v.object({
    totalListings: v.number(),
    activeListings: v.number(),
    pendingListings: v.number(),
    completedResales: v.number(),
    cancelledListings: v.number(),
    totalRefundedToSellersCents: v.number(),
    totalResaleFeesCents: v.number(),
    totalLostProcessingFeesCents: v.number(),
    notificationSubscribers: v.number(),
  }),
  resaleListings: v.array(
    v.object({
      ...resaleListingFields,
      sellerName: v.string(),
      sellerEmail: v.optional(v.string()),
      buyerName: v.optional(v.string()),
    }),
  ),
});

export const TICKET_REMINDER_SEGMENT = 'approved_no_ticket' as const;

/** `partial`: finished, but an error kept some people from being emailed. */
export const ticketReminderStatusValidator = literals(
  'sending',
  'sent',
  'partial',
);

export const ticketReminderAudienceValidator = v.object({
  segment: v.literal(TICKET_REMINDER_SEGMENT),
  /** Everyone who qualifies right now. */
  recipientCount: v.number(),
  /** Those who have not had the latest reminder. 0 unless it is `partial`. */
  missedCount: v.number(),
  missingOrganizer: v.boolean(),
});

export const ticketReminderAudiencePageValidator = v.object({
  emails: v.array(v.string()),
  missedEmails: v.array(v.string()),
  isDone: v.boolean(),
  continueCursor: v.string(),
});

export const ticketReminderSendResultValidator = v.object({
  segment: v.literal(TICKET_REMINDER_SEGMENT),
  /** `duplicate`: this admin already sent this subject in the last 24 hours. */
  outcome: literals('started', 'duplicate'),
});

export const latestTicketReminderValidator = v.object({
  _id: v.id('ticketReminderSends'),
  subject: v.string(),
  status: ticketReminderStatusValidator,
  /** People emailed so far. */
  recipientCount: v.number(),
  sentAt: v.number(),
});

/** One step of a send's walk through the approved applications. */
export const ticketReminderPageJobValidator = v.object({
  sendId: v.id('ticketReminderSends'),
  /** The admin who started or retried the send, for the audit log. */
  actorId: v.id('users'),
  /** People this send had already emailed when they did. */
  emailedBefore: v.number(),
  cursor: v.union(v.string(), v.null()),
});

export const announcementOptionsValidator = v.union(
  v.object({
    mode: v.literal('skip'),
  }),
  v.object({
    mode: v.literal('now'),
  }),
  v.object({
    mode: v.literal('scheduled'),
    scheduledFor: v.number(),
  }),
);

export const createEventArgs = {
  title: v.string(),
  description: v.optional(v.string()),
  date: v.string(),
  endDate: v.optional(v.string()),
  location: v.optional(v.string()),
  /** Tiers to sell, in display order. At least one is required. */
  ticketTiers: v.array(ticketTierInputValidator),
  totalTickets: v.number(),
  status: eventStatusValidator,
  poster: v.optional(v.id('_storage')),
  organizerId: v.id('organizers'),
  maxTicketsPerUser: v.optional(v.number()),
  visibility: eventVisibilityValueValidator,
  announcement: v.optional(announcementOptionsValidator),
};

export const updateEventArgs = {
  id: v.id('events'),
  title: v.optional(v.string()),
  /** New description; `null` clears the stored description. */
  description: v.optional(v.nullable(v.string())),
  date: v.optional(v.string()),
  /** New end instant; `null` clears the stored endDate. */
  endDate: v.optional(v.nullable(v.string())),
  status: v.optional(eventStatusValidator),
  totalTickets: v.optional(v.number()),
  /**
   * Full replacement tier list. Tiers keep their `id`; tiers without one are
   * new; existing tiers left out are removed (rejected once they have tickets).
   */
  ticketTiers: v.optional(v.array(ticketTierInputValidator)),
  /** New location; `null` clears the stored location. */
  location: v.optional(v.nullable(v.string())),
  poster: v.optional(v.id('_storage')),
  organizerId: v.optional(v.id('organizers')),
  ticketSalesStatus: ticketSalesStatusValidator,
  /** New max tickets per user; `null` clears the stored value. */
  maxTicketsPerUser: v.optional(v.nullable(v.number())),
  announcement: v.optional(announcementOptionsValidator),
  resaleEnabled: v.optional(v.boolean()),
  resaleFeePct: v.optional(v.number()),
  visibility: eventVisibilityValidator,
};
