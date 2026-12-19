import {
  computed,
  DestroyRef,
  effect,
  inject,
  Injectable,
  linkedSignal,
  signal,
  untracked,
  type Signal,
} from '@angular/core';
import {AuthService} from '@/core/services/auth.service';
import type {VettedOnlyCopyReason} from './event-details-copy';
import {type EventDetail} from '@/core/models/event.types';
import {
  getTicketTierAmountError,
  getTicketTierMaxCents,
  getTicketTierMinCents,
  getTicketTierStartingCents,
  type EventTicketTier,
  type TicketTierId,
} from '@shared/domain/ticket-tier';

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
   * Tiers the buyer can see but may not buy because they are for vetted
   * members only, from the availability query. Absent: none.
   */
  lockedTierIds?: Signal<readonly TicketTierId[]>;
}

/**
 * Why the only tickets left are ones the buyer may not buy because they are
 * for vetted members: every tier the buyer sees is vetted-only, or the tiers
 * open to them sold out, had their sales stopped, or (`gone`) a mix of both.
 */
export type VettedOnlyReason = VettedOnlyCopyReason;

/**
 * A ticket hold the buyer's own checkout opened on the server. It keeps
 * counting against availability until it expires (30 minutes plus grace),
 * even after the buyer closes checkout, but the server hands it back to the
 * same buyer or releases it when they open a new checkout. So for this buyer
 * it never blocks a purchase.
 */
interface OwnHold {
  readonly eventId: string;
  /** Signed-in buyer who opened it; `null` for a guest. */
  readonly ownerUserId: string | null;
  readonly tierId: TicketTierId;
  readonly quantity: number;
  readonly isResale: boolean;
  /** When the server stops holding it, in epoch milliseconds. */
  readonly expiresAt: number;
}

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
 * What the buyer committed to when checkout started. While a checkout is
 * open, the store shows and acts on this instead of the live event: the
 * server charges the amount the order was opened with, so organizer edits
 * and inventory changes only apply to later checkouts.
 */
