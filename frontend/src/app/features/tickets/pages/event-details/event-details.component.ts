import {
  Component,
  DestroyRef,
  inject,
  signal,
  computed,
  effect,
  afterNextRender,
  input,
  untracked,
  resource,
  ChangeDetectionStrategy,
  type AfterRenderRef,
} from '@angular/core';
import {toSignal} from '@angular/core/rxjs-interop';
import {NgOptimizedImage} from '@angular/common';
import {ActivatedRoute, Router, RouterLink} from '@angular/router';
import {AuthService} from '@/core/services/auth.service';
import {injectQueries, skipToken} from 'convex-angular';
import {injectScopedQuery} from '@/core/utils/scoped-query';
import {PaymentService} from '@/features/tickets/services/payment.service';
import {ApplicationsService} from '@/features/vetting/services/applications.service';
import {type Application} from '@/features/vetting/models/application.model';
import {CommunitiesService} from '@/core/services/communities.service';
import {ResaleService} from '@/features/tickets/services/resale.service';
import {extractErrorMessage} from '@/core/utils/error-message.utils';
import {extractPaymentErrorMessage} from '@/features/tickets/services/payment-error-messages';
import {STRIPE_CONFIG, type StripeConfig} from '@/app.tokens';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {ZardSkeletonComponent} from '@ui/components/primitives/skeleton/skeleton.component';
import {EmptyStateComponent} from '@ui/components/primitives/empty-state/empty-state.component';
import {BraCommunityAvatarComponent} from '@ui/components/primitives/community-avatar/community-avatar.component';
import {BraCodeOfConductLinkComponent} from '@ui/components/primitives/code-of-conduct-link/code-of-conduct-link.component';
import {BraDialogService} from '@ui/components/composites/dialog/dialog.service';
import {CheckoutSidebarComponent} from '../../components/checkout-sidebar/checkout-sidebar.component';
import {toast} from 'ngx-sonner';
import {logger} from '@/utils/logger';
import {safeResourceValue} from '@/utils/resource';
import {createSubmitGuard} from '@/utils/submit-guard';
import {sanitizeInternalReturnUrl} from '@/core/services/auth-navigation';
import {api} from '@convex/_generated/api';
import {type Id} from '@convex/_generated/dataModel';
import {type EventDetail} from '@/core/models/event.types';
import {
  areAllTicketTierSalesStopped,
  type TicketTierId,
} from '@shared/domain/ticket-tier';
import {EVENT_VISIBILITY} from '@shared/domain/event-visibility';
import {BraDarkMode, EDarkModes} from '@ui/services/dark-mode';
import {ContactCommunityDialogComponent} from './contact-community-dialog.component';
import {EventDetailsSidebarFocusService} from './event-details-sidebar-focus.service';
import {EventTicketStatusComponent} from './event-ticket-status.component';
import {awaitCheckoutSettlement} from './checkout-settlement';
import {CheckoutStore} from './checkout-store';
import {
  getContactDialogDescription,
  getVettedOnlyMessage,
} from './event-details-copy';
import {EventDatePipe} from '@/utils/event-date.pipe';
import {EventEndTimePipe} from '@/utils/event-end-time.pipe';

type EventOrganizer = NonNullable<EventDetail['organizer']>;

@Component({
  selector: 'app-event-details',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    EventDatePipe,
    EventEndTimePipe,
    RouterLink,
    NgOptimizedImage,
    ZardButtonComponent,
    ZardIconComponent,
    ZardSkeletonComponent,
    EmptyStateComponent,
    BraCommunityAvatarComponent,
    BraCodeOfConductLinkComponent,
    CheckoutSidebarComponent,
    EventTicketStatusComponent,
  ],
  providers: [EventDetailsSidebarFocusService, CheckoutStore],
  templateUrl: './event-details.component.html',
})
export class EventDetailsComponent {
  private readonly destroyRef = inject(DestroyRef);
  route = inject(ActivatedRoute);
  router = inject(Router);
  auth = inject(AuthService);
  paymentService = inject(PaymentService);
  appsService = inject(ApplicationsService);
  communitiesService = inject(CommunitiesService);
  stripeConfig = inject<StripeConfig>(STRIPE_CONFIG);
  dialogService = inject(BraDialogService);
  resaleService = inject(ResaleService);
  private readonly darkMode = inject(BraDarkMode);
  private readonly sidebarFocus = inject(EventDetailsSidebarFocusService);
  readonly checkoutStore = inject(CheckoutStore);
  protected readonly EVENT_VISIBILITY = EVENT_VISIBILITY;
  readonly id = input.required<string>();
  readonly buy = input<string>();
  private readonly eventId = computed(() => this.id() as Id<'events'>);

