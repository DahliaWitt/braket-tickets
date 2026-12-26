import {
  computed,
  effect,
  inject,
  Injectable,
  linkedSignal,
  signal,
  untracked,
  type Signal,
} from '@angular/core';
import {AuthService} from '@/core/services/auth.service';
import {type EventDetail} from '@/core/models/event.types';
import {type LatestPaidOrder} from '@/features/tickets/services/payment.service';
import {
  getTicketTierAmountError,
  getTicketTierMaxCents,
  getTicketTierMinCents,
  getTicketTierStartingCents,
  MIN_STRIPE_CHARGE_CENTS,
  type EventTicketTier,
  type TicketTierId,
} from '@shared/domain/ticket-tier';

/**
 * Availability from the server. The server already counts the buyer's own
 * open orders on the event as released (their next checkout releases them),
 * so a hold the buyer left behind never blocks them and the store uses these
 * values as they are.
 */
interface CheckoutSources {
  event: Signal<EventDetail | null>;
  remainingTickets: Signal<number | null>;
  userTicketCount: Signal<number>;
  resaleEnabled: Signal<boolean>;
  resaleAvailable: Signal<number>;
  isSoldOut: Signal<boolean>;
  /** Tiers that reached their own limit, from the availability query. */
  soldOutTierIds: Signal<readonly TicketTierId[]>;
  /**
   * Tickets left in each limited, on-sale tier, capped at the per-person
   * maximum, from the availability query. Unlimited tiers have no entry.
   */
  tierRemaining: Signal<Readonly<Record<TicketTierId, number>>>;
  /**
   * Tiers with at least one listed resale ticket, or `null` (or absent) when
   * the availability query does not say. Resale only matches a buyer to a
   * listing of the tier they picked, so tiers outside this list cannot be
   * bought on resale.
   */
  resaleTierIds?: Signal<readonly TicketTierId[] | null>;
  /**
   * Vetted-only tiers this buyer may not buy, from the availability query, or
   * `null` while it has not loaded. Absent: none.
   */
  lockedTierIds?: Signal<readonly TicketTierId[] | null>;
  /**
   * Caller's newest completed paid order with active tickets on this event.
   */
  latestPaidOrder?: Signal<LatestPaidOrder | null>;
}

export type CheckoutPaymentStatus =
  'idle' | 'processing' | 'checking' | 'unconfirmed' | 'success' | 'error';

/**
 * One attempt to create a checkout session. Hand it back to
 * {@link CheckoutStore.setActiveCheckoutSession} and
 * {@link CheckoutStore.endSessionCreation} so a result that arrives after the
 * checkout closed, or after a newer attempt started, is not applied.
 */
export interface SessionCreation {
  readonly id: number;
  readonly eventId: string | null;
  /** Guest session token captured when opening a guest session, or `null`. */
  readonly guestSessionToken: string | null;
  /** What this attempt submits, or `null` when no tier is selected. */
  readonly commitment: CheckoutCommitment | null;
}

/**
 * One free-claim attempt. Hand it back to
 * {@link CheckoutStore.isCurrentFreeClaim} before applying its result, so a
 * claim that finishes after the buyer closed checkout does not change the
 * checkout they opened since.
 */
export interface FreeClaim {
  readonly id: number;
  readonly commitment: CheckoutCommitment;
}

/**
 * What the buyer committed to when checkout started. While a checkout is
 * open, the store shows and acts on this instead of the live event: the
 * server charges the amount the order was opened with, so organizer edits
 * and inventory changes only apply to later checkouts.
 */
export interface CheckoutCommitment {
  /** The tier as it was when checkout started. */
  readonly tier: EventTicketTier;
  readonly unitAmount: number;
  readonly quantity: number;
  readonly isResale: boolean;
  /** Quantity limit at that moment, so later availability cannot change the notice. */
  readonly maxTickets: number;
  /** Whether the tier's own limit, not the per-person maximum, set {@link maxTickets}. */
  readonly limitedByTier: boolean;
}

const NO_TIERS: readonly EventTicketTier[] = [];

function formatDollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

const NO_TIER_IDS: ReadonlySet<TicketTierId> = new Set();
const NO_CREATIONS: ReadonlySet<number> = new Set();

/**
 * One pick of a tier, by the buyer or for them. Each pick is a new object, so
 * picking the same tier again is a new pick.
 */
interface TierPick {
  readonly tierId: TicketTierId;
}

/**
 * The buyer's pick, or none. `lockedOut` is set while the picked tier is
 * vetted-only for them: nothing is selected then, so checkout can say why
 * instead of moving them to another price.
 */
interface TierSelection {
  readonly pick: TierPick | null;
  readonly lockedOut: boolean;
}

