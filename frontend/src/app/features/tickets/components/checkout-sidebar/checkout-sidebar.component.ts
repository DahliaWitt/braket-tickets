import {
  afterNextRender,
  Component,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  model,
  runInInjectionContext,
  signal,
  Injector,
  ChangeDetectionStrategy,
  type ElementRef,
  viewChild,
} from '@angular/core';
import {CurrencyPipe, NgTemplateOutlet} from '@angular/common';
import {Router, RouterLink} from '@angular/router';
import {A11yModule} from '@angular/cdk/a11y';
import {form, FormField, required, email} from '@angular/forms/signals';
import {AuthService} from '@/core/services/auth.service';
import {sanitizeInternalReturnUrl} from '@/core/services/auth-navigation';
import {STRIPE_CONFIG, type StripeConfig} from '@/app.tokens';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {ZardInputDirective} from '@ui/components/primitives/input/input.directive';
import {ZardSliderComponent} from '@ui/components/primitives/slider/slider.component';
import {BraCodeOfConductLinkComponent} from '@ui/components/primitives/code-of-conduct-link/code-of-conduct-link.component';
import {readInputValue} from '@ui/utils/dom-event';
import {StripePaymentComponent} from '../stripe-payment/stripe-payment.component';
import {
  amountToSliderValue,
  getSliderControlBounds,
  getTierAmountSlider,
  sliderValueToAmount,
} from './tier-amount-slider';
import type {EventTicketTier, TicketTierId} from '@shared/domain/ticket-tier';
import {BraTicketTierOptionComponent} from '@ui/components/composites/ticket-tier-option/ticket-tier-option.component';
import {BraInputAffixComponent} from '@ui/components/primitives/input-affix/input-affix.component';
import {formatUsdCents} from '@shared/pricing/pricing-summary';
import {EVENT_VISIBILITY} from '@shared/domain/event-visibility';
import {type EventDetail} from '@/core/models/event.types';
import {getTicketTierVettedAccess} from '@/core/utils/ticket-tier-access';
import {rateName} from '@/features/tickets/pages/event-details/event-details-copy';