  private isPrivilegedUser(): boolean {
    return this.auth.userRole() === 'root_admin';
  }

  /**
   * Guest session whose open orders the server counts as this buyer's own in
   * availability: the session of the guest's latest email entry, or the one a
   * resume link carries. Signed-in buyers are identified by their account.
   */
  private readonly availabilityGuestToken = computed(() =>
    this.auth.user()
      ? null
      : (this.checkoutStore.holdOwnerGuestToken() ??
        this.resumeGuestSessionToken() ??
        null),
  );

  private readonly queries = injectQueries(() => {
    const guestSessionToken = this.availabilityGuestToken();
    return {
      event: {
        query: api.events.public.get,
        args: {id: this.eventId()},
      },
      availability: {
        query: api.events.public.getAvailability,
        args: {
          eventId: this.eventId(),
          now: Math.floor(Date.now() / 60000) * 60000,
          ...(guestSessionToken ? {guestSessionToken} : {}),
        },
      },
    };
  });

  private readonly organizerResource = resource({
    params: () => {
      if (this.event()?.organizer !== undefined) {
        return undefined;
      }

      const user = this.auth.user();
      const organizerId = this.event()?.organizerId;
      return user && organizerId ? {organizerId} : undefined;
    },
    loader: async ({params}): Promise<EventOrganizer | null> => {
      if (!params?.organizerId) return null;
      try {
        const community = await this.communitiesService.get(params.organizerId);
        if (!community) return null;
        return {
          _id: community._id,
          name: community.name,
          slug: community.slug,
          logoUrl: community.logoUrl,
          email: community.email,
          contactInfo: community.contactInfo,
          codeOfConduct: community.codeOfConduct,
        };
      } catch (e) {
        logger.error('Error loading organizer', e);
        return null;
      }
    },
  });

  private readonly appStatusRequestParams = computed(
    () => {
      const evt = this.event();
      const user = this.auth.user();
      const organizerId = evt?.organizerId;

      if (!evt || !user?._id || !organizerId) {
        return null;
      }

      return {userId: user._id, organizerId};
    },
    {
      equal: (prev, curr) =>
        prev?.userId === curr?.userId &&
        prev?.organizerId === curr?.organizerId,
    },
  );

  readonly appStatusResource = resource<
    Application | null,
    {userId: string; organizerId: Id<'organizers'>} | null
  >({
    params: () => this.appStatusRequestParams(),
    loader: async ({params}): Promise<Application | null> => {
      if (!params) {
        return null;
      }

      try {
        return await this.appsService.getMyApplicationForOrganizer(
          params.organizerId,
        );
      } catch (error: unknown) {
        logger.error('Error loading application status', error);
        throw error;
      }
    },
  });
  private readonly trustScope = computed(() => this.auth.user()?._id ?? null);
  private readonly trustQuery = injectScopedQuery(
    api.communities.trust_links.checkUserTrust,
    this.trustScope,
    () => {
      // Read through the memoized `event` computed rather than
      // `queries.results().event` directly: `results()` emits a new object on
      // every settle of any key (event OR availability), so reading it here
      // would re-run this argsFn — and resubscribe the trust query — on every
      // availability push. The `event` computed is Object.is-stable across
      // availability-only updates, preserving the original narrow dependency
      // on the event document alone.
      const event = this.event();
      if (event?.visibility === EVENT_VISIBILITY.PUBLIC) return skipToken;
      if (!event) return skipToken;
      return {
        organizerId: event.organizerId,
      };
    },
  );
  readonly trustResult = computed(() => {
    const queryData = this.trustQuery.data();
    if (queryData !== undefined) return queryData;
    if (this.isPrivilegedUser()) {
      return {trusted: true as const, source: 'direct' as const, via: null};
    }
    return null;
  });
  readonly event = computed<EventDetail | null>(
    () => this.queries.results().event ?? null,
  );
  readonly hasLoadError = computed(
    () =>
      !!this.queries.errors().event ||
      !!this.queries.errors().availability ||
      !!this.organizerResource.error() ||
      !!this.appStatusResource.error(),
  );
  readonly eventNotFound = computed(
    () => !this.loading() && !this.hasLoadError() && !this.event(),
  );
  readonly organizer = computed(() => {
    const eventOrganizer = this.event()?.organizer;
    if (eventOrganizer !== undefined) {
      return eventOrganizer ?? null;
    }

    return safeResourceValue(this.organizerResource) ?? null;
  });
  readonly applicationStatus = computed(
    () => safeResourceValue(this.appStatusResource)?.status ?? null,
  );
  readonly loading = computed(() => {
    // Availability resubscribes when the guest session changes. Keep showing
    // the last result meanwhile instead of the page skeleton; a new event
    // reloads the event query too, which still shows it.
    const statuses = this.queries.statuses();
    const eventPending = statuses.event === 'pending';
    const availabilityPending =
      statuses.availability === 'pending' &&
      (eventPending || this.queries.results().availability === undefined);
    if (eventPending || availabilityPending) {
      return true;
    }

    return (
      this.event()?.organizer === undefined &&
      this.organizerResource.isLoading()
    );
  });