function newSelection(tierId: TicketTierId | null): TierSelection {
  return {pick: tierId === null ? null : {tierId}, lockedOut: false};
}

function firstAvailableTierId(
  tiers: readonly EventTicketTier[],
  unavailable: ReadonlySet<TicketTierId>,
): TicketTierId | null {
  return tiers.find((tier) => !unavailable.has(tier.id))?.id ?? null;
}

@Injectable()
export class CheckoutStore {
  private readonly auth = inject(AuthService);
  private readonly sources = signal<CheckoutSources | null>(null);

  readonly paymentStatus = signal<CheckoutPaymentStatus>('idle');
  readonly paymentErrorMessage = signal<string | null>(null);
  private readonly priorPaidOrderOverride = signal<LatestPaidOrder | null>(
    null,
  );
  readonly latestPaidOrder = computed<LatestPaidOrder | null>(() => {
    const live = this.sources()?.latestPaidOrder?.() ?? null;
    const override = this.priorPaidOrderOverride();
    if (!live) return override;
    if (!override) return live;
    return override.completedAt >= live.completedAt ? override : live;
  });
  /**
   * Tickets the buyer asked for. Brought down to {@link maxTickets} when that
   * drops (another tier picked, or availability changed) unless the selection
   * is pinned: other buyers, or this purchase once it completes, can be what
   * lowers it, and the charged total must not drift from what was submitted.
   */
  readonly ticketQuantity = linkedSignal<
    {max: number; pinned: boolean},
    number
  >({
    source: () => ({max: this.maxTickets(), pinned: this.selectionPinned()}),
    computation: ({max, pinned}, previous) => {
      const current = previous?.value ?? 1;
      return pinned ? current : Math.max(1, Math.min(current, max));
    },
  });
  // A rejection rules out the submitted quantity and larger orders in this
  // checkout. It says nothing about how many tickets a smaller order can get.
  private readonly guestRetryLimit = signal<number | null>(null);
  readonly guestQuantityReduced = computed(
    () => this.guestRetryLimit() !== null,
  );
  readonly guestEmail = signal<string | null>(null);
  readonly guestSessionToken = signal<string | null>(null);
  /**
   * The newest guest session token, kept after checkout closes. The page
   * passes it to the availability query so the server counts that session's
   * open orders as the buyer's own. Entering another email replaces it, so
   * another guest's hold is never counted.
   */
  readonly holdOwnerGuestToken = signal<string | null>(null);
  /**
   * The guest email request of the current sidebar opening, or `null`.
   * Closing or resetting checkout drops it, so a late answer cannot apply to
   * a later opening and the next opening can submit again.
   */
  private readonly guestEmailRequest = signal<number | null>(null);
  private lastGuestEmailRequestId = 0;
  readonly guestEmailSubmitting = computed(
    () => this.guestEmailRequest() !== null,
  );
  /** The free claim of the current checkout, dropped when checkout ends. */
  private activeFreeClaimId: number | null = null;
  private lastFreeClaimId = 0;
  readonly activeOrderId = signal<string | null>(null);
  readonly activeCheckoutSessionId = signal<string | null>(null);
  readonly activeConnectedAccountId = signal<string | null>(null);
  /** Guest session token of the active Stripe session (null for signed-in orders). */
  readonly activeSessionGuestToken = signal<string | null>(null);
  /**
   * Ids of the in-flight checkout-session creations (order open + Stripe
   * session round trip). The priced selection must lock the instant creation
   * begins — not only once the session id lands — otherwise the buyer can
   * change quantity/tier/amount mid-flight and the displayed "Total Due"
   * diverges from what Stripe actually charges.
   *
   * A set of ids (not a boolean or a counter) so a stale creation's
   * {@link endSessionCreation} cannot release the lock a newer, still
   * in-flight creation is holding (e.g. a remount via stripeResetKey while the
   * previous fetch is pending), and so closing checkout can drop every
   * creation at once without a late one landing afterwards.
   */
  private readonly inFlightCreations =
    signal<ReadonlySet<number>>(NO_CREATIONS);
  private lastCreationId = 0;
  readonly sessionCreationInFlight = computed(
    () => this.inFlightCreations().size > 0,
  );
  readonly stripeResetKey = signal<number>(0);
  readonly guestTermsAccepted = signal<boolean>(false);

  /**
   * Set from the moment a paid session starts being created, or a free claim
   * starts, until that checkout ends (closed, retried, reset, or session
   * creation failed). See {@link CheckoutCommitment}.
   */
  private readonly commitment = signal<CheckoutCommitment | null>(null);

