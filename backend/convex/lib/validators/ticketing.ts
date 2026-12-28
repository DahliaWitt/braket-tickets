import {v, type Infer} from 'convex/values';
import {literals} from 'convex-helpers/validators';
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
  | 'payment_refund_failed'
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
export const ticketTierPricingKindValidator = literals('fixed', 'range');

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

export const ticketStatusValidator = literals(...TICKET_STATUSES);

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

export const rosterStatusValueValidator = literals(...ROSTER_STATUSES);

export const rosterStatusValidator = v.optional(rosterStatusValueValidator);

const _rosterStatusValidatorMatchesType: AssertEqual<
  Infer<typeof rosterStatusValueValidator>,
  RosterStatus
> = true;

export const resaleListingStatusValidator = literals(
  ...RESALE_LISTING_STATUSES,
);

const _resaleListingStatusValidatorMatchesShared: AssertEqual<
  Infer<typeof resaleListingStatusValidator>,
  SharedResaleListingStatus
> = true;

export const ticketOrderKindValidator = literals('primary', 'resale');

export const ticketOrderStateValidator = literals(
  'open',
  'completed',
  'released',
);

export const ticketOrderReleaseReasonValidator = literals(
  'expired',
  'payment_failed',
  'cancelled',
  'superseded',
  'late_invalid',
);

export const stripeCheckoutSessionStateValidator = literals(
  'creating',
  'active',
  'closed',
  'settled',
  'needs_review',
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

export const sellerRefundStateValidator = literals(
  'pending',
  'retrying',
  'completed',
  'failed',
);

export const disputeStatusValidator = literals(
  'needs_response',
  'under_review',
  'won',
  'lost',
  'withdrawn',
);

export const callerTrustSourceValidator = literals(
  'direct',
  'shared',
  'open_access',
);

export const orderFinancialEventKindValidator = literals(
  'payment_captured',
  'payment_refunded',
  /**
   * A refund already recorded as paid later failed, so the money came back.
   * Carries the same `stripeRefundId` and cancels out its `payment_refunded` row.
   */
  'payment_refund_failed',
  'late_payment_after_release',
  'dispute_opened',
  'dispute_closed',
  /**
   * Connected account was debited for a dispute (Stripe's
   * `charge.dispute.funds_withdrawn` event). `connectedAccountNetCents` is
   * negative here.
   */
  'dispute_funds_withdrawn',
  /**
   * Dispute resolved in favor of the merchant and Stripe returned funds to
   * the connected account (`charge.dispute.funds_reinstated`).
   * `connectedAccountNetCents` is positive here.
   */
  'dispute_funds_reinstated',
  'resale_seller_refund_queued',
  'resale_seller_refund_completed',
  'resale_seller_refund_failed',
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