@Component({
  selector: 'app-checkout-sidebar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CurrencyPipe,
    NgTemplateOutlet,
    RouterLink,
    A11yModule,
    FormField,
    ZardButtonComponent,
    ZardIconComponent,
    ZardInputDirective,
    ZardSliderComponent,
    BraCodeOfConductLinkComponent,
    StripePaymentComponent,
    BraTicketTierOptionComponent,
    BraInputAffixComponent,
  ],
  templateUrl: './checkout-sidebar.component.html',
})
export class CheckoutSidebarComponent {
  // Services
  auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);
  stripeConfig = inject<StripeConfig>(STRIPE_CONFIG);

  // Guest inputs/outputs
  readonly isGuest = input(false);
  readonly guestEmail = input<string | null>(null);
  readonly guestEmailSubmitting = input(false);
  readonly guestEmailCollected = output<string>();

  // Guest terms-of-service assent (BRA-455) — parent owns the state
  readonly termsAccepted = input(false);
  readonly termsAcceptedChange = output<boolean>();

  // Guest email form state
  private readonly guestEmailSubmitted = signal(false);
  private readonly guestEmailModel = signal({email: ''});
  readonly guestEmailForm = form(this.guestEmailModel, (f) => {
    required(f.email);
    email(f.email);
  });

  // State inputs — parent owns all state
  readonly event = input.required<EventDetail>();
  readonly isOpen = model.required<boolean>();
  readonly initialized = input.required<boolean>();
  readonly paymentStatus = input.required<
    'idle' | 'processing' | 'success' | 'error'
  >();
  readonly paymentErrorMessage = input.required<string | null>();
  readonly ticketQuantity = input.required<number>();
  /**
   * Tiers to list, in display order, or `null` to list the event's own. The
   * page passes its checkout's list, which keeps the tier of an open checkout
   * after the live event stops carrying it.
   */
  readonly ticketTiers = input<readonly EventTicketTier[] | null>(null);
  /** Tier being bought; `null` only when no tier can be chosen. */
  readonly selectedTier = input.required<EventTicketTier | null>();
  /** Tiers shown as sold out and not selectable. */
  readonly soldOutTierIds = input<ReadonlySet<TicketTierId>>(new Set());
  /** Tiers whose sales the organizer stopped, shown as ended and not selectable. */
  readonly salesStoppedTierIds = input<ReadonlySet<TicketTierId>>(new Set());
  /**
   * Tiers shown as for vetted members only: priced, but not selectable.
   * `null` while availability for this event and viewer has not loaded: then
   * no tier is marked as the buyer's own vetted-only rate.
   */
  readonly lockedTierIds = input<ReadonlySet<TicketTierId> | null>(null);
  readonly purchaseBlockedByVetting = input(false);
  /**
   * Set when the only tickets left are for vetted members: replaces the
   * event-level vetting copy in the blocked panel.
   */
  readonly vettedOnlyMessage = input<string | null>(null);
  /** The signed-in buyer's vetting application is waiting on review. */
  readonly vettingApplicationPending = input(false);
  /** Amount chosen for a range tier, in cents. */
  readonly customAmount = input.required<number>();
  /** Why the selection cannot be submitted, or `null`. */
  readonly amountError = input.required<string | null>();
  /**
   * The typed amount is not a number, so `unitAmount` and `totalAmount` are
   * stale and the totals show a dash instead.
   */
  readonly amountUnparseable = input(false);
  readonly unitAmount = input.required<number>();
  readonly totalAmount = input.required<number>();
  readonly maxTickets = input.required<number>();
  readonly isAtMaxTickets = input.required<boolean>();
  /** The selected tier when its own limit, not the per-person maximum, caps the quantity. */
  readonly maxTicketsLimitingTier = input<EventTicketTier | null>(null);
  readonly checkoutLocked = input<boolean>(false);
  readonly checkoutSessionFetcher = input.required<
    () => Promise<{
      clientSecret: string;
      connectedAccountId?: string | null;
      orderId?: string | null;
    } | null>
  >();
  /**
   * Connected account id when the active order is a direct charge. Null
   * for platform-owned events. Forwarded to the embedded Stripe payment
   * component so Stripe.js initializes with the correct
   * `{stripeAccount}` option.
   */
  readonly connectedAccountId = input<string | null>(null);
  readonly buyerEmail = input<string | null>(null);
  readonly stripeResetKey = input<number>(0);
  readonly isResalePurchase = input(false);
  private readonly closeButtonRef =
    viewChild.required<ElementRef<HTMLButtonElement>>('closeButton');

  // Action outputs — child notifies parent of user actions
  closeRequested = output();
  quantityChanged = output<number>();
  tierSelected = output<TicketTierId>();
  /** Amount picked on the range-tier slider, in cents. */
  sliderChanged = output<number>();
  customAmountInput = output<string>();
  paymentConfirmed = output();
  paymentError = output<string>();
  freeTicketClaimed = output();
  retryPayment = output();

  constructor() {
    effect((onCleanup) => {
      if (!this.isOpen()) {
        return;
      }

      runInInjectionContext(this.injector, () => {
        const focusRenderRef = afterNextRender({
          write: () => {
            if (!this.isOpen()) {
              return;
            }

            this.closeButtonRef().nativeElement.focus();
          },
        });

        onCleanup(() => focusRenderRef.destroy());
      });
    });
  }

  // Guest email form helpers
  protected isGuestEmailInvalid(): boolean {
    const field = this.guestEmailForm.email;
    if (typeof field !== 'function') return false;
    const state = field();
    return (state.touched() || this.guestEmailSubmitted()) && state.invalid();
  }

  protected submitGuestEmail(): void {
    if (this.guestEmailSubmitting()) return;
    this.guestEmailSubmitted.set(true);
    const formState = this.guestEmailForm();
    if (formState.invalid()) return;
    const emailValue = this.guestEmailModel().email.trim();
    this.guestEmailCollected.emit(emailValue);
  }

  loginQueryParams(): {returnUrl: string} {
    const currentUrl = sanitizeInternalReturnUrl(this.router.url);

    if (!this.isOpen()) {
      return {returnUrl: currentUrl};
    }

    const returnUrlTree = this.router.parseUrl(currentUrl);
    if (returnUrlTree.queryParams['buy'] !== 'true') {
      returnUrlTree.queryParams = {
        ...returnUrlTree.queryParams,
        buy: 'true',
      };
    }

    return {
      returnUrl: sanitizeInternalReturnUrl(
        this.router.serializeUrl(returnUrlTree),
      ),
    };
  }

  protected handleCustomAmountInput(event: globalThis.Event): void {
    const value = readInputValue(event.target);
    if (value === null) return;
    this.customAmountInput.emit(value);
  }

  protected onTermsToggle(event: globalThis.Event): void {
    const target = event.target;
    if (target instanceof HTMLInputElement) {
      this.termsAcceptedChange.emit(target.checked);
    }
  }

  readonly maxTicketsNotice = computed(() => {
    const remaining = this.maxTickets();
    const limitingTier = this.maxTicketsLimitingTier();
    if (remaining <= 0) {
      if (limitingTier) {
        return `No tickets left in the ${limitingTier.name} tier.`;
      }
      return `You've reached the ticket limit for this event.`;
    }
    if (limitingTier) {
      return `Only ${remaining} left in the ${limitingTier.name} tier.`;
    }
    const base =
      remaining === 1
        ? `You can buy 1 more ticket for this event.`
        : `You can buy up to ${remaining} more tickets for this event.`;
    return this.event().visibility === EVENT_VISIBILITY.PUBLIC
      ? base
      : `${base} Have your friends complete the vetting process.`;
  });

  /**
   * The event's tiers in display order, with what the list needs to render.
   * The selected tier's card is drawn from `selectedTier`, which during an
   * open checkout is the tier as it was when checkout started, so an
   * organizer's edit cannot change the price shown on it.
   */
  readonly tierOptions = computed(() => {
    const selectedTier = this.selectedTier();
    const soldOut = this.soldOutTierIds();
    const stopped = this.salesStoppedTierIds();
    const locked = this.lockedTierIds();
    const visibility = this.event().visibility;
    const tiers = this.ticketTiers() ?? this.event().ticketTiers;
    return tiers.map((liveTier) => {
      const selected = selectedTier !== null && liveTier.id === selectedTier.id;
      const tier = selected ? selectedTier : liveTier;
      return {
        tier,
        selected,
        soldOut: soldOut.has(tier.id),
        salesStopped: stopped.has(tier.id),
        vettedAccess: getTicketTierVettedAccess(visibility, tier, locked),
      };
    });
  });

  /**
   * Locked tiers still on sale. They share one note under the list, with one
   * next step, however many there are. A locked tier that sold out or stopped
   * offers no vetted path, so it does not count.
   */
  readonly lockedOnSaleTiers = computed(() =>
    this.tierOptions()
      .filter(
        (option) =>
          option.vettedAccess === 'locked' &&
          !option.soldOut &&
          !option.salesStopped,
      )
      .map((option) => option.tier),
  );

  /** The note under the tier list about locked tiers, or `null`. */
  readonly lockedTiersNote = computed(() => {
    // The blocked panel below already says it when nothing else is left.
    if (this.purchaseBlockedByVetting()) return null;
    const tiers = this.lockedOnSaleTiers();
    if (tiers.length === 0) return null;
    return tiers.length === 1
      ? `${rateName(tiers[0].name)} is for vetted community members`
      : 'some rates are for vetted community members';
  });

  /** The guest email step's hint about locked rates, or `null`. */
  readonly guestVettedHint = computed(() => {
    const tiers = this.lockedOnSaleTiers();
    if (tiers.length === 0) return null;
    return tiers.length === 1
      ? `${rateName(tiers[0].name)} is for vetted community members. sign in first if you're vetted.`
      : "some rates are for vetted community members. sign in first if you're vetted.";
  });

  /**
   * Highest amount the buyer has had on the selected tier, so the slider of
   * an open-ended range keeps reaching a typed amount after the buyer slides
   * back down. Starts over when the tier changes.
   */
  private readonly sliderReach = linkedSignal<
    {tierId: TicketTierId | null; amount: number},
    number
  >({
    source: () => ({
      tierId: this.selectedTier()?.id ?? null,
      amount: this.customAmount(),
    }),
    computation: (source, previous) =>
      previous && previous.source.tierId === source.tierId
        ? Math.max(previous.value, source.amount)
        : source.amount,
  });

  /** Slider for the selected range tier, or `null` for a fixed-price tier. */
  readonly amountSlider = computed(() => {
    const tier = this.selectedTier();
    if (tier?.pricing.kind !== 'range') return null;
    const slider = getTierAmountSlider(tier.pricing, this.sliderReach());
    return {
      slider,
      bounds: getSliderControlBounds(slider),
      value: amountToSliderValue(slider, this.customAmount()),
      // The control's own value is a dollar or a log position; say the amount.
      valueText: (value: number) =>
        formatUsdCents(sliderValueToAmount(slider, value)),
      label: `Amount for ${tier.name}`,
    };
  });

  /**
   * Paid checkout is blocked because the organizer has not finished payment
   * setup. Not while a checkout is open: its session already exists, and
   * swapping the form out would strand the buyer mid-payment.
   */
  readonly paidCheckoutUnavailable = computed(
    () =>
      !this.checkoutLocked() &&
      this.event().organizerPaymentReady === false &&
      this.totalAmount() > 0 &&
      !this.amountUnparseable(),
  );

  /**
   * The selected tier lets the buyer pay $0, so a free ticket stays possible
   * while paid checkout is unavailable. Resale is never free: there is no
   * free resale path on the server.
   */
  readonly canChooseFreeAmount = computed(() => {
    const tier = this.selectedTier();
    return (
      !this.isResalePurchase() &&
      tier?.pricing.kind === 'range' &&
      tier.pricing.minCents === 0
    );
  });

  /** Lowest amount the typed input should suggest, in dollars. */
  readonly customAmountMinDollars = computed(() => {
    const tier = this.selectedTier();
    return tier?.pricing.kind === 'range' ? tier.pricing.minCents / 100 : 0;
  });

  /** Highest amount the typed input should suggest, in dollars, if bounded. */
  readonly customAmountMaxDollars = computed(() => {
    const tier = this.selectedTier();
    return tier?.pricing.kind === 'range' && tier.pricing.maxCents !== undefined
      ? tier.pricing.maxCents / 100
      : null;
  });

  protected chooseFreeAmount(): void {
    this.sliderChanged.emit(0);
  }

  protected onSliderChange(value: number): void {
    const amountSlider = this.amountSlider();
    if (!amountSlider) return;
    this.sliderChanged.emit(sliderValueToAmount(amountSlider.slider, value));
  }
}