  readonly event = computed(() => this.sources()?.event() ?? null);

  /** Whether primary tickets are gone for this buyer, from the server. */
  readonly isSoldOut = computed(() => this.sources()?.isSoldOut() ?? false);

  /** Listed resale tickets, counting one the buyer's own order has pending. */
  readonly resaleAvailable = computed(
    () => this.sources()?.resaleAvailable() ?? 0,
  );

  private readonly remainingTickets = computed(
    () => this.sources()?.remainingTickets() ?? null,
  );

  private readonly noTierRemaining: Readonly<Record<TicketTierId, number>> = {};
  private readonly tierRemaining = computed<
    Readonly<Record<TicketTierId, number>>
  >(() => this.sources()?.tierRemaining() ?? this.noTierRemaining);

  private readonly liveIsResalePurchase = computed(() => {
    if (
      !this.isSoldOut() ||
      !(this.sources()?.resaleEnabled() ?? false) ||
      this.resaleAvailable() <= 0
    ) {
      return false;
    }
    const listedTiers = this.sources()?.resaleTierIds?.() ?? null;
    return listedTiers === null || listedTiers.length > 0;
  });
  /**
   * Primary stock reopening during a resale checkout must not turn it back
   * into a primary purchase: Stripe charges for the one resale ticket.
   */
  readonly isResalePurchase = computed(
    () => this.commitment()?.isResale ?? this.liveIsResalePurchase(),
  );
  readonly checkoutQuantity = computed(
    () =>
      this.commitment()?.quantity ??
      (this.isResalePurchase() ? 1 : this.ticketQuantity()),
  );
  readonly checkoutLocked = computed(
    () =>
      this.activeCheckoutSessionId() !== null || this.sessionCreationInFlight(),
  );

  /** The event's tiers in display order. */
  readonly ticketTiers = computed(() => this.event()?.ticketTiers ?? NO_TIERS);

  /**
   * Tiers the buyer cannot pick because they reached their own limit. A resale
   * purchase ignores this: resale only opens once primary stock is gone, and
   * each listing is matched to the buyer by tier, so an exhausted tier is
   * exactly what resale sells. Instead, resale marks the tiers with no listed
   * ticket, when the availability query says which those are.
   */
  readonly soldOutTierIds = computed<ReadonlySet<TicketTierId>>(() => {
    if (this.isResalePurchase()) {
      return this.exceptCommittedTier(this.tiersWithoutResale());
    }
    return this.exceptCommittedTier(this.sources()?.soldOutTierIds() ?? []);
  });

  /** Tiers with no listed resale ticket; none when that is unknown. */
  private tiersWithoutResale(): TicketTierId[] {
    const listed = this.sources()?.resaleTierIds?.() ?? null;
    if (listed === null) return [];
    const withResale = new Set(listed);
    return this.ticketTiers()
      .map((tier) => tier.id)
      .filter((id) => !withResale.has(id));
  }

  /**
   * Tiers whose sales the organizer stopped. They stay listed so buyers see
   * why the tier is missing, but cannot be picked. Resale ignores this like it
   * ignores sell-outs: it sells tickets that already exist.
   */
  readonly salesStoppedTierIds = computed<ReadonlySet<TicketTierId>>(() =>
    this.isResalePurchase()
      ? NO_TIER_IDS
      : this.exceptCommittedTier(
          this.ticketTiers()
            .filter((tier) => tier.salesStopped === true)
            .map((tier) => tier.id),
        ),
  );

  /**
   * Leaves out the tier of an open checkout. Other buyers, or this purchase
   * once it completes, can sell the tier out, and an open checkout still
   * completes after sales stop, so
   * the buyer's tier must not read as unavailable mid-checkout.
   */
  private exceptCommittedTier(ids: Iterable<TicketTierId>): Set<TicketTierId> {
    const set = new Set(ids);
    const committed = this.commitment();
    if (committed) set.delete(committed.tier.id);
    return set;
  }

  /**
   * Vetted-only tiers this buyer may not buy, or `null` until availability
   * loads. Leaves out the tier of an open checkout: the server decides whether
   * an order it already opened completes.
   */
  private readonly knownLockedTierIds =
    computed<ReadonlySet<TicketTierId> | null>(() => {
      const locked = this.sources()?.lockedTierIds?.();
      return locked === null ? null : this.exceptCommittedTier(locked ?? []);
    });

  /** Tiers shown locked: the buyer cannot pick them until they are vetted. */
  readonly lockedTierIds = computed<ReadonlySet<TicketTierId>>(
    () => this.knownLockedTierIds() ?? NO_TIER_IDS,
  );

