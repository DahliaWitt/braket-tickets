import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  model,
  output,
} from '@angular/core';
import {
  EVENT_VISIBILITY,
  type EventVisibility,
} from '@shared/domain/event-visibility';
import {
  getTicketTierStartingCents,
  validateTicketTierPricing,
  type TicketTierInput,
} from '@shared/domain/ticket-tier';
import {
  amountToSliderValue,
  getSliderControlBounds,
  getTierAmountSlider,
} from '@/features/tickets/components/checkout-sidebar/tier-amount-slider';
import {BraTicketTierOptionComponent} from '@ui/components/composites/ticket-tier-option/ticket-tier-option.component';
import {
  BraSegmentedControlComponent,
  type BraSegmentedOption,
} from '@ui/components/primitives/segmented-control/segmented-control.component';
import {type EditableEvent} from '@/core/models/event.types';
import {
  canAudienceBuyEvent,
  ticketTierAccessFor,
  type BuyerPreviewAudience,
} from '../ticket-tiers-editor/ticket-tier-visibility';

export interface BuyerPreviewTier {
  /** Draft key; the editor opens this tier when the card is clicked. */
  key: string;
  tier: TicketTierInput;
}

/** Sold counts by saved tier id; a null count is not known yet. */
export type BuyerPreviewTierStats = EditableEvent['ticketTierStats'];

const AUDIENCE_OPTIONS: readonly BraSegmentedOption<BuyerPreviewAudience>[] = [
  {
    value: 'vetted',
    label: 'vetted user',
    testId: 'buyer-preview-audience-vetted',
  },
  {
    value: 'unvetted',
    label: 'not vetted',
    testId: 'buyer-preview-audience-unvetted',
  },
];

const USD = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});

/** Where the slider thumb sits at checkout's starting amount, as a percent. */
export function startingThumbPercent(tier: TicketTierInput): number {
  if (tier.pricing.kind !== 'range') return 0;
  const slider = getTierAmountSlider(tier.pricing);
  const bounds = getSliderControlBounds(slider);
  const value = amountToSliderValue(
    slider,
    getTicketTierStartingCents(tier.pricing),
  );
  const span = bounds.max - bounds.min;
  return span > 0
    ? Math.min(100, Math.max(0, ((value - bounds.min) / span) * 100))
    : 0;
}

/**
 * "What buyers see": the checkout's tier list, drawn from the editor's drafts
 * with the same card checkout uses. Presentational; nothing here submits or
 * pays. Clicking a tier asks the editor to open it.
 */
