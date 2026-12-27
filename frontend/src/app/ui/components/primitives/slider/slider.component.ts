import {
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  input,
  numberAttribute,
  output,
} from '@angular/core';

import {BrnSliderImports} from '@spartan-ng/brain/slider';

/** A single-thumb horizontal slider: Braket styling on `@spartan-ng/brain/slider`. */
@Component({
  selector: 'z-slider',
  imports: [BrnSliderImports],
  template: `
    <div
      #slider="brnSlider"
      brnSlider
      class="relative flex w-full touch-none items-center py-3 select-none"
      [value]="[zValue()]"
      [min]="zMin()"
      [max]="zMax()"
      [step]="zStep()"
      [disabled]="zDisabled()"
      [aria-label]="zAriaLabel()"
      (valueChange)="zSlideIndexChange.emit($event[0])"
    >
      <span
        brnSliderTrack
        class="relative h-1.5 w-full overflow-hidden rounded-full bg-muted"
      >
        <span brnSliderRange class="absolute h-full bg-primary"></span>
      </span>
      <span
        brnSliderThumb
        class="absolute block size-4 shrink-0 rounded-full border border-primary bg-background shadow-sm ring-ring/50 transition-[color,box-shadow] not-data-disabled:hover:ring-4 focus-visible:ring-4 focus-visible:outline-hidden"
        [attr.aria-disabled]="zDisabled() ? true : null"
        [attr.aria-valuetext]="zValueText()?.(slider.value()[0])"
      ></span>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {class: 'block'},
})
export class ZardSliderComponent {
  readonly zValue = input.required({transform: numberAttribute});
  readonly zMin = input(0, {transform: numberAttribute});
  readonly zMax = input(100, {transform: numberAttribute});
  readonly zStep = input(1, {transform: numberAttribute});
  readonly zDisabled = input(false, {transform: booleanAttribute});
  /** Accessible name of the slider thumb. */
  readonly zAriaLabel = input<string | null>(null);
  /**
   * Formats the thumb's value for screen readers, for sliders whose raw
   * value is not what the user is choosing (e.g. a position that maps to a
   * dollar amount).
   */
  readonly zValueText = input<((value: number) => string) | null>(null);

  readonly zSlideIndexChange = output<number>();
}