  /** Tiers the buyer cannot pick right now: sold out, stopped, or locked. */
  private readonly unavailableTierIds = computed<ReadonlySet<TicketTierId>>(
    () =>
      new Set([
        ...this.soldOutTierIds(),
        ...this.salesStoppedTierIds(),
        ...this.lockedTierIds(),
      ]),
  );

  /**
   * While a session is being created or is active, or a claim/payment is
   * processing or has finished, the selection is pinned. Other buyers, or the
   * purchase itself once it completes, can exhaust a tier, and moving the
   * selection then would make the displayed total drift from what Stripe
   * charges.
   */
  private readonly selectionPinned = computed(
    () => this.checkoutLocked() || this.paymentStatus() !== 'idle',
  );

  /**
   * The tier the buyer is buying. Starts at the first tier they can buy. When
   * the chosen tier sells out, is stopped, or disappears while the buyer is
   * still choosing, it moves to the first tier that is still available, so
   * the buyer is never left holding a selection they cannot buy.
   *
   * A chosen tier that becomes vetted-only for the buyer is cleared instead,
   * not swapped for another price, and comes back if they can buy it again.
   * Locks that arrive with the first availability move the selection quietly:
   * the page was still loading, so the buyer has not seen it.
   */
  private readonly selection = linkedSignal<
    {
      tiers: readonly EventTicketTier[];
      unavailable: ReadonlySet<TicketTierId>;
      locked: ReadonlySet<TicketTierId> | null;
      pinned: boolean;
    },
    TierSelection
  >({
    source: () => ({
      tiers: this.ticketTiers(),
      unavailable: this.unavailableTierIds(),
      locked: this.knownLockedTierIds(),
      pinned: this.selectionPinned(),
    }),
    computation: ({tiers, unavailable, locked, pinned}, previous) => {
      const pick = previous?.value.pick ?? null;
      if (pick !== null && tiers.some((tier) => tier.id === pick.tierId)) {
        // Pinning holds a selected tier, never one cleared by a lock.
        const heldByPin = pinned && !previous?.value.lockedOut;
        if (heldByPin || !unavailable.has(pick.tierId)) {
          return {pick, lockedOut: false};
        }
        if (locked?.has(pick.tierId) && previous?.source.locked !== null) {
          return {pick, lockedOut: true};
        }
      }
      return newSelection(firstAvailableTierId(tiers, unavailable));
    },
  });

  private readonly selectedTierId = computed(() => {
    const {pick, lockedOut} = this.selection();
    return lockedOut ? null : (pick?.tierId ?? null);
  });

  /** The buyer's pick, which a lock on its tier and the lock's release keep. */
  private readonly currentPick = computed(() => this.selection().pick);

  private readonly liveSelectedTier = computed<EventTicketTier | null>(() => {
    const id = this.selectedTierId();
    return this.ticketTiers().find((tier) => tier.id === id) ?? null;
  });

  /** The tier being bought, as it was when checkout started if one is open. */
  readonly selectedTier = computed<EventTicketTier | null>(
    () => this.commitment()?.tier ?? this.liveSelectedTier(),
  );

  /**
   * Per-ticket amount the buyer chose for a range tier, in cents. Resets to
   * the tier's default (its minimum when none is set) whenever the buyer
   * picks another tier, and survives a lock on their tier and its release.
   * Fixed tiers ignore it.
   */
  readonly customAmount = linkedSignal<TierPick | null, number>({
    source: this.currentPick,
    computation: (pick) => {
      const tier = untracked(() => this.ticketTiers()).find(
        (candidate) => candidate.id === pick?.tierId,
      );
      return tier ? getTicketTierStartingCents(tier.pricing) : 0;
    },
  });

  /** Set when the typed amount is not a number; reset on a new pick. */
  private readonly customAmountUnparseable = linkedSignal<
    TierPick | null,
    boolean
  >({
    source: this.currentPick,
    computation: () => false,
  });

  private readonly liveUnitAmount = computed(() => {
    const tier = this.liveSelectedTier();
    if (!tier) return 0;
    return tier.pricing.kind === 'fixed'
      ? tier.pricing.priceCents
      : this.customAmount();
  });

  readonly unitAmount = computed(
    () => this.commitment()?.unitAmount ?? this.liveUnitAmount(),
  );

  /**
   * The typed amount is not a number, so {@link unitAmount} and
   * {@link totalAmount} still hold the last valid amount and must not be
   * shown as the price.
   */
  readonly amountUnparseable = computed(
    () =>
      this.commitment() === null &&
      this.liveSelectedTier()?.pricing.kind === 'range' &&
      this.customAmountUnparseable(),
  );

  readonly totalAmount = computed(
    () => this.unitAmount() * this.checkoutQuantity(),
  );

