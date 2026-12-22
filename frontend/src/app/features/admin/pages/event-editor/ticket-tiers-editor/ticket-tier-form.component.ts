import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  type ElementRef,
  inject,
  Injector,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {BraInputAffixComponent} from '@ui/components/primitives/input-affix/input-affix.component';
import {ZardProgressBarComponent} from '@ui/components/primitives/progress-bar/progress-bar.component';
import {BraRuleHeadingComponent} from '@ui/components/primitives/rule-heading/rule-heading.component';
import {
  BraSegmentedControlComponent,
  type BraSegmentedOption,
} from '@ui/components/primitives/segmented-control/segmented-control.component';
import {ZardSwitchComponent} from '@ui/components/primitives/switch/switch.component';
import {
  MAX_TICKET_TIER_DESCRIPTION_LENGTH,
  MAX_TICKET_TIER_DETAILS_LENGTH,
  MAX_TICKET_TIER_NAME_LENGTH,
  type TicketTierPricing,
  type TicketTierValidationError,
} from '@shared/domain/ticket-tier';
import {
  PLATFORM_FEE_PERCENT,
  STRIPE_FIXED_CENTS,
  STRIPE_RATE,
} from '@shared/pricing/fees';
import {
  describeTicketTierDraftPricing,
  describeTicketTierDraftTake,
  parseTicketTierDraftLimit,
  SALES_NOT_COUNTED,
  ticketTierLimitWarnings,
  ticketTierPricingProblem,
  type TicketTierDraft,
  type TicketTierDraftTextField,
  type TicketTierPriceField,
} from '../event-editor.form-model';

/** Inputs of the tier form that can carry an error. */
export type TicketTierFormField =
  TicketTierPriceField | 'name' | 'limit' | 'description' | 'details';

const PRICE_FIELDS: ReadonlySet<TicketTierFormField> = new Set([
  'price',
  'min',
  'default',
  'max',
]);

const PRICING_OPTIONS: readonly BraSegmentedOption<
  TicketTierPricing['kind']
>[] = [
  {value: 'fixed', label: 'one price', testId: 'ticket-tier-kind-fixed'},
  {
    value: 'range',
    label: 'buyer picks the amount',
    testId: 'ticket-tier-kind-range',
  },
];

/**
 * The form inside an open tier row: name, price, sales, and checkout copy.
 * Holds no tier state; every edit is emitted as a new draft, because the row
 * destroys this component when it closes.
 */
@Component({
  selector: 'app-event-ticket-tier-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    BraInputAffixComponent,
    BraRuleHeadingComponent,
    BraSegmentedControlComponent,
    ZardButtonComponent,
    ZardProgressBarComponent,
    ZardSwitchComponent,
  ],
  templateUrl: './ticket-tier-form.component.html',
})
export class EventTicketTierFormComponent {
  readonly tier = input.required<TicketTierDraft>();
  /** Name used in accessible labels ("supporter pricing"). */
  readonly label = input.required<string>();
  /** The list's first validation problem when it is about this tier. */
  readonly error = input<TicketTierValidationError | null>(null);
  /** Tickets sold, or null while the count is not known yet. */
  readonly soldCount = input<number | null>(0);
  readonly canDelete = input(false);
  /** Why "delete tier" is not offered, shown in its place. */
  readonly deleteBlockedReason = input<string | null>(null);
  /** Event capacity, for limit warnings. Null when unknown or invalid. */
  readonly totalTickets = input<number | null>(null);
  /**
   * The event as picked in the editor is public. Only then does "vetted
   * members only" change who can buy the tier.
   */
  readonly eventIsPublic = input(false);
  /** Platform-owned events pay no platform fee. */
  readonly isPlatformOrganizer = input(false);
  /** Fields the organizer has left, whose errors may show. */
  readonly touched = input<ReadonlySet<TicketTierFormField>>(new Set());
  /** Show errors on every field: a save was tried, or the tier was left. */
  readonly revealErrors = input(false);
  readonly inputClasses = input.required<string>();
  readonly errorClasses = input.required<string>();

  readonly tierChange = output<TicketTierDraft>();
  readonly deleteTier = output();
  readonly done = output();
  /** The organizer left a field; its errors may show from now on. */
  readonly fieldTouched = output<TicketTierFormField>();

  protected readonly pricingOptions = PRICING_OPTIONS;
  protected readonly maxNameLength = MAX_TICKET_TIER_NAME_LENGTH;
  protected readonly maxDescriptionLength = MAX_TICKET_TIER_DESCRIPTION_LENGTH;
  protected readonly maxDetailsLength = MAX_TICKET_TIER_DETAILS_LENGTH;

  private readonly injector = inject(Injector);
  private readonly detailsInput =
    viewChild<ElementRef<HTMLTextAreaElement>>('detailsInput');
  private readonly detailsRevealed = signal(false);
  protected readonly detailsShown = computed(
    () => this.detailsRevealed() || this.tier().details !== '',
  );

  protected readonly ids = computed(() => {
    const base = `tier-${this.tier().key}`;
    return {
      name: `${base}-name`,
      price: `${base}-price`,
      min: `${base}-min`,
      max: `${base}-max`,
      default: `${base}-default`,
      limit: `${base}-limit`,
      pay: `${base}-pay`,
      take: `${base}-take`,
      description: `${base}-description`,
      count: `${base}-description-count`,
      details: `${base}-details`,
      detailsCount: `${base}-details-count`,
      limitWarning: `${base}-limit-warning`,
      error: `${base}-error`,
    };
  });

