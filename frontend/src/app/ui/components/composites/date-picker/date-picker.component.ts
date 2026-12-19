import {DatePipe} from '@angular/common';
import {
  afterNextRender,
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  forwardRef,
  inject,
  Injector,
  input,
  model,
  output,
  signal,
  viewChild,
  ViewEncapsulation,
  ElementRef,
  type TemplateRef,
} from '@angular/core';
import {NG_VALUE_ACCESSOR, type ControlValueAccessor} from '@angular/forms';

import type {ClassValue} from 'clsx';

import {ControlValueAccessorBase} from '@ui/utils/control-value-accessor.base';

import {
  datePickerVariants,
  type BraDatePickerVariants,
} from './date-picker.variants';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {BraCalendarComponent} from '@ui/components/composites/calendar/calendar.component';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {
  ZardPopoverComponent,
  ZardPopoverDirective,
} from '@ui/components/primitives/popover/popover.component';

import {mergeClasses} from '@ui/utils/merge-classes';

const HEIGHT_BY_SIZE: Record<
  NonNullable<BraDatePickerVariants['zSize']>,
  string
> = {
  sm: 'py-2 text-sm',
  default: 'py-4 text-xl md:text-2xl',
  lg: 'py-5 text-2xl md:text-3xl',
};

@Component({
  selector: 'bra-date-picker, [bra-date-picker]',
  imports: [
    ZardButtonComponent,
    BraCalendarComponent,
    ZardPopoverComponent,
    ZardPopoverDirective,
    ZardIconComponent,
  ],
  template: `
    <!--
      The host is display:block (see host classes), so this wrapper can be a
      plain block. It is the containing block for the absolute clear button.
    -->
    <span class="relative block w-full">
      <button
        z-button
        type="button"
        #triggerButton
        [zType]="zType() ?? 'outline'"
        [zSize]="zSize() ?? 'default'"
        [disabled]="disabled()"
        [class]="buttonClasses()"
        zPopover
        #popoverDirective="zPopover"
        [zContent]="calendarTemplate"
        [zVisible]="isOpen()"
        zTrigger="click"
        (zVisibleChange)="onPopoverVisibilityChange($event)"
        [attr.aria-expanded]="isOpen()"
        [attr.aria-haspopup]="true"
        [attr.aria-label]="ariaLabel()"
        [attr.aria-invalid]="ariaInvalid() ? 'true' : null"
        [attr.aria-describedby]="ariaDescribedBy() || null"
      >
        <span [class]="textClasses()">
          {{ displayText() }}
        </span>
        <!--
          Trailing icon, like the native time input's clock. It stays in the
          layout while the clear button covers its slot, so the icon sits at
          the same x in clearable and non-clearable pickers and the text never
          runs under the clear button.
        -->
        <z-icon
          zType="calendar"
          aria-hidden="true"
          [class.invisible]="showClearButton()"
        />
      </button>
      @if (showClearButton()) {
        <button
          type="button"
          data-testid="date-picker-clear"
          class="absolute top-1/2 right-3 flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          [attr.aria-label]="clearLabel()"
          (click)="onClearClick()"
          (keydown.escape)="onClearEscape($event)"
        >
          <z-icon zType="x" aria-hidden="true" />
        </button>
      }
    </span>

    <ng-template #calendarTemplate>
      <z-popover [class]="popoverClasses()">
        <bra-calendar
          #calendar
          class="border-0"
          [value]="value()"
          [minDate]="minDate()"
          [maxDate]="maxDate()"
          [disabled]="disabled()"
          (dateChange)="onDateChange($event)"
        />
      </z-popover>
    </ng-template>
  `,
  providers: [
    DatePipe,
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => BraDatePickerComponent),
      multi: true,
    },
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  host: {
    '[class]': 'classes()',
  },
  exportAs: 'zDatePicker',
})
export class BraDatePickerComponent
  extends ControlValueAccessorBase<Date | null>
  implements ControlValueAccessor
{
  private readonly datePipe = inject(DatePipe);
  private readonly injector = inject(Injector);

  readonly calendarTemplate =
    viewChild.required<TemplateRef<unknown>>('calendarTemplate');
  readonly popoverDirective =
    viewChild.required<ZardPopoverDirective>('popoverDirective');
  readonly calendar = viewChild.required<BraCalendarComponent>('calendar');
  private readonly triggerButton = viewChild.required<
    unknown,
    ElementRef<HTMLButtonElement>
  >('triggerButton', {read: ElementRef});

  /**
   * Layout classes for the host element (width, margins, grid placement).
   * Angular also writes a static `class` attribute straight onto the host,
   * so visual styles here would paint a second box around the trigger.
   * Style the trigger itself with `triggerClass`.
   */
  readonly class = input<ClassValue>('');
  /** Visual classes for the trigger button, merged after the defaults. */
  readonly triggerClass = input<ClassValue>('');
  readonly zType = input<BraDatePickerVariants['zType']>('outline');
  readonly zSize = input<BraDatePickerVariants['zSize']>('default');
  readonly value = model<Date | null>(null);
  readonly placeholder = input<string>('pick a date');
  /**
   * The field's name, such as "end date". The trigger's accessible name
   * starts with it, so two pickers on a page never sound the same. Match the
   * visible label text so the spoken name contains what sighted users read.
   */
  readonly label = input<string | null>(null);
  readonly zFormat = input<string>('MMMM d, yyyy');
  readonly minDate = input<Date | null>(null);
  readonly maxDate = input<Date | null>(null);
  /**
   * Opt-in: renders a clear affordance when a date is selected. Leave off for
   * required fields so they cannot be emptied from the UI.
   */
  readonly clearable = input(false, {transform: booleanAttribute});
  readonly clearLabel = input<string>('clear date');
  /**
   * ARIA state for the trigger button. Set these here, not as `attr.aria-*`
   * on the host: the host is not focusable, so assistive tech never reads it.
   */
  readonly ariaInvalid = input(false, {transform: booleanAttribute});
  /** Space-separated ids of the elements that describe the trigger, e.g. an error message. */
  readonly ariaDescribedBy = input<string | null>(null);

  readonly dateChange = output<Date | null>();
  readonly isOpen = signal(false);

  protected readonly classes = computed(() =>
    mergeClasses(
      'block w-full',
      datePickerVariants({
        zSize: this.zSize(),
      }),
      this.class(),
    ),
  );

  protected readonly showClearButton = computed(
    () => this.clearable() && !!this.value() && !this.disabled(),
  );

  protected readonly buttonClasses = computed(() => {
    const hasValue = !!this.value();
    const size: NonNullable<BraDatePickerVariants['zSize']> =
      this.zSize() ?? 'default';
    const height = HEIGHT_BY_SIZE[size];
    return mergeClasses(
      'w-full justify-start border-b-2 bg-transparent text-left font-mono transition-colors',
      'border-input text-foreground hover:border-ring focus-visible:border-ring focus-visible:outline-none',
      // The trigger reads as a form field, not a button: no drop shadow and
      // no press-to-shrink.
      'shadow-none active:scale-100',
      !hasValue && 'text-muted-foreground',
      height,
      this.triggerClass(),
    );
  });

  protected readonly textClasses = computed(() => {
    const hasValue = !!this.value();
    return mergeClasses(
      'min-w-0 flex-1 truncate',
      !hasValue && 'text-muted-foreground',
    );
  });

  protected readonly popoverClasses = computed(() =>
    mergeClasses('w-auto p-0'),
  );

  protected readonly displayText = computed(() => {
    const date = this.value();
    if (!date) {
      return this.placeholder();
    }
    return this.formatDate(date, this.zFormat());
  });

  protected readonly ariaLabel = computed(() => {
    const date = this.value();
    const label = this.label();
    if (!date) {
      return label ? `${label}, ${this.placeholder()}` : this.placeholder();
    }
    const formatted = this.formatDate(date, this.zFormat());
    return label ? `${label}, ${formatted}` : `Selected date ${formatted}`;
  });

  /** Focuses the trigger, the picker's only focusable part while closed. */
  focus(options?: FocusOptions): void {
    this.triggerButton().nativeElement.focus(options);
  }

  protected onDateChange(date: Date | Date[]): void {
    // Date picker always uses single mode, so we can safely cast
    const singleDate = Array.isArray(date) ? (date[0] ?? null) : date;
    this.value.set(singleDate);
    this.onChange(singleDate);
    this.onTouched();
    this.dateChange.emit(singleDate);

    this.popoverDirective().hide();
  }

  protected onClearClick(): void {
    this.value.set(null);
    this.onChange(null);
    this.onTouched();
    this.dateChange.emit(null);
    // The clear button removes itself from the DOM; without an explicit
    // handoff, keyboard/screen-reader focus falls back to <body>.
    this.triggerButton().nativeElement.focus();
  }

  protected onClearEscape(event: Event): void {
    if (!this.isOpen()) return;
    event.preventDefault();
    this.popoverDirective().hide();
    this.triggerButton().nativeElement.focus();
  }

  protected onPopoverVisibilityChange(visible: boolean): void {
    const wasOpen = this.isOpen();
    this.isOpen.set(visible);

    if (visible && !wasOpen) {
      // The calendar lives in the popover, so wait for it to render.
      afterNextRender(
        () => {
          // The popover may have closed again before this render.
          if (this.isOpen()) this.calendar().resetNavigation();
        },
        {
          injector: this.injector,
        },
      );
    }
  }

  private formatDate(date: Date, format: string): string {
    return this.datePipe.transform(date, format) ?? '';
  }

  writeValue(value: Date | null): void {
    this.value.set(value);
  }
}
