import {v} from 'convex/values';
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
  poster: v.optional(v.string()),
  // Temporary legacy pricing fields kept until frontend consumers migrate to `ticketTiers` (PR 4 / PR 6).
  price: v.number(),
  slidingScaleEnabled: v.optional(v.boolean()),
  slidingScaleMin: v.optional(v.number()),
  slidingScaleMax: v.optional(v.number()),
  supporterDefaultPrice: v.optional(v.number()),
  // Temporary optional during PR 3 bridge so unmigrated frontend stories/specs compile.
  ticketTiers: v.optional(v.array(eventTicketTierValidator)),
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
  lastCheckInAt: v.optional(v.union(v.number(), v.null())),
  paidOutAt: v.optional(v.number()),
};

export const eventDocValidator = v.object(eventDocFields);

const canonicalEventFields = {
  ...eventDocFields,
};

export const canonicalEventDocValidator = v.object(canonicalEventFields);

export const eventWithPosterUrlValidator = v.object({
  ...canonicalEventFields,
  posterUrl: v.union(v.string(), v.null()),
  isSoldOut: v.optional(v.boolean()),
  soldCount: v.optional(v.number()),
});

export const adminEventListItemValidator = v.object({
  ...canonicalEventFields,
  posterUrl: v.union(v.string(), v.null()),
  isSoldOut: v.optional(v.boolean()),
  soldCount: v.optional(v.number()),
  hasAnyTickets: v.optional(v.boolean()),
  hasCompletedOrders: v.optional(v.boolean()),
});

export const eventGetDetailValidator = v.object({
  ...canonicalEventFields,
  posterUrl: v.union(v.string(), v.null()),
  organizer: v.union(
    v.object({
      _id: v.id('organizers'),
      name: v.string(),
      slug: v.optional(v.string()),
      logoUrl: v.optional(v.string()),
      email: v.optional(v.string()),
      contactInfo: v.optional(v.string()),
      codeOfConduct: v.optional(v.string()),
    }),
    v.null(),
  ),
  guestCount: v.number(),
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
    soldCount: v.union(v.number(), v.null()),
    canRemove: v.boolean(),
  }),
);

export const eventEditDetailValidator = v.object({
  ...canonicalEventFields,
  posterUrl: v.union(v.string(), v.null()),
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
  emailSendLockedAt: v.optional(v.union(v.number(), v.null())),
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
  // Temporary optional during PR 3 bridge so unmigrated frontend specs compile (required again in PR 4).
  tierName: v.optional(v.string()),
  status: v.union(v.literal('completed'), v.literal('refunded')),
  createdAt: v.number(),
  tickets: v.array(
    v.object({
      id: v.id('tickets'),
      status: ticketStatusValidator,
      tier: ticketTierIdValidator,
      tierName: v.optional(v.string()),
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

export const managementSummaryValidator = v.object({
  event: canonicalEventDocValidator,
  soldCount: v.number(),
  heldCount: v.number(),
  remainingCount: v.number(),
  isSoldOut: v.boolean(),
  totalTickets: v.number(),
  // Temporary optional during PR 3 bridge so unmigrated frontend specs compile (required again in PR 4).
  tierBreakdown: v.optional(v.array(tierBreakdownObject)),
  // Temporary legacy tier aggregates kept until admin views migrate to `tierBreakdown` (PR 4).
  tierCounts: v.object({
    regular: v.number(),
    notaflof: v.number(),
    supporter: v.number(),
  }),
  revenueByTier: v.object({
    regular: v.object({
      grossCents: v.number(),
      netCents: v.number(),
      quantity: v.number(),
    }),
    notaflof: v.object({
      grossCents: v.number(),
      netCents: v.number(),
      quantity: v.number(),
    }),
    supporter: v.object({
      grossCents: v.number(),
      netCents: v.number(),
      quantity: v.number(),
    }),
  }),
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

export const ticketReminderAudienceValidator = v.object({
  segment: v.literal(TICKET_REMINDER_SEGMENT),
  recipientCount: v.number(),
  missingOrganizer: v.boolean(),
});

export const ticketReminderSendResultValidator = v.object({
  segment: v.literal(TICKET_REMINDER_SEGMENT),
  recipientCount: v.number(),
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

const legacySliderConfigValidator = v.object({
  enabled: v.boolean(),
  min: v.optional(v.number()),
  max: v.optional(v.number()),
});

export const createEventArgs = {
  title: v.string(),
  description: v.optional(v.string()),
  date: v.string(),
  endDate: v.optional(v.string()),
  location: v.optional(v.string()),
  /** Tiers to sell, in display order. Temporary optional during legacy editor bridge (PR 6). */
  ticketTiers: v.optional(v.array(ticketTierInputValidator)),
  // Temporary legacy create pricing args kept until the new event editor lands in PR 6.
  price: v.optional(v.number()),
  supporterDefaultPrice: v.optional(v.union(v.number(), v.null())),
  sliderConfig: v.optional(legacySliderConfigValidator),
  totalTickets: v.number(),
  status: eventStatusValidator,
  poster: v.optional(v.string()),
  organizerId: v.id('organizers'),
  maxTicketsPerUser: v.optional(v.number()),
  visibility: eventVisibilityValueValidator,
  announcement: v.optional(announcementOptionsValidator),
};

export const updateEventArgs = {
  id: v.id('events'),
  title: v.optional(v.string()),
  /** New description; `null` clears the stored description. */
  description: v.optional(v.union(v.string(), v.null())),
  date: v.optional(v.string()),
  /** New end instant; `null` clears the stored endDate. */
  endDate: v.optional(v.union(v.string(), v.null())),
  status: v.optional(eventStatusValidator),
  totalTickets: v.optional(v.number()),
  /**
   * Full replacement tier list. Tiers keep their `id`; tiers without one are
   * new; existing tiers left out are removed (rejected once they have tickets).
   */
  ticketTiers: v.optional(v.array(ticketTierInputValidator)),
  // Temporary legacy update pricing args kept until the new event editor lands in PR 6.
  price: v.optional(v.number()),
  supporterDefaultPrice: v.optional(v.union(v.number(), v.null())),
  slidingScaleEnabled: v.optional(v.boolean()),
  slidingScaleMin: v.optional(v.number()),
  slidingScaleMax: v.optional(v.number()),
  sliderConfig: v.optional(legacySliderConfigValidator),
  /** New location; `null` clears the stored location. */
  location: v.optional(v.union(v.string(), v.null())),
  poster: v.optional(v.string()),
  organizerId: v.optional(v.id('organizers')),
  ticketSalesStatus: ticketSalesStatusValidator,
  /** New max tickets per user; `null` clears the stored value. */
  maxTicketsPerUser: v.optional(v.union(v.number(), v.null())),
  announcement: v.optional(announcementOptionsValidator),
  resaleEnabled: v.optional(v.boolean()),
  resaleFeePct: v.optional(v.number()),
  visibility: eventVisibilityValidator,
};