  readonly availability = computed(
    () => this.queries.results().availability ?? null,
  );

  readonly remainingTickets = computed(() => {
    const avail = this.availability();
    if (avail && 'remainingTickets' in avail) {
      return avail.remainingTickets as number;
    }
    return null;
  });

  readonly ticketSalesStatus = computed(() => {
    const avail = this.availability();
    if (avail) return avail.ticketSalesStatus ?? 'active';
    return this.event()?.ticketSalesStatus ?? 'active';
  });

  /**
   * Sold out for this buyer. The server counts their own open orders as
   * released, so a hold they left behind does not sell the event out to them.
   */
  readonly isSoldOut = computed(() => this.availability()?.isSoldOut ?? false);
  /**
   * Every tier's sales are stopped. The server then reports the event sold
   * out (which opens resale), but buyers should read that sales ended.
   */
  readonly allTiersSalesStopped = computed(() =>
    areAllTicketTierSalesStopped(this.event()?.ticketTiers ?? []),
  );
  private readonly noSoldOutTiers: readonly TicketTierId[] = [];
  readonly soldOutTierIds = computed(
    () => this.availability()?.soldOutTierIds ?? this.noSoldOutTiers,
  );
  private readonly noTierRemaining: Readonly<Record<TicketTierId, number>> = {};
  readonly tierRemaining = computed(
    () => this.availability()?.tierRemaining ?? this.noTierRemaining,
  );
  readonly userTicketCount = computed(
    () => this.availability()?.userTicketCount ?? 0,
  );
  /** Listed resale tickets, counting one the buyer's own order has pending. */
  readonly resaleAvailable = computed(
    () => this.availability()?.resaleAvailable ?? 0,
  );
  readonly resaleAvailableCapped = computed(
    () => this.availability()?.resaleAvailableCapped ?? false,
  );
  private readonly noLockedTiers: readonly TicketTierId[] = [];
  /** Tiers the buyer sees but may not buy: for vetted members only. */
  private readonly lockedTierIds = computed(
    () => this.availability()?.lockedTierIds ?? this.noLockedTiers,
  );
  /** Tiers the buyer can get on resale; null while availability is unknown. */
  private readonly resaleTierIds = computed(
    () => this.availability()?.resaleTierIds ?? null,
  );
  readonly resaleEnabled = computed(
    () => this.availability()?.resaleEnabled ?? false,
  );
  private readonly _optimisticSubscriptionOverride = signal<boolean | null>(
    null,
  );
  readonly isSubscribedToResale = computed(() => {
    const override = this._optimisticSubscriptionOverride();
    if (override !== null) return override;
    return this.availability()?.isSubscribedToResaleNotifications ?? false;
  });
  readonly isSubscribing = signal(false);
  readonly isUnsubscribing = signal(false);

  readonly canSeeResale = computed(() => {
    const evt = this.event();
    if (!evt || evt.visibility === EVENT_VISIBILITY.PUBLIC) return true;
    return this.availability()?.purchaseAccess.allowed ?? false;
  });

