import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import type {TicketTierInput} from '@shared/domain/ticket-tier';
import {getTicketTierPriceColumn} from '@shared/pricing/pricing-summary';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {ticketTierOptionVariants} from './ticket-tier-option.variants';

/** See `vettedAccess` on {@link BraTicketTierOptionComponent}. */
export type TicketTierVettedAccess = 'none' | 'granted' | 'locked';

/**
 * One tier in a buyer's tier list: name, price column, subtext, and (while
 * selected) the longer note plus whatever the host projects under it, such as
 * the checkout's amount slider. Used by checkout and by the organizer's
 * "what buyers see" preview so both render the same card.
 *
 * Presentational only: the host decides selection and availability.
 */
@Component({
  selector: 'bra-ticket-tier-option',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ZardIconComponent],
  host: {
    '[class]': 'frameClasses()',
    'data-slot': 'tier-option',
    '[attr.data-dimmed]': 'dimmed() || null',
    '[attr.data-vetted-access]': 'vettedAccess()',
  },
  template: `
    <button
      type="button"
      data-slot="tier-option-button"
      [attr.data-testid]="buttonTestId()"
      [disabled]="isDisabled() && !softDisabled()"
      [attr.aria-disabled]="softDisabled() ? 'true' : null"
      [attr.aria-pressed]="selected()"
      (click)="onClick()"
      class="focus-ring group relative w-full cursor-pointer rounded-lg p-4 text-left disabled:cursor-not-allowed aria-disabled:cursor-not-allowed [&:has(+[data-slot=tier-option-panel]:not(:empty))]:pb-2"
      [class.pointer-events-none]="disabled()"
    >
      <span class="flex items-start justify-between gap-3">
        <span
          data-slot="tier-option-name"
          [attr.data-testid]="testIdPrefix() + '-name'"
          class="min-w-0 font-display text-sm tracking-wide wrap-break-word uppercase transition-colors"
          [class.text-secondary-text]="selected()"
          [class.text-foreground]="!selected() && !dimmed()"
          [class.text-muted-foreground]="!selected() && dimmed()"
          >{{ tier().name }}</span
        >
        <span class="block shrink-0 text-right">
          <span
            data-slot="tier-option-price"
            [attr.data-testid]="testIdPrefix() + '-price'"
            class="font-mono text-sm"
            [class.text-foreground]="!dimmed()"
            [class.text-muted-foreground]="dimmed() && !isLocked()"
            [class.text-muted-foreground/80]="isLocked()"
            [class.line-through]="isGone()"
            >{{ price().text }}</span
          >
          @if (price().label; as priceLabel) {
            <span
              data-slot="tier-option-price-label"
              [attr.data-testid]="testIdPrefix() + '-price-label'"
              class="block text-2xs tracking-wider text-muted-foreground uppercase"
              >{{ priceLabel }}</span
            >
          }
          @switch (unavailableReason()) {
            @case ('sales-stopped') {
              <span
                data-slot="tier-option-sales-stopped"
                [attr.data-testid]="testIdPrefix() + '-sales-stopped'"
                class="block font-mono text-2xs tracking-wider text-muted-foreground uppercase"
                >Sales ended</span
              >
            }
            @case ('sold-out') {
              <span
                data-slot="tier-option-sold-out"
                [attr.data-testid]="testIdPrefix() + '-sold-out'"
                class="block font-mono text-2xs tracking-wider text-destructive-text uppercase"
                >Sold Out</span
              >
            }
            @case ('vetted-only') {
              <!--
                Same words as the granted marker; the plain shield, the
                dashed edge, and the muted card say this one is not theirs.
                Screen readers get that in words.
              -->
              <span
                data-slot="tier-option-vetted-locked"
                [attr.data-testid]="testIdPrefix() + '-vetted-locked'"
                class="mt-0.5 flex items-center justify-end gap-1 font-mono text-2xs tracking-wider text-secondary-text uppercase"
                ><z-icon zType="shield" zSize="sm" /><span
                  data-slot="tier-option-vetted-label"
                  >vetted only</span
                ><span data-slot="tier-option-vetted-sr" class="sr-only"
                  >, not available to you: this rate is for vetted community
                  members</span
                ></span
              >
            }
          }
        </span>
      </span>
      @if (vettedAccess() === 'granted') {
        <!--
          A rate the buyer qualifies for. Drawn under the name, apart from the
          price column, so it never reads as a reason the rate is unavailable.
        -->
        <span
          data-slot="tier-option-vetted-granted"
          [attr.data-testid]="testIdPrefix() + '-vetted-granted'"
          class="mt-1 flex w-fit items-center gap-1 font-mono text-2xs tracking-wider text-secondary-text uppercase"
          ><z-icon zType="shield-check" zSize="sm" /><span
            data-slot="tier-option-vetted-label"
            >vetted only</span
          ><span data-slot="tier-option-vetted-sr" class="sr-only"
            >, you qualify for this rate</span
          ></span
        >
      }
      @if (tier().description) {
        <span
          data-slot="tier-option-description"
          [attr.data-testid]="testIdPrefix() + '-description'"
          class="mt-1 block text-2xs tracking-wider wrap-break-word text-muted-foreground uppercase"
          >{{ tier().description }}</span
        >
      }
    </button>

    @if (selected()) {
      <!--
        empty:hidden drops the padding when there is no note and nothing
        projected. When the panel does show, the button above gives up half its
        bottom padding (its :has(+panel) class), so the note sits 8px under the
        name or subtext instead of floating 16px below it.
      -->
      <div
        data-slot="tier-option-panel"
        role="group"
        [attr.aria-label]="tier().name + ' tier options'"
        class="animate-in slide-in-from-top-1 fade-in space-y-3 px-4 pb-4 duration-200 empty:hidden"
      >
        @if (tier().details) {
          <p
            data-slot="tier-option-details"
            [attr.data-testid]="testIdPrefix() + '-details'"
            class="font-sans text-xs leading-relaxed wrap-break-word text-foreground/80"
          >
            {{ tier().details }}
          </p>
        }
        <ng-content />
      </div>
    }
  `,
})
export class BraTicketTierOptionComponent {
  /** The tier to show. Editor drafts without an id yet are accepted. */
  readonly tier = input.required<TicketTierInput>();
  readonly selected = input(false);
  /** The tier reached its own limit. */
  readonly soldOut = input(false);
  /** The organizer stopped sales of this tier. */
  readonly salesStopped = input(false);
  /**
   * How the tier's vetted-only restriction applies to this viewer. `none`: the
   * tier is not restricted beyond its event. `granted`: it is, and the viewer
   * qualifies, so the tier is marked as vetted-only but picks normally.
   * `locked`: it is, and the viewer does not qualify, so the tier shows but
   * cannot be picked. A locked card stays focusable (`aria-disabled`, not
   * `disabled`) so keyboard and screen reader users reach it and hear why.
   * Sold out and sales ended win over locked as the shown reason.
   */
  readonly vettedAccess = input<TicketTierVettedAccess>('none');
  /** Blocks selection without marking the tier unavailable (e.g. checkout locked). */
  readonly disabled = input(false);
  /**
   * Keeps a sold-out or stopped tier clickable while it still reads as
   * unavailable. For the organizer's preview, where clicking opens the tier
   * in the editor; checkout leaves this off. The button stays a plain enabled
   * toggle (no aria-disabled, since it does act); the "Sold Out" / "Sales
   * ended" text inside it is part of its accessible name.
   */
  readonly activatableWhenUnavailable = input(false);
  /**
   * Prefix of the card's data-testid attributes. The button gets
   * `<prefix>-<tier id>`; its parts get `<prefix>-name`, `<prefix>-price`, etc.
   */
  readonly testIdPrefix = input('tier-option');
  /**
   * Replaces the price column with this text and drops its label. For the
   * organizer's preview, where a draft price can be one no buyer could pay
   * (a reversed range); checkout leaves this unset.
   */
  readonly priceOverride = input<string | undefined>(undefined);

