import {
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  type ElementRef,
  input,
  model,
  output,
  viewChildren,
  ViewEncapsulation,
} from '@angular/core';

import type {FormValueControl} from '@angular/forms/signals';

import type {ClassValue} from 'clsx';

import {mergeClasses} from '@ui/utils/merge-classes';
import {
  segmentVariants,
  segmentedControlVariants,
} from './segmented-control.variants';

export interface BraSegmentedOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
  readonly disabled?: boolean;
  /** Rendered as `data-testid` on the option's button. */
  readonly testId?: string;
}

const NEXT_KEYS = new Set(['ArrowRight', 'ArrowDown']);
const PREVIOUS_KEYS = new Set(['ArrowLeft', 'ArrowUp']);

/**
 * Single-select segmented control with radio-group semantics.
 * Works with `[(value)]`, `[value]` + `(valueChange)`, or Signal Forms `[formField]`.
 */
@Component({
  selector: 'bra-segmented-control',
  template: `
    @for (option of options(); track option.value; let i = $index) {
      <button
        #segment
        type="button"
        role="radio"
        [attr.aria-checked]="option.value === value()"
        [attr.tabindex]="i === tabStopIndex() ? 0 : -1"
        [attr.data-testid]="option.testId ?? null"
        [attr.data-value]="option.value"
        [disabled]="isDisabled(option)"
        [class]="segmentClasses(option)"
        (click)="select(option)"
        (keydown)="onKeydown($event, i)"
      >
        {{ option.label }}
      </button>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  host: {
    role: 'radiogroup',
    '[class]': 'classes()',
    '[attr.aria-label]': 'ariaLabel() || null',
    '[attr.aria-labelledby]': 'ariaLabelledBy() || null',
    '[attr.aria-disabled]': 'disabled() || null',
    '(focusout)': 'onFocusOut($event)',
  },
  exportAs: 'braSegmentedControl',
})
export class BraSegmentedControlComponent<
  T extends string = string,
> implements FormValueControl<T | null> {
  readonly options = input.required<readonly BraSegmentedOption<T>[]>();
  readonly value = model<T | null>(null);
  readonly disabled = input(false, {transform: booleanAttribute});
  /** Stretches to the container with equal-width segments. */
  readonly fullWidth = input(false, {transform: booleanAttribute});
  readonly ariaLabel = input<string>('');
  readonly ariaLabelledBy = input<string>('');
  readonly class = input<ClassValue>('');
  readonly touch = output<void>();

  private readonly segments =
    viewChildren<ElementRef<HTMLButtonElement>>('segment');

  protected readonly classes = computed(() =>
    mergeClasses(
      segmentedControlVariants({fullWidth: this.fullWidth()}),
      this.class(),
    ),
  );

  /** Checked option, else the first enabled option, takes the single tab stop. */
  protected readonly tabStopIndex = computed(() => {
    const options = this.options();
    const checked = options.findIndex(
      (option) => option.value === this.value() && !this.isDisabled(option),
    );
    if (checked >= 0) return checked;
    return options.findIndex((option) => !this.isDisabled(option));
  });

  protected isDisabled(option: BraSegmentedOption<T>): boolean {
    return this.disabled() || !!option.disabled;
  }

  protected segmentClasses(option: BraSegmentedOption<T>): string {
    return segmentVariants({
      selected: option.value === this.value(),
      fullWidth: this.fullWidth(),
    });
  }

  protected select(option: BraSegmentedOption<T>): void {
    if (this.isDisabled(option) || option.value === this.value()) return;
    this.value.set(option.value);
  }

  /** Moves focus to the active tab-stop option. The host radiogroup is not focusable. */
  focus(options?: FocusOptions): void {
    this.segments()[this.tabStopIndex()]?.nativeElement.focus(options);
  }

  protected onFocusOut(event: FocusEvent): void {
    const next = event.relatedTarget as Node | null;
    if (next && (event.currentTarget as HTMLElement).contains(next)) return;
    this.touch.emit();
  }

  protected onKeydown(event: KeyboardEvent, index: number): void {
    const options = this.options();
    let target: number | null = null;

    if (NEXT_KEYS.has(event.key)) target = this.step(index, 1);
    else if (PREVIOUS_KEYS.has(event.key)) target = this.step(index, -1);
    else if (event.key === 'Home') target = this.step(-1, 1);
    else if (event.key === 'End') target = this.step(options.length, -1);

    if (target === null) return;
    event.preventDefault();
    this.select(options[target]);
    this.segments()[target]?.nativeElement.focus();
  }

  /** Next enabled index from `from` in `direction`, wrapping around. */
  private step(from: number, direction: 1 | -1): number | null {
    const options = this.options();
    const count = options.length;
    for (let offset = 1; offset <= count; offset++) {
      const index = (((from + direction * offset) % count) + count) % count;
      if (!this.isDisabled(options[index])) return index;
    }
    return null;
  }
}