  /**
   * Why the current selection cannot be submitted, or `null` when it can.
   * Bounds come from `getTicketTierAmountError`, the same check the backend
   * runs, so the UI never submits an amount the server rejects. While this is
   * set, neither the payment form nor the free claim is offered.
   *
   * Always `null` while a checkout is open: its amount passed this check when
   * the checkout started, and the server keeps that price even if the
   * organizer has since moved the tier's bounds.
   */
  readonly amountError = computed<string | null>(() => {
    if (this.commitment()) return null;
    const tier = this.liveSelectedTier();
    if (!tier) {
      return this.noSelectionReason();
    }
    if (tier.pricing.kind === 'range' && this.customAmountUnparseable()) {
      return 'Invalid amount';
    }

    switch (getTicketTierAmountError(tier.pricing, this.liveUnitAmount())) {
      case 'invalid':
        return 'Invalid amount';
      case 'below_min':
        return `Minimum amount is ${formatDollars(getTicketTierMinCents(tier.pricing))}`;
      case 'above_max':
        return `Maximum amount is ${formatDollars(getTicketTierMaxCents(tier.pricing))}`;
      case 'mismatch':
        return 'Price has changed, please refresh';
      case null:
        break;
    }

    // A free claim always opens a primary order, and paid checkout cannot
    // charge $0, so the server has no way to sell a resale ticket for $0.
    if (this.isResalePurchase() && this.liveUnitAmount() === 0) {
      return getTicketTierMaxCents(tier.pricing) > 0
        ? 'Resale tickets need an amount above $0'
        : 'Free tickets are not sold on resale';
    }
    if (this.guestRetryLimit() === 0) {
      return "We can't accept this order. Close checkout to check your email address or contact the organizer.";
    }
    if (!this.isResalePurchase() && this.maxTickets() <= 0) {
      return this.remainingTickets() === 0
        ? 'This event is sold out'
        : "You've reached the ticket limit for this event";
    }
    const total = this.liveUnitAmount() * this.checkoutQuantity();
    if (total > 0 && total < MIN_STRIPE_CHARGE_CENTS) {
      return this.minimumChargeError(tier);
    }
    return null;
  });

  /**
   * Why a positive total below the minimum card charge cannot be paid, and
   * what the buyer can change to reach it: a higher amount on a range tier,
   * or more tickets when the per-ticket price allows.
   */
  private minimumChargeError(tier: EventTicketTier): string {
    const message = `Minimum card payment is ${formatDollars(MIN_STRIPE_CHARGE_CENTS)}`;
    const quantity = this.checkoutQuantity();
    if (
      tier.pricing.kind === 'range' &&
      getTicketTierMaxCents(tier.pricing) * quantity >= MIN_STRIPE_CHARGE_CENTS
    ) {
      return `${message}. Choose a higher amount`;
    }
    const unit = this.liveUnitAmount();
    const neededQuantity = Math.ceil(MIN_STRIPE_CHARGE_CENTS / unit);
    if (!this.isResalePurchase() && neededQuantity <= this.maxTickets()) {
      return `${message}. Choose at least ${neededQuantity} tickets`;
    }
    return message;
  }

  /** Why no tier is selected: usually because none can be bought. */
  private noSelectionReason(): string {
    const tiers = this.ticketTiers();
    if (tiers.length === 0) return 'No tickets are on sale';
    const stopped = this.salesStoppedTierIds();
    const soldOut = this.soldOutTierIds();
    const {pick, lockedOut} = this.selection();
    const lockedOutTier = lockedOut
      ? tiers.find((tier) => tier.id === pick?.tierId)
      : undefined;
    // Once the tier is also gone, getting vetted would not help.
    if (
      lockedOutTier &&
      !soldOut.has(lockedOutTier.id) &&
      !stopped.has(lockedOutTier.id)
    ) {
      return `${lockedOutTier.name} tickets are for vetted members only`;
    }
    const unavailable = this.unavailableTierIds();
    if (!tiers.every((tier) => unavailable.has(tier.id))) {
      return 'Choose a ticket tier';
    }
    if (tiers.every((tier) => stopped.has(tier.id))) {
      return 'Ticket sales have ended';
    }
    // A locked tier is still on sale to vetted members, so not "sold out".
    if (tiers.every((tier) => soldOut.has(tier.id) && !stopped.has(tier.id))) {
      return 'Every tier is sold out';
    }
    return 'No tiers are available';
  }

  readonly buyerEmail = computed(() => this.auth.email() ?? this.guestEmail());

