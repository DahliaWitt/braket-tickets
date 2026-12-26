import {v, type Infer} from 'convex/values';
import type {
  EventTicketTier as SharedEventTicketTier,
  TicketTierInput as SharedTicketTierInput,
  TicketTierPricing as SharedTicketTierPricing,
} from '@shared/domain/ticket-tier';
import type {publicTicketTierValidator} from '@shared/contracts/public-event';
import {
  TICKET_STATUSES,
  type TicketStatus as SharedTicketStatus,
} from '@shared/domain/ticket-status';
import {
  RESALE_LISTING_STATUSES,
  type ResaleListingStatus as SharedResaleListingStatus,
} from '@shared/domain/resale-listing-status';
import {EVENT_VISIBILITY} from '@shared/domain/event-visibility';
import type {AssertEqual} from '../type_utils';

export type {
  EventTicketTier,
  TicketTierId,
  TicketTierInput,
  TicketTierPricing,
} from '@shared/domain/ticket-tier';
export type {TicketStatus} from '@shared/domain/ticket-status';
export type {ResaleListingStatus} from '@shared/domain/resale-listing-status';
export type TicketOrderKind = 'primary' | 'resale';
export type TicketOrderState = 'open' | 'completed' | 'released';
export type TicketOrderReleaseReason =
  'expired' | 'payment_failed' | 'cancelled' | 'superseded' | 'late_invalid';
export type StripeCheckoutSessionState =
  'creating' | 'active' | 'closed' | 'settled' | 'needs_review';
export type SellerRefundState = 'pending' | 'retrying' | 'completed' | 'failed';
export type CallerTrustSource = 'direct' | 'shared' | 'open_access';
export type OrderFinancialEventKind =
  | 'payment_captured'
  | 'payment_refunded'
  | 'late_payment_after_release'
  | 'dispute_opened'
  | 'dispute_closed'
  | 'dispute_funds_withdrawn'
  | 'dispute_funds_reinstated'
  | 'resale_seller_refund_queued'
  | 'resale_seller_refund_completed'
  | 'resale_seller_refund_failed';

/**
 * Id of one of an event's ticket tiers, as stored on orders and tickets.
 * Tiers are organizer-defined, so this is an opaque string. Resolve it against
 * the event with `lib/events/ticket_tiers.ts`.
 */
export const ticketTierIdValidator = v.string();

export const ticketTierPricingValidator = v.union(
  v.object({
    kind: v.literal('fixed'),
    priceCents: v.number(),
  }),
  v.object({
    kind: v.literal('range'),
    minCents: v.number(),
    maxCents: v.optional(v.number()),
    defaultCents: v.optional(v.number()),
  }),
);

/** Pricing kind of a tier, as snapshotted on an order when it opens. */
export const ticketTierPricingKindValidator = v.union(
  v.literal('fixed'),
  v.literal('range'),
);

const ticketTierDefinitionFields = {
  name: v.string(),
  description: v.optional(v.string()),
  details: v.optional(v.string()),
  pricing: ticketTierPricingValidator,
  limit: v.optional(v.number()),
  salesStopped: v.optional(v.boolean()),
  visibility: v.optional(v.literal(EVENT_VISIBILITY.PUBLIC_VIEWABLE)),
};

/** A ticket tier as stored on the event. */
export const eventTicketTierValidator = v.object({
  id: ticketTierIdValidator,
  ...ticketTierDefinitionFields,
});

/** A ticket tier as submitted by the event editor; new tiers omit `id`. */
export const ticketTierInputValidator = v.object({
  id: v.optional(ticketTierIdValidator),
  ...ticketTierDefinitionFields,
});

/** Sold and held ticket counts for one tier of an event. */
export const ticketTierCountValidator = v.object({
  soldCount: v.number(),
  heldCount: v.number(),
});