  readonly checkoutBlockedByVetting = computed(() => {
    const evt = this.event();
    if (!evt || evt.visibility === EVENT_VISIBILITY.PUBLIC) return false;
    return !(this.availability()?.purchaseAccess.allowed ?? false);
  });
  readonly isResalePurchase = this.checkoutStore.isResalePurchase;
  readonly isPaymentSidebarOpen = signal(false);
  readonly guestEmailSubmitting = this.checkoutStore.guestEmailSubmitting;
  readonly initialized = signal(false);
  readonly guestEmail = this.checkoutStore.guestEmail;
  readonly buyerEmail = this.checkoutStore.buyerEmail;
  readonly guestSessionToken = this.checkoutStore.guestSessionToken;
  readonly guestTermsAccepted = this.checkoutStore.guestTermsAccepted;

  private readonly queryParamMap = toSignal(this.route.queryParamMap, {
    requireSync: true,
  });

  readonly magicLinkToken = computed(
    () => this.queryParamMap().get('token') ?? undefined,
  );

  readonly resumeGuestEmail = computed(
    () => this.queryParamMap().get('resumeGuestEmail') ?? undefined,
  );

  readonly resumeGuestSessionToken = computed(
    () => this.queryParamMap().get('resumeGuestSessionToken') ?? undefined,
  );
  readonly paymentStatus = this.checkoutStore.paymentStatus;
  readonly paymentErrorMessage = this.checkoutStore.paymentErrorMessage;
  readonly ticketQuantity = this.checkoutStore.ticketQuantity;
  private readonly initializedEventId = signal<string | null>(null);
  readonly checkoutQuantity = this.checkoutStore.checkoutQuantity;
  readonly selectedTier = this.checkoutStore.selectedTier;
  /** Tiers the checkout lists, keeping the tier of an open checkout. */
  readonly ticketTiers = this.checkoutStore.ticketTiers;
  readonly soldOutTierIdSet = this.checkoutStore.soldOutTierIds;
  readonly salesStoppedTierIdSet = this.checkoutStore.salesStoppedTierIds;
  readonly customAmount = this.checkoutStore.customAmount;
  readonly amountError = this.checkoutStore.amountError;
  readonly amountUnparseable = this.checkoutStore.amountUnparseable;
  private paymentGuard = createSubmitGuard();
  readonly activeOrderId = this.checkoutStore.activeOrderId;
  readonly activeCheckoutSessionId = this.checkoutStore.activeCheckoutSessionId;
  readonly stripeResetKey = this.checkoutStore.stripeResetKey;
  readonly activeConnectedAccountId =
    this.checkoutStore.activeConnectedAccountId;
  readonly checkoutLocked = this.checkoutStore.checkoutLocked;
  readonly unitAmount = this.checkoutStore.unitAmount;
  readonly totalAmount = this.checkoutStore.totalAmount;

  readonly lockedTierIdSet = this.checkoutStore.lockedTierIds;
  /**
   * The locked tiers once availability for this event and viewer has loaded,
   * or `null` before then, so tier cards never mark a tier as the buyer's
   * from missing or stale availability.
   */
  readonly loadedLockedTierIds = computed<ReadonlySet<TicketTierId> | null>(
    () =>
      this.queries.isLoading() || this.availability() === null
        ? null
        : this.lockedTierIdSet(),
  );
  /** Why only vetted-only tickets are left for this buyer, or `null`. */
  readonly vettedOnlyReason = this.checkoutStore.vettedOnlyReason;
  /**
   * Every tier this buyer sees is sold out or stopped and no locked tier is on
   * sale, even if the server has not reported the event sold out (see
   * {@link CheckoutStore.nothingLeftReason}).
   */
  private readonly nothingLeftReason = this.checkoutStore.nothingLeftReason;

  /**
   * Sold out for this buyer: the server says so, or nothing they see is
   * left. Drives the sold-out or sales-ended banner and hides the buy button.
   */
  readonly soldOutForViewer = computed(
    () =>
      !this.checkoutStore.noTiersVisible() &&
      (this.isSoldOut() || this.nothingLeftReason() !== null),
  );

  /**
   * The server reports the event sold out and this buyer sees a tier. With no
   * tier visible the server also reports sold out, but the page says nothing
   * is on sale instead (see {@link noTicketsOnSale}).
   */
  private readonly soldOutWithTiers = computed(
    () => this.isSoldOut() && !this.checkoutStore.noTiersVisible(),
  );