  protected readonly pricing = computed(() =>
    describeTicketTierDraftPricing(this.tier()),
  );
  protected readonly buyersPay = computed(() => {
    const pricing = this.pricing();
    return pricing.complete ? pricing.buyersPay : pricing.message;
  });
  /** What the organizer keeps, or null when there is nothing to show. */
  protected readonly take = computed(() =>
    describeTicketTierDraftTake(this.tier(), {
      isPlatformOrganizer: this.isPlatformOrganizer(),
    }),
  );
  protected readonly takeFees = computed(() => {
    const stripe = `stripe's ${(STRIPE_RATE * 100).toFixed(1)}% + $${(STRIPE_FIXED_CENTS / 100).toFixed(2)}`;
    return this.isPlatformOrganizer()
      ? stripe
      : `${stripe} and the platform's ${PLATFORM_FEE_PERCENT}% fee`;
  });

  /**
   * The reported error and the input it belongs to, once that input was left
   * or errors are revealed. Pricing errors go to the one amount that is wrong.
   */
  private readonly shownError = computed<{
    field: TicketTierFormField;
    message: string;
  } | null>(() => {
    const error = this.error();
    if (!error || error.field === 'tiers') return null;
    let field: TicketTierFormField;
    if (error.field === 'pricing') {
      field =
        ticketTierPricingProblem(this.tier())?.field ??
        (this.tier().pricingKind === 'fixed' ? 'price' : 'min');
    } else {
      field = error.field;
    }
    return this.revealErrors() || this.touched().has(field)
      ? {field, message: error.message}
      : null;
  });

  protected readonly pricingError = computed(() => {
    const shown = this.shownError();
    return shown && PRICE_FIELDS.has(shown.field) ? shown.message : null;
  });

  private readonly limit = computed(() =>
    parseTicketTierDraftLimit(this.tier().limit),
  );
  protected readonly limitWarnings = computed(() =>
    ticketTierLimitWarnings(
      {
        limit: this.limit(),
        soldCount: this.soldCount(),
        salesStopped: this.tier().salesStopped,
      },
      this.totalTickets(),
    ),
  );
  protected readonly soldOut = computed(() => {
    const limit = this.limit();
    const sold = this.soldCount();
    return limit !== null && sold !== null && sold >= limit;
  });
  protected readonly soldText = computed(() => {
    const limit = this.limit();
    const sold = this.soldCount();
    if (sold === null) return SALES_NOT_COUNTED;
    return limit === null ? `${sold} sold` : `${sold} of ${limit} sold`;
  });
  protected readonly soldPercent = computed(() => {
    const limit = this.limit();
    const sold = this.soldCount() ?? 0;
    return limit === null ? 0 : Math.min(100, Math.round((sold / limit) * 100));
  });
  /** A limit and a known count, so the progress bar means something. */
  protected readonly hasLimit = computed(
    () => this.limit() !== null && this.soldCount() !== null,
  );
  protected readonly salesHelp = computed(() => {
    if (this.tier().salesStopped) {
      return 'sales stopped. buyers see this tier as unavailable. tickets already sold stay valid.';
    }
    return this.soldOut()
      ? 'sold out at its limit. raise the limit to sell more.'
      : null;
  });

  /** The shown error message for `field`, or null. */
  fieldError(field: TicketTierFormField): string | null {
    const shown = this.shownError();
    return shown?.field === field ? shown.message : null;
  }

  protected inputClass(field: TicketTierFormField): string {
    return this.fieldError(field)
      ? `${this.inputClasses()} ${this.errorClasses()}`
      : this.inputClasses();
  }

  /**
   * Price inputs point at the error when it is theirs. Otherwise a range points
   * at the buyers-pay line, which shows the error instead of a price while one
   * is up, and one price points at what the organizer gets.
   */
  protected priceDescribedBy(field: TicketTierPriceField): string | null {
    if (this.fieldError(field)) return this.ids().error;
    if (this.pricingError()) return null;
    if (field === 'price') return this.take() ? this.ids().take : null;
    return this.ids().pay;
  }

  protected limitDescribedBy(): string | null {
    const ids = [
      this.fieldError('limit') ? this.ids().error : null,
      this.limitWarnings().length > 0 ? this.ids().limitWarning : null,
    ].filter((id) => id !== null);
    return ids.length > 0 ? ids.join(' ') : null;
  }

  protected touch(field: TicketTierFormField): void {
    if (!this.touched().has(field)) this.fieldTouched.emit(field);
  }

  protected updateField(field: TicketTierDraftTextField, event: Event): void {
    const target = event.target;
    if (
      !(target instanceof HTMLInputElement) &&
      !(target instanceof HTMLTextAreaElement)
    ) {
      return;
    }
    this.patch({[field]: target.value});
  }

  protected patch(change: Partial<TicketTierDraft>): void {
    this.tierChange.emit({...this.tier(), ...change});
  }

  /**
   * Switching kinds carries the amount across when the destination is empty,
   * so flipping fixed → range → fixed does not lose what was typed.
   */
  protected setPricingKind(kind: TicketTierPricing['kind'] | null): void {
    const tier = this.tier();
    if (kind === null || tier.pricingKind === kind) return;
    this.patch(
      kind === 'range'
        ? {
            pricingKind: kind,
            minPrice: tier.minPrice.trim() === '' ? tier.price : tier.minPrice,
          }
        : {
            pricingKind: kind,
            price: tier.price.trim() === '' ? tier.minPrice : tier.price,
          },
    );
  }

  /**
   * Once the organizer is in the details field, clearing it keeps it open, so
   * they can type a replacement without pressing "+ add details" again.
   */
  protected keepDetailsOpen(): void {
    this.detailsRevealed.set(true);
  }

  protected revealDetails(): void {
    this.detailsRevealed.set(true);
    afterNextRender(() => this.detailsInput()?.nativeElement.focus(), {
      injector: this.injector,
    });
  }
}