  /**
   * Tickets left in the selected tier under its own limit, or `null` when it
   * has no limit or this is a resale purchase (one listed ticket at a time).
   */
  private readonly selectedTierRemaining = computed<number | null>(() => {
    if (this.isResalePurchase()) return null;
    const tierId = this.selectedTierId();
    const remaining = this.tierRemaining();
    return tierId !== null && Object.hasOwn(remaining, tierId)
      ? remaining[tierId]
      : null;
  });

  /** Most tickets the buyer can get without the tier's limit. */
  private readonly maxTicketsBeforeTierLimit = computed(() => {
    const evt = this.event();
    const sources = this.sources();
    const remaining = this.remainingTickets();
    const limit = evt?.maxTicketsPerUser ?? 4;
    const currentOwned = sources?.userTicketCount() ?? 0;
    const canBuyMore = Math.min(
      Math.max(0, limit - currentOwned),
      this.guestRetryLimit() ?? limit,
    );

    if (remaining === null) {
      return canBuyMore;
    }

    return Math.min(canBuyMore, remaining);
  });

  readonly maxTickets = computed(() => {
    const committed = this.commitment();
    if (committed) return committed.maxTickets;
    const max = this.maxTicketsBeforeTierLimit();
    const tierRemaining = this.selectedTierRemaining();
    return tierRemaining === null ? max : Math.min(max, tierRemaining);
  });

  /**
   * The selected tier when its own limit is what caps {@link maxTickets}, so
   * the notice can say the tier is running out instead of blaming the
   * per-person maximum.
   */
  readonly maxTicketsLimitingTier = computed<EventTicketTier | null>(() => {
    const committed = this.commitment();
    if (committed) return committed.limitedByTier ? committed.tier : null;
    const tierRemaining = this.selectedTierRemaining();
    return tierRemaining !== null &&
      tierRemaining < this.maxTicketsBeforeTierLimit()
      ? this.liveSelectedTier()
      : null;
  });
  readonly isAtMaxTickets = computed(
    () => this.ticketQuantity() >= this.maxTickets(),
  );

  constructor() {
    let seenIdentity = false;
    let lastOwnerId: string | null = null;
    effect(() => {
      const ownerId = this.auth.user()?._id ?? null;
      if (!seenIdentity) {
        seenIdentity = true;
        lastOwnerId = ownerId;
        return;
      }
      if (ownerId !== lastOwnerId) {
        lastOwnerId = ownerId;
        untracked(() => this.closeCheckout());
      }
    });
  }

  bind(sources: CheckoutSources): void {
    this.sources.set(sources);
  }

  setGuestSession(email: string, sessionToken: string): void {
    if (this.holdOwnerGuestToken() !== sessionToken) {
      this.guestRetryLimit.set(null);
      this.priorPaidOrderOverride.set(null);
    }
    this.guestEmail.set(email);
    this.guestSessionToken.set(sessionToken);
    this.holdOwnerGuestToken.set(sessionToken);
  }

  /**
   * Starts the guest email request of this sidebar opening. Returns its id,
   * or `null` while one is already in flight for this opening.
   */
  beginGuestEmailSubmission(): number | null {
    if (this.guestEmailRequest() !== null) return null;
    const id = ++this.lastGuestEmailRequestId;
    this.guestEmailRequest.set(id);
    return id;
  }

  /** Whether the request still belongs to the open sidebar. */
  isCurrentGuestEmailSubmission(id: number): boolean {
    return this.guestEmailRequest() === id;
  }

  endGuestEmailSubmission(id: number): void {
    if (this.guestEmailRequest() === id) this.guestEmailRequest.set(null);
  }

  setGuestTermsAccepted(accepted: boolean): void {
    this.guestTermsAccepted.set(accepted);
  }

  private isCurrentCreation(creation: SessionCreation): boolean {
    return (
      creation.eventId === (this.event()?._id ?? null) &&
      this.inFlightCreations().has(creation.id) &&
      creation.id === this.lastCreationId &&
      creation.guestSessionToken ===
        (this.auth.user() ? null : this.guestSessionToken())
    );
  }

  recoverGuestQuantity(attempt: SessionCreation | FreeClaim): void {
    const current =
      'guestSessionToken' in attempt
        ? this.isCurrentCreation(attempt)
        : this.isCurrentFreeClaim(attempt);
    if (!current || !this.guestSessionToken() || !attempt.commitment) return;
    this.guestRetryLimit.set(attempt.commitment.quantity - 1);
    this.retryPayment();
  }

  recordExistingPaidOrder(
    creation: SessionCreation,
    order: LatestPaidOrder,
  ): void {
    if (!this.isCurrentCreation(creation)) return;
    this.priorPaidOrderOverride.set(order);
  }