  /**
   * Resale and its alerts open only when the server reports the event sold
   * out. When only this page's own check found nothing left, or the buyer
   * sees no tier, the banner offers neither.
   */
  readonly bannerResaleEnabled = computed(
    () => this.soldOutWithTiers() && this.resaleEnabled(),
  );
  readonly bannerResaleAvailable = computed(() =>
    this.soldOutWithTiers() ? this.resaleAvailable() : 0,
  );

  private readonly hasPurchaseAccess = computed(
    () => this.availability()?.purchaseAccess.allowed ?? false,
  );
  private readonly salesActive = computed(
    () =>
      this.ticketSalesStatus() === 'active' ||
      this.ticketSalesStatus() === null,
  );

  readonly canBuyTickets = computed(() => {
    const evt = this.event();
    if (!evt) return false;

    const notSoldOut = !this.isSoldOut();
    // Nothing the buyer could pick: the tiers left are vetted-only, every
    // tier is hidden from them, or every tier they see is sold out or
    // stopped. Resale offers only tiers they can buy.
    const somethingToPick =
      this.isResalePurchase() ||
      (this.vettedOnlyReason() === null &&
        this.nothingLeftReason() === null &&
        !this.checkoutStore.noTiersVisible());
    return (
      this.hasPurchaseAccess() &&
      this.salesActive() &&
      (notSoldOut || this.isResalePurchase()) &&
      somethingToPick
    );
  });

  /** Copy for {@link vettedOnlyReason}, or `null`. */
  readonly vettedOnlyMessage = computed(() => {
    const reason = this.vettedOnlyReason();
    return reason === null
      ? null
      : getVettedOnlyMessage(
          reason,
          this.checkoutStore.vettedOnlyRates() ?? undefined,
        );
  });

  /**
   * The tickets left are for vetted members and this buyer is not one yet:
   * the action bar shows how to become one instead of a buy button.
   */
  readonly vettedTiersGateMessage = computed<string | null>(() => {
    const message = this.vettedOnlyMessage();
    if (
      message === null ||
      !this.availability() ||
      !this.hasPurchaseAccess() ||
      !this.salesActive() ||
      this.limitReached()
    ) {
      return null;
    }
    return message;
  });

  /**
   * The buyer can see no tier: every one is for vetted members only and
   * hidden. Says nothing is on sale, without hinting that hidden tiers exist.
   * The server reports such an event sold out for this buyer (no stock in any
   * tier they see), so `isSoldOut` is ignored here: no sold-out banner and no
   * resale, as if the hidden tiers did not exist.
   */
  readonly noTicketsOnSale = computed(
    () =>
      this.availability() !== null &&
      this.checkoutStore.noTiersVisible() &&
      this.hasPurchaseAccess() &&
      this.salesActive(),
  );

  /** The signed-in buyer has a vetting application waiting on review. */
  readonly vettingApplicationPending = computed(
    () => this.auth.user() !== null && this.applicationStatus() === 'pending',
  );

  readonly limitReached = computed(() => {
    const evt = this.event();
    if (!evt) return false;
    return this.userTicketCount() >= (evt.maxTicketsPerUser ?? 4);
  });
  readonly maxTickets = this.checkoutStore.maxTickets;
  readonly isAtMaxTickets = this.checkoutStore.isAtMaxTickets;
  readonly maxTicketsLimitingTier = this.checkoutStore.maxTicketsLimitingTier;