  /**
   * Emits the tier when it is clicked. Never emits while disabled, or while
   * unavailable unless `activatableWhenUnavailable` is set.
   */
  readonly selectTier = output<TicketTierInput>();

  protected readonly price = computed(() => {
    const override = this.priceOverride();
    return override === undefined
      ? getTicketTierPriceColumn(this.tier().pricing)
      : {text: override, label: null};
  });

  /**
   * Why the tier cannot be picked. A stopped tier reads "Sales ended" even if
   * it is also sold out: stopping is the organizer's decision and will not
   * change if tickets free up, so it is the more accurate reason.
   */
  readonly unavailableReason = computed<
    'sales-stopped' | 'sold-out' | 'vetted-only' | null
  >(() => {
    if (this.salesStopped()) return 'sales-stopped';
    if (this.soldOut()) return 'sold-out';
    if (this.vettedAccess() === 'locked') return 'vetted-only';
    return null;
  });

  protected readonly isUnavailable = computed(
    () => this.unavailableReason() !== null,
  );

  /** Unavailable only because the viewer is not vetted. */
  protected readonly isLocked = computed(
    () => this.unavailableReason() === 'vetted-only',
  );

  /**
   * Sold out or stopped: the price is struck through. A locked tier keeps the
   * price unstruck, since it is still on sale to the people it is for, but
   * drawn lighter than the tier name (`text-muted-foreground/80`, 5.6:1 light
   * and 5.0:1 dark on the dimmed card) so a free locked rate never reads as
   * one the buyer can take.
   */
  protected readonly isGone = computed(
    () => this.isUnavailable() && !this.isLocked(),
  );

  protected readonly isDisabled = computed(
    () =>
      this.disabled() ||
      (this.isUnavailable() && !this.activatableWhenUnavailable()),
  );

  /**
   * A locked tier that only its lock keeps from being picked: it stays in the
   * tab order with `aria-disabled` so its reason can be reached and read.
   * Sold-out, stopped, and host-disabled cards use the native `disabled`.
   */
  protected readonly softDisabled = computed(
    () => this.isDisabled() && this.isLocked() && !this.disabled(),
  );

  protected readonly buttonTestId = computed(() => {
    const id = this.tier().id;
    return id === undefined ? null : `${this.testIdPrefix()}-${id}`;
  });

  /** Disabled or unavailable: drawn muted, with every label still at AA contrast. */
  protected readonly dimmed = computed(
    () => this.disabled() || this.isUnavailable(),
  );

  protected readonly frameClasses = computed(() =>
    ticketTierOptionVariants({
      selected: this.selected(),
      dimmed: this.dimmed(),
      interactive: !this.isDisabled(),
      locked: this.isLocked(),
    }),
  );

  protected onClick(): void {
    if (this.isDisabled()) return;
    this.selectTier.emit(this.tier());
  }
}