  resetPaymentForm(): void {
    if (!this.event()) return;

    this.endCheckoutAttempts();
    this.ticketQuantity.set(1);
    this.selection.set(
      newSelection(
        firstAvailableTierId(this.ticketTiers(), this.unavailableTierIds()),
      ),
    );
    const tier = this.liveSelectedTier();
    this.customAmount.set(tier ? getTicketTierStartingCents(tier.pricing) : 0);
    this.customAmountUnparseable.set(false);
    this.paymentStatus.set('idle');
    this.paymentErrorMessage.set(null);
    this.priorPaidOrderOverride.set(null);
    this.activeOrderId.set(null);
    this.activeCheckoutSessionId.set(null);
    this.activeConnectedAccountId.set(null);
    this.activeSessionGuestToken.set(null);
    this.guestEmail.set(null);
    this.guestSessionToken.set(null);
    this.guestTermsAccepted.set(false);
    this.stripeResetKey.update((k) => k + 1);
  }

  resetSidebarState(): void {
    this.endCheckoutAttempts();
    this.paymentStatus.set('idle');
    this.paymentErrorMessage.set(null);
    this.priorPaidOrderOverride.set(null);
    this.guestEmail.set(null);
    this.guestSessionToken.set(null);
    this.activeOrderId.set(null);
    this.activeCheckoutSessionId.set(null);
    this.activeConnectedAccountId.set(null);
    this.activeSessionGuestToken.set(null);
    this.guestTermsAccepted.set(false);
    this.stripeResetKey.update((k) => k + 1);
  }

  /**
   * Ends the open checkout. A session still being created, a guest email
   * request, and a free claim are dropped: their results must not apply to a
   * checkout opened later.
   */
  closeCheckout(): void {
    this.endCheckoutAttempts();
    this.paymentStatus.set('idle');
    this.paymentErrorMessage.set(null);
    this.priorPaidOrderOverride.set(null);
    this.guestEmail.set(null);
    this.guestSessionToken.set(null);
    this.activeOrderId.set(null);
    this.activeCheckoutSessionId.set(null);
    this.activeConnectedAccountId.set(null);
    this.activeSessionGuestToken.set(null);
    this.guestTermsAccepted.set(false);
    this.stripeResetKey.update((k) => k + 1);
  }

  retryPayment(): void {
    this.commitment.set(null);
    this.inFlightCreations.set(NO_CREATIONS);
    this.activeFreeClaimId = null;
    this.paymentStatus.set('idle');
    this.activeOrderId.set(null);
    this.activeCheckoutSessionId.set(null);
    this.activeConnectedAccountId.set(null);
    this.activeSessionGuestToken.set(null);
    this.stripeResetKey.update((k) => k + 1);
  }

  /** Drops whatever the current checkout has in flight or committed. */
  private endCheckoutAttempts(): void {
    this.guestRetryLimit.set(null);
    this.commitment.set(null);
    this.inFlightCreations.set(NO_CREATIONS);
    this.guestEmailRequest.set(null);
    this.activeFreeClaimId = null;
  }

  setPaymentError(message: string): void {
    this.paymentStatus.set('error');
    this.paymentErrorMessage.set(message);
    this.activeOrderId.set(null);
    this.activeCheckoutSessionId.set(null);
    this.activeConnectedAccountId.set(null);
    this.activeSessionGuestToken.set(null);
  }

  /**
   * Engage the checkout lock as soon as session creation starts, and commit
   * the current selection as what this checkout charges. Pair every call with
   * {@link endSessionCreation} in a `finally` so the lock releases on
   * error/cancel while a successful `setActiveCheckoutSession` keeps it locked
   * via the active session id.
   */
  beginSessionCreation(): SessionCreation {
    const commitment = this.currentSelection();
    const eventId = this.event()?._id ?? null;
    const guestSessionToken = this.auth.user()
      ? null
      : this.guestSessionToken();
    this.commitment.set(commitment);
    const id = ++this.lastCreationId;
    this.inFlightCreations.update((ids) => new Set(ids).add(id));
    return {id, eventId, guestSessionToken, commitment};
  }

  endSessionCreation(creation: SessionCreation): void {
    // Already dropped by close, retry, or reset.
    if (!this.inFlightCreations().has(creation.id)) return;
    this.inFlightCreations.update((ids) => {
      const next = new Set(ids);
      next.delete(creation.id);
      return next;
    });
    // No session came of it, so the next attempt prices from live data.
    if (
      this.inFlightCreations().size === 0 &&
      this.activeCheckoutSessionId() === null &&
      this.paymentStatus() === 'idle'
    ) {
      this.commitment.set(null);
    }
  }