  constructor() {
    this.checkoutStore.bind({
      event: this.event,
      remainingTickets: this.remainingTickets,
      userTicketCount: this.userTicketCount,
      resaleEnabled: this.resaleEnabled,
      resaleAvailable: this.resaleAvailable,
      isSoldOut: this.isSoldOut,
      soldOutTierIds: this.soldOutTierIds,
      tierRemaining: this.tierRemaining,
      resaleTierIds: this.resaleTierIds,
      lockedTierIds: this.lockedTierIds,
    });

    const initializationRenderRef: AfterRenderRef = afterNextRender({
      read: () => {
        this.initialized.set(true);
      },
    });

    this.destroyRef.onDestroy(() => {
      initializationRenderRef.destroy();
    });

    effect(() => {
      const evt = this.event();
      if (!evt || this.loading()) {
        return;
      }

      if (this.initializedEventId() === evt._id) {
        return;
      }

      untracked(() => {
        const previousEventId = this.initializedEventId();
        if (previousEventId !== null && previousEventId !== evt._id) {
          this.isPaymentSidebarOpen.set(false);
          this._optimisticSubscriptionOverride.set(null);
          this.resetPaymentForm();
        }
        this.initializedEventId.set(evt._id);
      });
    });

    effect(() => {
      const evt = this.event();
      const avail = this.availability();
      const buy = this.buy();

      if (!evt || !avail || this.loading() || buy !== 'true') {
        return;
      }
      const canBuy = this.canBuyTickets();
      const limitHit = this.limitReached();
      const isSidebarOpen = untracked(() => this.isPaymentSidebarOpen());
      const paymentStatus = untracked(() => this.paymentStatus());
      if (isSidebarOpen || paymentStatus !== 'idle') {
        return;
      }

      untracked(() => {
        logger.debug('[EventDetails] buy=true check', {buy, canBuy, limitHit});

        if (canBuy && !limitHit) {
          void this.openPaymentSidebar(false);
          return;
        }

        logger.warn(
          '[EventDetails] Preventing checkout opening via buy=true param',
          {
            canBuy,
            limitHit,
          },
        );
        this.closePaymentSidebar();
      });
    });
    effect(() => {
      const buy = this.buy();
      if (buy === 'true') return;

      const isSidebarOpen = untracked(() => this.isPaymentSidebarOpen());
      if (!isSidebarOpen) return;

      untracked(() => {
        this.isPaymentSidebarOpen.set(false);
        this.checkoutStore.resetSidebarState();
        this.sidebarFocus.restoreTrigger();
      });
    });
    effect(() => {
      const resumeEmail = this.resumeGuestEmail();
      const resumeSessionToken = this.resumeGuestSessionToken();
      if (!resumeEmail || !resumeSessionToken) return;

      this.paymentService.rememberGuestSessionToken(
        resumeEmail,
        resumeSessionToken,
      );
    });
  }

  navigateToLogin(): void {
    void this.router.navigate(['/login'], {
      queryParams: {returnUrl: sanitizeInternalReturnUrl(this.router.url)},
    });
  }

  async onGuestEmailCollected(email: string): Promise<void> {
    // One request per sidebar opening. Closing, resetting, or switching
    // events drops it, so its answer is ignored and the next opening can
    // submit again.
    const request = this.checkoutStore.beginGuestEmailSubmission();
    if (request === null) return;
    try {
      const {sessionToken} = await this.paymentService.initiateGuestSession(
        email,
        this.magicLinkToken(),
        this.eventId(),
      );
      if (!this.checkoutStore.isCurrentGuestEmailSubmission(request)) return;
      this.checkoutStore.setGuestSession(email, sessionToken);
    } catch (error: unknown) {
      if (!this.checkoutStore.isCurrentGuestEmailSubmission(request)) return;
      // Never render error.message: prod Convex redacts it to "Server Error"
      // for every error type and carries the payload only on error.data.
      this.paymentStatus.set('error');
      this.paymentErrorMessage.set(
        extractPaymentErrorMessage(
          error,
          'Could not start guest checkout. Please try again.',
        ),
      );
    } finally {
      this.checkoutStore.endGuestEmailSubmission(request);
    }
  }

  onGuestTermsAcceptedChange(accepted: boolean): void {
    this.checkoutStore.setGuestTermsAccepted(accepted);
  }

  onSidebarOpenChange(isOpen: boolean): void {
    if (!isOpen) {
      this.closePaymentSidebar();
    } else {
      this.isPaymentSidebarOpen.set(true);
    }
  }

  contactOrganizer(): void {
    const org = this.organizer();
    if (!org) return;

    this.dialogService.create({
      zTitle: `Contact ${org.name}`,
      zDescription: getContactDialogDescription(org),
      zContent: ContactCommunityDialogComponent,
      zData: {
        eventTitle: this.event()?.title,
        organizerName: org.name,
        organizerEmail: org.email,
        organizerContactInfo: org.contactInfo,
      },
      zHideFooter: true,
      zWidth: 'min(34rem, calc(100vw - 2rem))',
    });
  }