@Component({
  selector: 'app-event-buyer-preview',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BraSegmentedControlComponent, BraTicketTierOptionComponent],
  host: {class: 'block'},
  template: `
    <div
      class="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2"
    >
      <span
        aria-hidden="true"
        class="font-mono text-2xs tracking-widest text-muted-foreground uppercase"
        >preview as</span
      >
      <bra-segmented-control
        data-testid="buyer-preview-audience"
        [options]="audienceOptions"
        [value]="audience()"
        (valueChange)="setAudience($event)"
        ariaLabel="preview as"
      />
    </div>
    <div
      class="rounded-sm border border-border bg-background p-5"
      data-testid="buyer-preview"
    >
      <div class="mb-5 flex items-baseline justify-between gap-3">
        <span
          class="font-display text-sm tracking-[0.2em] text-secondary-text uppercase"
          >checkout</span
        >
        <span
          class="min-w-0 truncate font-mono text-2xs text-muted-foreground"
          data-testid="buyer-preview-event-title"
          >{{ displayTitle() }}</span
        >
      </div>
      <p class="mono-label mb-3 text-2xs text-muted-foreground">select rate</p>
      <div class="space-y-3">
        @for (option of options(); track option.key) {
          <bra-ticket-tier-option
            testIdPrefix="buyer-preview-tier"
            [attr.data-key]="option.key"
            [attr.data-vetted-access]="option.vettedAccess"
            [tier]="option.tier"
            [selected]="option.selected"
            [soldOut]="option.soldOut"
            [salesStopped]="option.salesStopped"
            [vettedAccess]="option.vettedAccess"
            [activatableWhenUnavailable]="true"
            [priceOverride]="option.priceInvalid ? 'fix price' : undefined"
            (selectTier)="openTier.emit(option.key)"
          >
            @if (option.selected && option.priceInvalid) {
              <p
                class="font-mono text-2xs text-destructive-text"
                data-testid="buyer-preview-price-note"
              >
                this price needs fixing in the editor before buyers can pick it.
              </p>
            } @else if (
              option.selected &&
              option.buyable &&
              option.tier.pricing.kind === 'range'
            ) {
              <div class="space-y-3" data-testid="buyer-preview-amount">
                <div aria-hidden="true" class="relative h-4">
                  <span
                    class="absolute inset-x-0 top-1.5 h-1 rounded-sm bg-muted"
                  ></span>
                  <span
                    data-testid="buyer-preview-amount-thumb"
                    class="absolute top-0 size-4 -translate-x-1/2 rounded-full border border-secondary bg-background"
                    [style.left]="
                      'clamp(0.5rem, ' +
                      startingThumbPercent(option.tier) +
                      '%, calc(100% - 0.5rem))'
                    "
                  ></span>
                </div>
                <p
                  class="rounded-sm border border-border px-3 py-2.5 font-mono text-sm text-foreground"
                >
                  <span class="sr-only"
                    >{{ amountRangeText(option.tier) }}, starting at </span
                  >{{ formatCents(startingCents(option.tier.pricing)) }}
                </p>
              </div>
            }
          </bra-ticket-tier-option>
        } @empty {
          <p
            class="font-mono text-2xs text-muted-foreground"
            data-testid="buyer-preview-empty"
          >
            {{ emptyText() }}
          </p>
        }
      </div>
      <div class="mt-4 rounded-sm bg-muted/50 p-4">
        <div class="flex items-baseline justify-between gap-3">
          <span class="mono-label text-2xs text-muted-foreground"
            >total due</span
          >
          @if (total(); as amount) {
            <span
              class="font-mono text-xl font-bold tracking-tight text-secondary-text"
              data-testid="buyer-preview-total"
              >{{ amount }}</span
            >
          } @else {
            <!-- Nothing this audience could pay for: a dash, not a misleading $0.00. -->
            <span
              class="font-mono text-xl font-bold tracking-tight text-muted-foreground"
              data-testid="buyer-preview-total"
              aria-hidden="true"
              >—</span
            >
          }
        </div>
        @if (!total()) {
          <!-- Shown and read: the dash alone does not say why. -->
          <p
            class="mt-1.5 text-right font-mono text-2xs text-muted-foreground"
            data-testid="buyer-preview-total-reason"
          >
            {{ noTotalReason() }}
          </p>
        }
      </div>
    </div>
    @if (audienceNote(); as note) {
      <p
        class="mt-2.5 font-mono text-2xs text-foreground"
        data-testid="buyer-preview-audience-note"
      >
        {{ note }}
      </p>
    }
    @if (signedOutNote(); as note) {
      <p
        class="mt-1.5 font-mono text-2xs text-muted-foreground"
        data-testid="buyer-preview-signed-out-note"
      >
        {{ note }}
      </p>
    }
    @if (hint()) {
      <p class="mt-2.5 font-mono text-2xs text-muted-foreground">
        {{ hint() }}
      </p>
    }
    @if (hasStoppedTier()) {
      <p
        class="mt-1.5 font-mono text-2xs text-muted-foreground"
        data-testid="buyer-preview-stopped-note"
      >
        buyers see a tier with sales stopped as "sales ended".
      </p>
    }
  `,
})
export class EventBuyerPreviewComponent {
  readonly tiers = input.required<readonly BuyerPreviewTier[]>();
  /** Key of the tier open in the editor; it shows as the buyer's pick. */
  readonly selectedKey = input<string | null>(null);
  readonly eventTitle = input('');
  /** Sold counts keyed by saved tier id, for the sold-out state. */
  readonly tierStats = input<BuyerPreviewTierStats>({});
  readonly hint = input('');
  /** The event's visibility as picked in the editor, saved or not. */
  readonly eventVisibility = input<EventVisibility>(EVENT_VISIBILITY.PUBLIC);
  /** Who the preview stands in for. */
  readonly audience = model<BuyerPreviewAudience>('vetted');

  /** Emits the draft key of the tier the organizer clicked. */
  readonly openTier = output<string>();

  protected readonly audienceOptions = AUDIENCE_OPTIONS;
  protected readonly startingCents = getTicketTierStartingCents;
  protected readonly startingThumbPercent = startingThumbPercent;

  protected readonly displayTitle = computed(
    () => this.eventTitle().trim() || 'untitled event',
  );

  /** People who are not vetted never see a private event at all. */
  private readonly eventHidden = computed(
    () =>
      this.audience() === 'unvetted' &&
      this.eventVisibility() === EVENT_VISIBILITY.PRIVATE,
  );

  /**
   * Whether this audience can buy from the event at all. On a publicly
   * viewable event, people who are not vetted see the tiers drawn normally
   * but the event page's vetting gate stops them, as on the real page.
   */
  private readonly canBuyEvent = computed(() =>
    canAudienceBuyEvent(this.audience(), this.eventVisibility()),
  );

  private readonly withAccess = computed(() =>
    this.tiers().map(({key, tier}) => ({
      key,
      tier,
      access: ticketTierAccessFor(
        this.audience(),
        this.eventVisibility(),
        tier,
      ),
    })),
  );