export interface CheckoutCommitment {
  /** The tier as it was when checkout started. */
  readonly tier: EventTicketTier;
  /** Where the tier sat in the tier list then. */
  readonly tierIndex: number;
  readonly unitAmount: number;
  readonly quantity: number;
  readonly isResale: boolean;
  /** Quantity limit at that moment, so the buyer's own hold cannot change the notice. */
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

function firstAvailableTierId(
  tiers: readonly EventTicketTier[],
  unavailable: ReadonlySet<TicketTierId>,
): TicketTierId | null {
  return tiers.find((tier) => !unavailable.has(tier.id))?.id ?? null;
}

@Injectable()
export class CheckoutStore {
  private readonly auth = inject(AuthService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly sources = signal<CheckoutSources | null>(null);

  readonly paymentStatus = signal<'idle' | 'processing' | 'success' | 'error'>(
    'idle',
  );
  readonly paymentErrorMessage = signal<string | null>(null);
  /**
   * Tickets the buyer asked for. Brought down to {@link maxTickets} when that
   * drops (another tier picked, or availability changed) unless the selection
   * is pinned: the buyer's own hold can be what lowers it, and the charged
   * total must not drift from what was submitted.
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
  readonly guestEmail = signal<string | null>(null);
  readonly guestSessionToken = signal<string | null>(null);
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
  private readonly ownHold = signal<OwnHold | null>(null);
  private ownHoldTimer: ReturnType<typeof setTimeout> | null = null;
  readonly stripeResetKey = signal<number>(0);
  readonly guestTermsAccepted = signal<boolean>(false);

  /**
   * Set from the moment a paid session starts being created, or a free claim
   * starts, until that checkout ends (closed, retried, reset, or session
   * creation failed). See {@link CheckoutCommitment}.
   */
  private readonly commitment = signal<CheckoutCommitment | null>(null);

  readonly event = computed(() => this.sources()?.event() ?? null);

  /** The buyer's own hold, while on the same event and buyer who opened it. */
  private readonly activeOwnHold = computed(() => {
    const hold = this.ownHold();
    const currentEventId = this.event()?._id ?? null;
    if (!hold || currentEventId === null || hold.eventId !== currentEventId) {
      return null;
    }
    return hold.ownerUserId === (this.auth.user()?._id ?? null) ? hold : null;
  });

  /**
   * The buyer's own primary hold, when its tier can still be bought. A hold
   * in a stopped tier does not make the tier buyable again.
   */
  private readonly ownPrimaryHold = computed(() => {
    const hold = this.activeOwnHold();
    if (!hold || hold.isResale) return null;
    const tier = this.ticketTiers().find(({id}) => id === hold.tierId);
    return tier && tier.salesStopped !== true ? hold : null;
  });

  /**
   * Whether primary tickets are gone for this buyer. Their own hold does not
   * count: opening a new checkout reuses or releases it, so the tickets it
   * holds are theirs to buy.
   */
  readonly isSoldOut = computed(
    () =>
      (this.sources()?.isSoldOut() ?? false) && this.ownPrimaryHold() === null,
  );

  /** Listed resale tickets, counting the one the buyer's own hold has pending. */
  readonly resaleAvailable = computed(
    () =>
      (this.sources()?.resaleAvailable() ?? 0) +
      (this.activeOwnHold()?.isResale ? 1 : 0),
  );

  private readonly remainingTickets = computed(() => {
    const remaining = this.sources()?.remainingTickets() ?? null;
    const hold = this.ownPrimaryHold();
    return remaining === null || !hold ? remaining : remaining + hold.quantity;
  });

  private readonly tierRemaining = computed<
    Readonly<Record<TicketTierId, number>>
  >(() => {
    const remaining = this.sources()?.tierRemaining() ?? {};
    const hold = this.ownPrimaryHold();
    if (!hold || !Object.hasOwn(remaining, hold.tierId)) return remaining;
    return {
      ...remaining,
      [hold.tierId]: remaining[hold.tierId] + hold.quantity,
    };
  });

  private readonly liveIsResalePurchase = computed(() => {
    if (
      this.ticketTiers().length === 0 ||
      !this.isSoldOut() ||
      !(this.sources()?.resaleEnabled() ?? false) ||
      this.resaleAvailable() <= 0
    ) {
      return false;
    }
    const listedTiers = this.sources()?.resaleTierIds?.() ?? null;
    if (
      listedTiers !== null &&
      listedTiers.length === 0 &&
      !this.activeOwnHold()?.isResale
    ) {
      return false;
    }
    return true;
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

  /** The live event's tiers, as the server sends them to this buyer. */
  private readonly liveTicketTiers = computed(
    () => this.event()?.ticketTiers ?? NO_TIERS,
  );

  /**
   * The event's tiers in display order. The tier of an open checkout stays
   * listed even after the live event stops carrying it (the organizer hid it,
   * or the buyer lost access to it): its order is already open and the server
   * still completes the payment, so the buyer's card must not vanish. It is
   * shown as it was when checkout started, in the place it had then, until
   * the checkout completes or is released.
   */
  readonly ticketTiers = computed<readonly EventTicketTier[]>(() => {
    const live = this.liveTicketTiers();
    const committed = this.commitment();
    if (!committed || live.some(({id}) => id === committed.tier.id)) {
      return live;
    }
    const at = Math.min(committed.tierIndex, live.length);
    return [...live.slice(0, at), committed.tier, ...live.slice(at)];
  });

  /**
   * Tiers the buyer cannot pick because they reached their own limit. A resale
   * purchase ignores this: resale only opens once primary stock is gone, and
   * each listing is matched to the buyer by tier, so an exhausted tier is
   * exactly what resale sells. Instead, resale marks the tiers with no listed
   * ticket, when the availability query says which those are.
   *
   * The tier of the buyer's own hold is never sold out to them.
   */
  readonly soldOutTierIds = computed<ReadonlySet<TicketTierId>>(() => {
    if (this.isResalePurchase()) {
      return this.exceptCommittedTier(this.tiersWithoutResale());
    }
    const soldOut = this.exceptCommittedTier(
      this.sources()?.soldOutTierIds() ?? [],
    );
    const hold = this.ownPrimaryHold();
    if (hold) soldOut.delete(hold.tierId);
    return soldOut;
  });

  /** Tiers with no listed resale ticket; none when that is unknown. */
  private tiersWithoutResale(): TicketTierId[] {
    const listed = this.sources()?.resaleTierIds?.() ?? null;
    if (listed === null) return [];
    const withResale = new Set(listed);
    const hold = this.activeOwnHold();
    if (hold?.isResale) withResale.add(hold.tierId);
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
   * Leaves out the tier of an open checkout. Its own hold can be what sells
   * the tier out, and an open checkout still completes after sales stop, so
   * the buyer's tier must not read as unavailable mid-checkout.
   */
  private exceptCommittedTier(ids: Iterable<TicketTierId>): Set<TicketTierId> {
    const set = new Set(ids);
    const committed = this.commitment();
    if (committed) set.delete(committed.tier.id);
    return set;
  }

  /**
   * Tiers the buyer sees but may not buy: they are for vetted members only.
   * Not the tier of an open checkout: its order is already open, and the
   * server decides whether it completes.
   */
  readonly lockedTierIds = computed<ReadonlySet<TicketTierId>>(() =>
    this.exceptCommittedTier(this.sources()?.lockedTierIds?.() ?? []),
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
   * Set when nothing is left for this buyer to buy but a vetted-only tier is
   * still on sale, so the honest next step is getting vetted, not "sold out".
   * `null` otherwise, including when the event is sold out, during a resale
   * purchase (resale only offers tiers the buyer can buy), and while a
   * checkout is open.
   */
  readonly vettedOnlyReason = computed<VettedOnlyReason | null>(() => {
    if (this.isResalePurchase() || this.commitment() || this.isSoldOut()) {
      return null;
    }
    const tiers = this.ticketTiers();
    const locked = this.lockedTierIds();
    const soldOut = this.soldOutTierIds();
    const stopped = this.salesStoppedTierIds();
    const onSale = (id: TicketTierId) => !soldOut.has(id) && !stopped.has(id);
    const lockedOnSale = tiers.some(
      (tier) => locked.has(tier.id) && onSale(tier.id),
    );
    if (!lockedOnSale) return null;
    const open = tiers.filter((tier) => !locked.has(tier.id));
    if (open.length === 0) return 'all-locked';
    if (open.some((tier) => onSale(tier.id))) return null;
    if (open.every((tier) => stopped.has(tier.id))) return 'sales-ended';
    if (open.every((tier) => !stopped.has(tier.id))) return 'sold-out';
    return 'gone';
  });

  /**
   * Names for the copy that goes with {@link vettedOnlyReason}: the rates the
   * buyer could have bought (now gone), and the locked rates still on sale.
   * `null` whenever {@link vettedOnlyReason} is.
   */
  readonly vettedOnlyRates = computed<{
    readonly goneRateNames: readonly string[];
    readonly lockedRateNames: readonly string[];
  } | null>(() => {
    if (this.vettedOnlyReason() === null) return null;
    const locked = this.lockedTierIds();
    const soldOut = this.soldOutTierIds();
    const stopped = this.salesStoppedTierIds();
    const tiers = this.ticketTiers();
    return {
      goneRateNames: tiers
        .filter((tier) => !locked.has(tier.id))
        .map((tier) => tier.name),
      lockedRateNames: tiers
        .filter(
          (tier) =>
            locked.has(tier.id) &&
            !soldOut.has(tier.id) &&
            !stopped.has(tier.id),
        )
        .map((tier) => tier.name),
    };
  });

  /** The buyer can see no tier at all: every one is hidden from them. */
  readonly noTiersVisible = computed(
    () => this.event() !== null && this.ticketTiers().length === 0,
  );

  /**
   * Set when the buyer sees tiers but none is left for them, and no locked
   * tier is on sale either: `sales-ended` when every tier they see is
   * stopped, else `sold-out`. Covers what the server's event-wide `isSoldOut`
   * may not, such as the tier open to everyone being stopped while a tier
   * hidden from this buyer still has stock, so the page never offers a
   * checkout with nothing to pick. `null` otherwise, including when the
   * server already reports the event sold out, during a resale purchase, and
   * while a checkout is open.
   */
  readonly nothingLeftReason = computed<'sold-out' | 'sales-ended' | null>(
    () => {
      if (this.isResalePurchase() || this.commitment() || this.isSoldOut()) {
        return null;
      }
      const tiers = this.ticketTiers();
      if (tiers.length === 0 || this.vettedOnlyReason() !== null) return null;
      const unavailable = this.unavailableTierIds();
      if (tiers.some((tier) => !unavailable.has(tier.id))) return null;
      const stopped = this.salesStoppedTierIds();
      return tiers.every((tier) => stopped.has(tier.id))
        ? 'sales-ended'
        : 'sold-out';
    },
  );

  /**
   * While a session is being created or is active, or a claim/payment is
   * processing or has finished, the selection is pinned. The buyer's own hold
   * can be what exhausts a tier, and moving the selection then would make the
   * displayed total drift from what Stripe charges.
   */
  private readonly selectionPinned = computed(
    () => this.checkoutLocked() || this.paymentStatus() !== 'idle',
  );

  /**
   * Id of the tier the buyer is buying. Starts at the first tier that is not
   * sold out or stopped. When the chosen tier sells out, is stopped, or
   * disappears while the buyer is still choosing, it moves to the first tier
   * that is still available, so the buyer is never left holding a selection
   * they cannot buy.
   */
  private readonly selectedTierId = linkedSignal<
    {
      tiers: readonly EventTicketTier[];
      unavailable: ReadonlySet<TicketTierId>;
      pinned: boolean;
    },
    TicketTierId | null
  >({
    source: () => ({
      tiers: this.ticketTiers(),
      unavailable: this.unavailableTierIds(),
      pinned: this.selectionPinned(),
    }),
    computation: ({tiers, unavailable, pinned}, previous) => {
      const previousId = previous?.value ?? null;
      if (
        previousId !== null &&
        tiers.some((tier) => tier.id === previousId) &&
        (pinned || !unavailable.has(previousId))
      ) {
        return previousId;
      }
      return firstAvailableTierId(tiers, unavailable);
    },
  });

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
   * the tier's default (its minimum when none is set) whenever the selected
   * tier changes. Fixed tiers ignore it.
   */
  readonly customAmount = linkedSignal<TicketTierId | null, number>({
    source: this.selectedTierId,
    computation: () => {
      const tier = untracked(() => this.liveSelectedTier());
      return tier ? getTicketTierStartingCents(tier.pricing) : 0;
    },
  });

  /** Set when the typed amount is not a number; reset on tier change. */
  private readonly customAmountUnparseable = linkedSignal<
    TicketTierId | null,
    boolean
  >({
    source: this.selectedTierId,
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
    if (!this.isResalePurchase() && this.maxTickets() <= 0) {
      return this.remainingTickets() === 0
        ? 'This event is sold out'
        : "You've reached the ticket limit for this event";
    }
    return null;
  });

  /** Why no tier is selected: usually because none can be bought. */
  private noSelectionReason(): string {
    const tiers = this.ticketTiers();
    if (tiers.length === 0) return 'No tickets are on sale';
    const vettedOnly = this.vettedOnlyReason();
    if (vettedOnly === 'all-locked') {
      return 'These rates are for vetted community members';
    }
    if (vettedOnly !== null) {
      return 'The rates left are for vetted community members';
    }
    const unavailable = this.unavailableTierIds();
    if (!tiers.every((tier) => unavailable.has(tier.id))) {
      return 'Choose a ticket tier';
    }
    const stopped = this.salesStoppedTierIds();
    if (tiers.every((tier) => stopped.has(tier.id))) {
      return 'Ticket sales have ended';
    }
    if (stopped.size === 0) return 'Every tier is sold out';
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
    const canBuyMore = Math.max(0, limit - currentOwned);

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

    this.destroyRef.onDestroy(() => this.clearOwnHold());
  }

  bind(sources: CheckoutSources): void {
    this.sources.set(sources);
  }

  setGuestSession(email: string, sessionToken: string): void {
    this.guestEmail.set(email);
    this.guestSessionToken.set(sessionToken);
  }

  setGuestTermsAccepted(accepted: boolean): void {
    this.guestTermsAccepted.set(accepted);
  }

  resetPaymentForm(): void {
    if (!this.event()) return;

    this.commitment.set(null);
    this.inFlightCreations.set(NO_CREATIONS);
    // A new event: a hold on the previous one does not matter here.
    this.clearOwnHold();
    this.ticketQuantity.set(1);
    this.selectedTierId.set(
      firstAvailableTierId(this.ticketTiers(), this.unavailableTierIds()),
    );
    const tier = this.liveSelectedTier();
    this.customAmount.set(tier ? getTicketTierStartingCents(tier.pricing) : 0);
    this.customAmountUnparseable.set(false);
    this.paymentStatus.set('idle');
    this.paymentErrorMessage.set(null);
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
    this.commitment.set(null);
    this.inFlightCreations.set(NO_CREATIONS);
    this.paymentStatus.set('idle');
    this.paymentErrorMessage.set(null);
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
   * Ends the open checkout. A session still being created is dropped: its
   * result must not reopen checkout locked. The server-side hold it opens is
   * still remembered (see {@link setActiveCheckoutSession}).
   */
  closeCheckout(): void {
    this.commitment.set(null);
    this.inFlightCreations.set(NO_CREATIONS);
    this.paymentStatus.set('idle');
    this.paymentErrorMessage.set(null);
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
    this.paymentStatus.set('idle');
    this.activeOrderId.set(null);
    this.activeCheckoutSessionId.set(null);
    this.activeConnectedAccountId.set(null);
    this.activeSessionGuestToken.set(null);
    this.stripeResetKey.update((k) => k + 1);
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
      this.activeCheckoutSessionId() === null
    ) {
      this.commitment.set(null);
    }
  }

  /**
   * Commits the current selection for a free claim and marks it processing,
   * so the success copy and the pinned tier cannot change under the claim.
   * Returns what is being claimed, or `null` when no tier is selected.
   */
  beginFreeClaim(): CheckoutCommitment | null {
    const commitment = this.currentSelection();
    if (!commitment) return null;
    this.commitment.set(commitment);
    this.paymentStatus.set('processing');
    return commitment;
  }

  private currentSelection(): CheckoutCommitment | null {
    const tier = this.selectedTier();
    if (!tier) return null;
    return {
      tier,
      tierIndex: Math.max(
        0,
        this.ticketTiers().findIndex(({id}) => id === tier.id),
      ),
      unitAmount: this.unitAmount(),
      quantity: this.checkoutQuantity(),
      isResale: this.isResalePurchase(),
      maxTickets: this.maxTickets(),
      limitedByTier: this.maxTicketsLimitingTier() !== null,
    };
  }

  /**
   * Makes a created session the active checkout, unless the checkout closed
   * or a newer attempt started since it began. Either way the order it opened
   * holds tickets on the server, so it is remembered as the buyer's own hold.
   */
  setActiveCheckoutSession(
    creation: SessionCreation,
    result: {
      orderId: string;
      stripeCheckoutSessionId: string;
      connectedAccountId: string | null;
      expiresAt: number;
    },
  ): boolean {
    const currentEventId = this.event()?._id ?? null;
    if (
      creation.commitment &&
      creation.eventId !== null &&
      creation.eventId === currentEventId
    ) {
      this.rememberOwnHold(
        creation.eventId,
        creation.commitment,
        result.expiresAt,
      );
    }
    if (
      creation.eventId !== currentEventId ||
      !this.inFlightCreations().has(creation.id) ||
      creation.id !== this.lastCreationId
    ) {
      return false;
    }
    this.activeOrderId.set(result.orderId);
    this.activeCheckoutSessionId.set(result.stripeCheckoutSessionId);
    this.activeConnectedAccountId.set(result.connectedAccountId);
    this.activeSessionGuestToken.set(creation.guestSessionToken);
    return true;
  }

  /**
   * Forgets the buyer's own hold once the server no longer holds it: the
   * order completed, was released, or a free claim replaced it.
   */
  clearOwnHold(): void {
    if (this.ownHoldTimer !== null) clearTimeout(this.ownHoldTimer);
    this.ownHoldTimer = null;
    this.ownHold.set(null);
  }

  private rememberOwnHold(
    eventId: string,
    commitment: CheckoutCommitment,
    expiresAt: number,
  ): void {
    this.clearOwnHold();
    const remainingMs = expiresAt - Date.now();
    if (!(remainingMs > 0)) return;
    this.ownHold.set({
      eventId,
      ownerUserId: this.auth.user()?._id ?? null,
      tierId: commitment.tier.id,
      quantity: commitment.quantity,
      isResale: commitment.isResale,
      expiresAt,
    });
    // Stop counting it back once it lapses. The server releases it a little
    // later (after a grace period), so for that short while the buyer may see
    // their own hold as taken; the opposite error would show tickets that are
    // not there.
    this.ownHoldTimer = setTimeout(() => {
      this.ownHoldTimer = null;
      this.ownHold.set(null);
    }, remainingMs);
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

    this.selectedTierId.set(tierId);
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