  openPaymentSidebar(updateUrl = true) {
    if (!this.canBuyTickets() || this.limitReached()) return;
    if (
      this.ticketSalesStatus() === 'paused' ||
      this.ticketSalesStatus() === 'ended'
    ) {
      return;
    }
    if (this.isSoldOut() && !this.isResalePurchase()) {
      return;
    }

    if (this.isResalePurchase()) {
      this.checkoutStore.updateQuantity(0);
    }

    this.sidebarFocus.captureCurrentTrigger();
    this.isPaymentSidebarOpen.set(true);
    this.paymentStatus.set('idle');

    if (updateUrl) {
      void this.router.navigate([], {
        relativeTo: this.route,
        queryParams: {buy: 'true'},
        queryParamsHandling: 'merge',
      });
    }
  }

  closePaymentSidebar() {
    this.isPaymentSidebarOpen.set(false);
    this.checkoutStore.closeCheckout();
    this.sidebarFocus.restoreTrigger();
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {buy: null},
      queryParamsHandling: 'merge',
    });
  }

  resetPaymentForm() {
    this.checkoutStore.resetPaymentForm();
  }

  updateQuantity(delta: number) {
    this.checkoutStore.updateQuantity(delta);
  }

  selectTier(tierId: TicketTierId) {
    this.checkoutStore.selectTier(tierId);
  }

  onSliderChange(amountCents: number) {
    this.checkoutStore.updateCustomAmountFromSlider(amountCents);
  }

  onCustomAmountInput(value: string): void {
    this.checkoutStore.updateCustomAmountFromInput(value);
  }
  createCheckoutSession = async (): Promise<{
    clientSecret: string;
    connectedAccountId: string | null;
    orderId: string;
  } | null> => {
    const evt = this.event();
    if (!evt) throw new Error('Event not found');
    const amountError = this.amountError();
    if (amountError) {
      throw new Error(amountError);
    }

    const checkoutTheme =
      this.darkMode.themeMode() === EDarkModes.DARK ? 'dark' : 'light';

    // Lock the priced selection (quantity/tier/amount controls) the instant
    // session creation starts so the buyer cannot drift it during the
    // order-open + Stripe round trip. On success setActiveCheckoutSession keeps
    // it locked via the active session id; the finally releases the in-flight
    // flag either way so an error/cancel re-enables the controls.
    //
    // The commitment is what gets submitted and what the checkout keeps
    // showing, so an organizer edit mid-checkout cannot split the two.
    const creation = this.checkoutStore.beginSessionCreation();
    try {
      const committed = creation.commitment;
      if (!committed) throw new Error('Choose a ticket tier');
      const tier = committed.tier.id;
      const amount = committed.unitAmount * committed.quantity;

      if (!this.auth.user()) {
        // The server sells resale only to signed-in buyers (and only shows
        // them resale stock), so a guest checkout is always primary.
        if (committed.isResale) {
          throw new Error('Sign in to buy a resale ticket');
        }
        const sessionToken = creation.guestSessionToken;
        if (!sessionToken) throw new Error('Guest session not initialized');

        const result = await this.paymentService.startGuestCheckoutSession(
          evt._id,
          committed.quantity,
          tier,
          amount,
          sessionToken,
          checkoutTheme,
          this.guestTermsAccepted(),
        );
        if (!this.checkoutStore.setActiveCheckoutSession(creation, result)) {
          return null;
        }
        return {
          clientSecret: result.clientSecret,
          connectedAccountId: result.connectedAccountId,
          orderId: result.orderId,
        };
      }

      const result = committed.isResale
        ? await this.paymentService.startResaleCheckoutSession(
            evt._id,
            tier,
            amount,
            checkoutTheme,
          )
        : await this.paymentService.startPrimaryCheckoutSession(
            evt._id,
            committed.quantity,
            tier,
            amount,
            checkoutTheme,
          );

      if (!this.checkoutStore.setActiveCheckoutSession(creation, result)) {
        return null;
      }
      return {
        clientSecret: result.clientSecret,
        connectedAccountId: result.connectedAccountId,
        orderId: result.orderId,
      };
    } finally {
      this.checkoutStore.endSessionCreation(creation);
    }
  };
  async onStripePaymentConfirmed() {
    const orderId = this.activeOrderId();
    const checkoutSessionId = this.activeCheckoutSessionId();
    if (!orderId || !checkoutSessionId) return;

    const targetEventId = this.eventId();
    const sessionToken =
      this.checkoutStore.activeSessionGuestToken() ??
      (this.auth.user() ? undefined : (this.guestSessionToken() ?? undefined));

    this.paymentStatus.set('processing');

    try {
      const finalState = await awaitCheckoutSettlement({
        paymentService: this.paymentService,
        orderId,
        checkoutSessionId,
        sessionToken,
      });
      if (
        this.eventId() !== targetEventId ||
        this.activeOrderId() !== orderId
      ) {
        return;
      }
      if (finalState === 'completed') {
        this.paymentService.triggerRefresh();
        this.paymentStatus.set('success');
        return;
      }

      if (finalState === 'released') {
        this.paymentStatus.set('error');
        this.paymentErrorMessage.set(
          'Your reservation expired or could not be completed. If you were charged, Stripe will refund it automatically.',
        );
        return;
      }

      this.paymentStatus.set('error');
      this.paymentErrorMessage.set(
        'Your payment is still being confirmed. Please refresh your tickets shortly.',
      );
    } catch (error: unknown) {
      if (
        this.eventId() !== targetEventId ||
        this.activeOrderId() !== orderId
      ) {
        return;
      }
      this.paymentStatus.set('error');
      this.paymentErrorMessage.set(extractPaymentErrorMessage(error));
    }
  }
  retryPayment() {
    this.checkoutStore.retryPayment();
  }
  onStripePaymentError(message: string) {
    this.checkoutStore.setPaymentError(message);
  }

  async onFreeTicketClaimed() {
    await this.paymentGuard.guard(async () => {
      const evt = this.event();
      if (!evt) return;
      if (this.totalAmount() > 0) return;
      // A free claim opens a primary order; the server would refuse it on a
      // sold-out event, and resale has no free path.
      if (this.isResalePurchase()) return;
      // A below-minimum custom amount can collapse totalAmount to 0 but leaves
      // a validation error set. Never route that through the free-claim path:
      // the backend rejects it as below the tier minimum.
      if (this.amountError()) return;
      // Pins what is claimed, so an organizer repricing the tier while the
      // claim is in flight cannot flip the confirmation to paid copy.
      const claim = this.checkoutStore.beginFreeClaim();
      if (!claim) return;
      const committed = claim.commitment;
      const targetEventId = evt._id;
      const tier = committed.tier.id;

      try {
        if (!this.auth.user()) {
          const sessionToken = this.guestSessionToken();
          if (!sessionToken) throw new Error('Guest session token missing');
          await this.paymentService.claimFreeTicketAsGuest(
            targetEventId,
            committed.quantity,
            tier,
            sessionToken,
            this.guestTermsAccepted(),
          );
        } else {
          await this.paymentService.claimFreeTicket(
            targetEventId,
            committed.quantity,
            tier,
          );
        }
        // The tickets exist now, whatever the sidebar shows.
        this.paymentService.triggerRefresh();
        // Closing checkout mid-claim drops the claim: its outcome must not
        // replace a checkout opened since.
        if (!this.checkoutStore.isCurrentFreeClaim(claim)) return;
        this.paymentStatus.set('success');
      } catch (error: unknown) {
        if (!this.checkoutStore.isCurrentFreeClaim(claim)) return;
        this.paymentStatus.set('error');
        this.paymentErrorMessage.set(extractPaymentErrorMessage(error));
      }
    });
  }

  async subscribeToResaleNotifications() {
    const eventId = this.event()?._id;
    if (!eventId || this.isSubscribing() || this.isSubscribedToResale()) return;

    this.isSubscribing.set(true);
    try {
      await this.resaleService.subscribeToResaleNotifications(eventId);
      this._optimisticSubscriptionOverride.set(true);
      toast.success(
        "You'll be notified when a resale ticket becomes available",
      );
    } catch (err: unknown) {
      toast.error(extractErrorMessage(err));
      logger.error('Failed to subscribe to resale notifications', err);
    } finally {
      this.isSubscribing.set(false);
    }
  }

  async unsubscribeFromResaleNotifications() {
    const eventId = this.event()?._id;
    if (!eventId || this.isUnsubscribing() || !this.isSubscribedToResale())
      return;

    this.isUnsubscribing.set(true);
    try {
      await this.resaleService.unsubscribeFromResaleNotifications(eventId);
      this._optimisticSubscriptionOverride.set(false);
      toast.success('You will no longer receive resale notifications');
    } catch (err: unknown) {
      toast.error(extractErrorMessage(err));
      logger.error('Failed to unsubscribe from resale notifications', err);
    } finally {
      this.isUnsubscribing.set(false);
    }
  }
}