  /**
   * Commits the current selection for a free claim and marks it processing,
   * so the success copy and the pinned tier cannot change under the claim.
   * Returns the claim, or `null` when no tier is selected.
   */
  beginFreeClaim(): FreeClaim | null {
    const commitment = this.currentSelection();
    if (!commitment) return null;
    this.commitment.set(commitment);
    this.paymentStatus.set('processing');
    const id = ++this.lastFreeClaimId;
    this.activeFreeClaimId = id;
    return {id, commitment};
  }

  /** Whether the claim still belongs to the open checkout. */
  isCurrentFreeClaim(claim: FreeClaim): boolean {
    return this.activeFreeClaimId === claim.id;
  }

  private currentSelection(): CheckoutCommitment | null {
    const tier = this.selectedTier();
    if (!tier) return null;
    return {
      tier,
      unitAmount: this.unitAmount(),
      quantity: this.checkoutQuantity(),
      isResale: this.isResalePurchase(),
      maxTickets: this.maxTickets(),
      limitedByTier: this.maxTicketsLimitingTier() !== null,
    };
  }

  /**
   * Makes a created session the active checkout, unless the checkout closed
   * or a newer attempt started since it began.
   */
  setActiveCheckoutSession(
    creation: SessionCreation,
    result: {
      orderId: string;
      stripeCheckoutSessionId: string;
      connectedAccountId: string | null;
    },
  ): boolean {
    if (!this.isCurrentCreation(creation)) {
      return false;
    }
    this.activeOrderId.set(result.orderId);
    this.activeCheckoutSessionId.set(result.stripeCheckoutSessionId);
    this.activeConnectedAccountId.set(result.connectedAccountId);
    this.activeSessionGuestToken.set(creation.guestSessionToken);
    return true;
  }

  adoptConfirmingSession(
    creation: SessionCreation,
    details: {orderId: string; stripeCheckoutSessionId: string},
  ): boolean {
    if (!this.isCurrentCreation(creation)) {
      return false;
    }
    this.activeOrderId.set(details.orderId);
    this.activeCheckoutSessionId.set(details.stripeCheckoutSessionId);
    this.activeConnectedAccountId.set(null);
    this.activeSessionGuestToken.set(creation.guestSessionToken);
    this.paymentErrorMessage.set(null);
    this.paymentStatus.set('checking');
    return true;
  }

  updateQuantity(delta: number): void {
    // Structural lock: the controls are disabled via checkoutLocked in the
    // template, but a zoneless disabled-state race (a synthetic event landing
    // before the disabled attribute applies) could still fire the handler once
    // a session is being created. Refuse the mutation so the charged amount can
    // never drift from the displayed total.
    if (this.checkoutLocked()) return;

    if (this.isResalePurchase()) {
      this.ticketQuantity.set(1);
      return;
    }

    const max = this.maxTickets();
    this.ticketQuantity.update((q) => Math.max(1, Math.min(max, q + delta)));
  }

  /** Selects a tier by id. Ignored while locked and for unavailable or unknown tiers. */
  selectTier(tierId: TicketTierId): void {
    if (this.checkoutLocked()) return;
    if (this.selectedTierId() === tierId) return;
    if (this.unavailableTierIds().has(tierId)) return;
    if (!this.ticketTiers().some((tier) => tier.id === tierId)) return;

    this.selection.set(newSelection(tierId));
  }

  /**
   * Sets the range-tier amount from the slider, in cents. Goes through the
   * same validation as the typed input: the slider is bounded to the tier's
   * range, but a stale or out-of-range value still surfaces as `amountError`
   * instead of reaching checkout.
   */
  updateCustomAmountFromSlider(amountCents: number): void {
    if (this.checkoutLocked()) return;
    if (this.liveSelectedTier()?.pricing.kind !== 'range') return;
    this.customAmountUnparseable.set(false);
    this.customAmount.set(Math.round(amountCents));
  }

  /**
   * Sets the range-tier amount from the typed dollar value. An out-of-range
   * amount is stored as typed (so the field reflects what the buyer chose)
   * and reported through `amountError`, which blocks submission.
   */
  updateCustomAmountFromInput(value: string): void {
    if (this.checkoutLocked()) return;
    if (this.liveSelectedTier()?.pricing.kind !== 'range') return;

    const dollars = parseFloat(value);
    const cents = Math.round(dollars * 100);
    // parseFloat('1e307') * 100 overflows to Infinity even though dollars is finite.
    if (!Number.isSafeInteger(cents) || cents < 0) {
      this.customAmountUnparseable.set(true);
      return;
    }

    this.customAmountUnparseable.set(false);
    this.customAmount.set(cents);
  }
}