export const ticketStatusValidator = v.union(
  v.literal(TICKET_STATUSES[0]),
  v.literal(TICKET_STATUSES[1]),
  v.literal(TICKET_STATUSES[2]),
  v.literal(TICKET_STATUSES[3]),
);

const _eventTicketTierValidatorMatchesShared: AssertEqual<
  Infer<typeof eventTicketTierValidator>,
  SharedEventTicketTier
> = true;

// The public events API re-declares the tier shape in shared/contracts. A new
// tier field must be added there too, or the public endpoint's return
// validation rejects it at runtime.
const _publicTicketTierValidatorMatchesShared: AssertEqual<
  Infer<typeof publicTicketTierValidator>,
  SharedEventTicketTier
> = true;

const _ticketTierPricingKindValidatorMatchesShared: AssertEqual<
  Infer<typeof ticketTierPricingKindValidator>,
  SharedTicketTierPricing['kind']
> = true;

const _ticketTierInputValidatorMatchesShared: AssertEqual<
  Infer<typeof ticketTierInputValidator>,
  SharedTicketTierInput
> = true;

const _ticketStatusValidatorMatchesShared: AssertEqual<
  Infer<typeof ticketStatusValidator>,
  SharedTicketStatus
> = true;

export function isValidTicketStatus(
  status: SharedTicketStatus,
): status is 'valid' {
  return status === 'valid';
}

export function isUsedTicketStatus(
  status: SharedTicketStatus,
): status is 'used' {
  return status === 'used';
}

export function isRefundedTicketStatus(
  status: SharedTicketStatus,
): status is 'refunded' {
  return status === 'refunded';
}

export function isExpiredTicketStatus(
  status: SharedTicketStatus,
): status is 'expired' {
  return status === 'expired';
}

export function isActiveTicketStatus(
  status: SharedTicketStatus,
): status is 'valid' | 'used' {
  return isValidTicketStatus(status) || isUsedTicketStatus(status);
}

export const ACTIVE_TICKET_STATUSES =
  TICKET_STATUSES.filter(isActiveTicketStatus);

export function isVisibleInMyTicketsStatus(
  status: SharedTicketStatus,
): status is 'valid' | 'used' | 'refunded' {
  return !isExpiredTicketStatus(status);
}

/**
 * Denormalized roster projection status persisted on `tickets` rows and used
 * by `event_analytics` + the CSV export. Distinct from `TicketStatus` — the
 * roster flattens the `'valid' | 'used' | 'refunded' | 'expired'` source into
 * the surface-level states attendees and organizers actually see:
 *
 *   - `valid`      → ticket has not been redeemed (ticket.status === 'valid')
 *   - `checked_in` → attendee has been checked in (ticket.status === 'used')
 *   - `refunded`   → ticket refunded
 *   - `cancelled`  → order expired before completion (ticket.status === 'expired')
 *
 * Backend-only: this vocabulary is an internal reporting projection, not a
 * shared frontend contract.
 */
export const ROSTER_STATUSES = [
  'valid',
  'checked_in',
  'refunded',
  'cancelled',
] as const;
export type RosterStatus = (typeof ROSTER_STATUSES)[number];

export const rosterStatusValueValidator = v.union(
  v.literal(ROSTER_STATUSES[0]),
  v.literal(ROSTER_STATUSES[1]),
  v.literal(ROSTER_STATUSES[2]),
  v.literal(ROSTER_STATUSES[3]),
);

export const rosterStatusValidator = v.optional(rosterStatusValueValidator);

const _rosterStatusValidatorMatchesType: AssertEqual<
  Infer<typeof rosterStatusValueValidator>,
  RosterStatus
> = true;

export const resaleListingStatusValidator = v.union(
  v.literal(RESALE_LISTING_STATUSES[0]),
  v.literal(RESALE_LISTING_STATUSES[1]),
  v.literal(RESALE_LISTING_STATUSES[2]),
  v.literal(RESALE_LISTING_STATUSES[3]),
);