  /** Tiers this audience does not see, by name. */
  private readonly hiddenNames = computed(() =>
    this.withAccess()
      .filter((option) => option.access === 'hidden')
      .map((option) => option.tier.name),
  );

  private readonly availability = computed(() => {
    if (this.eventHidden()) return [];
    const canBuyEvent = this.canBuyEvent();
    return this.withAccess().flatMap(({key, tier, access}) => {
      if (access === 'hidden') return [];
      const sold = tier.id ? (this.tierStats()[tier.id]?.soldCount ?? 0) : 0;
      const salesStopped = tier.salesStopped === true;
      const soldOut = tier.limit !== undefined && sold >= tier.limit;
      return [
        {
          key,
          tier,
          vettedAccess: access,
          salesStopped,
          soldOut,
          buyable:
            canBuyEvent && access !== 'locked' && !salesStopped && !soldOut,
          /** A draft price checkout could not offer, such as a reversed range. */
          priceInvalid: validateTicketTierPricing(tier.pricing) !== null,
        },
      ];
    });
  });

  /**
   * The open tier, or, with none open, the first one this audience could buy
   * (as checkout preselects it). None when they cannot buy anything.
   */
  private readonly effectiveKey = computed(() => {
    const tiers = this.availability();
    const key = this.selectedKey();
    if (key !== null && tiers.some((option) => option.key === key)) return key;
    return tiers.find((option) => option.buyable)?.key ?? null;
  });

  protected readonly options = computed(() =>
    this.availability().map((option) => ({
      ...option,
      selected: option.key === this.effectiveKey(),
    })),
  );

  /** The card says "sales ended" where the editor says "sales stopped". */
  protected readonly hasStoppedTier = computed(() =>
    this.availability().some((option) => option.salesStopped),
  );

  /**
   * What the buyer would pay for the picked tier: "fix the price" while its
   * price is not valid yet, or null when this audience cannot buy it.
   */
  protected readonly total = computed(() => {
    const selected = this.options().find((option) => option.selected);
    if (selected?.priceInvalid) return 'fix the price';
    return selected?.buyable
      ? this.formatCents(getTicketTierStartingCents(selected.tier.pricing))
      : null;
  });

  /** Shown under the dash when there is no total: why this audience pays nothing. */
  protected readonly noTotalReason = computed(() => {
    const options = this.options();
    if (!this.canBuyEvent() && options.length > 0) {
      return 'no total: they need to be vetted to buy.';
    }
    const selected = options.find((option) => option.selected);
    if (!selected) return 'no total: nothing they can buy.';
    if (selected.vettedAccess === 'locked') {
      return 'no total: this tier is vetted only.';
    }
    if (selected.salesStopped) return 'no total: sales ended for this tier.';
    if (selected.soldOut) return 'no total: this tier is sold out.';
    return 'no total: they cannot buy this tier.';
  });

  protected readonly emptyText = computed(() => {
    if (this.eventHidden()) {
      return 'people who are not vetted cannot see this event at all.';
    }
    return this.tiers().length === 0
      ? 'no tiers yet.'
      : 'no tiers for people who are not vetted.';
  });

  /** What this audience misses, said in words so it does not rest on the cards alone. */
  protected readonly audienceNote = computed(() => {
    if (this.audience() !== 'unvetted' || this.eventHidden()) return null;
    const notes: string[] = [];
    if (!this.canBuyEvent()) {
      if (this.availability().length > 0) {
        notes.push(
          'they see these tiers but cannot buy any until they are vetted. the event page tells them why.',
        );
      }
    } else if (
      this.availability().some((option) => option.vettedAccess === 'locked')
    ) {
      notes.push('they see "vetted only" tiers locked and cannot pick them.');
    }
    const hidden = this.hiddenNames();
    if (hidden.length > 0) {
      notes.push(`hidden from them: ${hidden.join(', ')}.`);
    }
    return notes.length > 0 ? notes.join(' ') : null;
  });

  /** Signed-out visitors to a publicly viewable event see no prices at all. */
  protected readonly signedOutNote = computed(() =>
    this.eventVisibility() === EVENT_VISIBILITY.PUBLIC_VIEWABLE
      ? 'signed-out visitors see "sign in for pricing" instead of prices.'
      : null,
  );

  protected setAudience(audience: BuyerPreviewAudience | null): void {
    if (audience !== null) this.audience.set(audience);
  }

  protected formatCents(cents: number): string {
    return USD.format(cents / 100);
  }

  /** Screen-reader range for a pay-what-you-want tier, e.g. "buyers choose $25.00 to $100.00". */
  protected amountRangeText(tier: TicketTierInput): string {
    if (tier.pricing.kind !== 'range') return '';
    const min = this.formatCents(tier.pricing.minCents);
    return tier.pricing.maxCents === undefined
      ? `buyers choose ${min} or more`
      : `buyers choose ${min} to ${this.formatCents(tier.pricing.maxCents)}`;
  }
}