const _resaleListingStatusValidatorMatchesShared: AssertEqual<
  Infer<typeof resaleListingStatusValidator>,
  SharedResaleListingStatus
> = true;

export const ticketOrderKindValidator = v.union(
  v.literal('primary'),
  v.literal('resale'),
);

export const ticketOrderStateValidator = v.union(
  v.literal('open'),
  v.literal('completed'),
  v.literal('released'),
);

export const ticketOrderReleaseReasonValidator = v.union(
  v.literal('expired'),
  v.literal('payment_failed'),
  v.literal('cancelled'),
  v.literal('superseded'),
  v.literal('late_invalid'),
);

export const stripeCheckoutSessionStateValidator = v.union(
  v.literal('creating'),
  v.literal('active'),
  v.literal('closed'),
  v.literal('settled'),
  v.literal('needs_review'),
);

const _stripeCheckoutSessionStateMatchesType: AssertEqual<
  Infer<typeof stripeCheckoutSessionStateValidator>,
  StripeCheckoutSessionState
> = true;

export const UNRESOLVED_CHECKOUT_SESSION_STATES = [
  'creating',
  'active',
  'needs_review',
] as const;

/**
 * Stripe retries live webhooks for ~72h. Pre-deploy orders that carry a
 * `stripeCheckoutSessionId` without `stripeCheckoutSessionState` are treated
 * as potentially unresolved only within this window past `expiresAt`.
 */
export const LEGACY_SESSION_RECONCILE_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

export function isUnresolvedCheckoutSessionOrder(
  order: {
    stripeCheckoutSessionId?: string;
    stripeCheckoutSessionState?: StripeCheckoutSessionState;
    expiresAt: number;
  },
  now: number,
): boolean {
  if (
    order.stripeCheckoutSessionState !== undefined &&
    UNRESOLVED_CHECKOUT_SESSION_STATES.some(
      (sessionState) => sessionState === order.stripeCheckoutSessionState,
    )
  ) {
    return true;
  }
  return (
    order.stripeCheckoutSessionState === undefined &&
    order.stripeCheckoutSessionId !== undefined &&
    order.expiresAt > now - LEGACY_SESSION_RECONCILE_WINDOW_MS
  );
}

export const sellerRefundStateValidator = v.union(
  v.literal('pending'),
  v.literal('retrying'),
  v.literal('completed'),
  v.literal('failed'),
);

export const disputeStatusValidator = v.union(
  v.literal('needs_response'),
  v.literal('under_review'),
  v.literal('won'),
  v.literal('lost'),
  v.literal('withdrawn'),
);

export const callerTrustSourceValidator = v.union(
  v.literal('direct'),
  v.literal('shared'),
  v.literal('open_access'),
);

export const orderFinancialEventKindValidator = v.union(
  v.literal('payment_captured'),
  v.literal('payment_refunded'),
  v.literal('late_payment_after_release'),
  v.literal('dispute_opened'),
  v.literal('dispute_closed'),
  /**
   * Connected account was debited for a dispute (Stripe's
   * `charge.dispute.funds_withdrawn` event). `connectedAccountNetCents` is
   * negative here.
   */
  v.literal('dispute_funds_withdrawn'),
  /**
   * Dispute resolved in favor of the merchant and Stripe returned funds to
   * the connected account (`charge.dispute.funds_reinstated`).
   * `connectedAccountNetCents` is positive here.
   */
  v.literal('dispute_funds_reinstated'),
  v.literal('resale_seller_refund_queued'),
  v.literal('resale_seller_refund_completed'),
  v.literal('resale_seller_refund_failed'),
);

/**
 * Compile-time guard: the runtime validator must mirror the TS union so
 * `ctx.db.patch` / `ctx.db.insert` stay checked against the string-literal
 * type everywhere.
 */
const _orderFinancialEventKindMatchesType: AssertEqual<
  Infer<typeof orderFinancialEventKindValidator>,
  OrderFinancialEventKind
> = true;
