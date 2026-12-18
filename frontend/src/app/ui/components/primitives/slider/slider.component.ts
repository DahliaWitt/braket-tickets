import {DOCUMENT} from '@angular/common';
import {
  afterNextRender,
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  forwardRef,
  inject,
  input,
  numberAttribute,
  output,
  signal,
  untracked,
  viewChild,
  ViewEncapsulation,
} from '@angular/core';
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import {NG_VALUE_ACCESSOR} from '@angular/forms';

import type {ClassValue} from 'clsx';
import {filter, fromEvent, map, switchMap, takeUntil, tap} from 'rxjs';

import {
  sliderOrientationVariants,
  sliderRangeVariants,
  sliderThumbVariants,
  sliderTrackVariants,
  sliderVariants,
} from './slider.variants';

import {mergeClasses} from '@ui/utils/merge-classes';
import {
  clamp,
  convertValueToPercentage,
  roundToStep,
  roundToStepClamped,
} from '@ui/utils/number';
import {ControlValueAccessorBase} from '@ui/utils/control-value-accessor.base';

@Component({
  selector: 'z-slider-track',
  imports: [],
  template: `
    <span
      #track
      data-slot="slider-track"
      [attr.data-orientation]="orientation()"
      [class]="classes()"
    >
      <ng-content />
    </span>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  host: {
    '[class]':
      '"data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full"',
    '[attr.data-orientation]': 'orientation()',
  },
})
export class ZSliderTrackComponent {
  readonly orientation = input<'horizontal' | 'vertical'>('horizontal');
  readonly class = input<ClassValue>('');

  protected readonly classes = computed(() =>
    mergeClasses(
      sliderTrackVariants({zOrientation: this.orientation()}),
      this.class(),
    ),
  );

  private readonly trackEl =
    viewChild.required<ElementRef<HTMLElement>>('track');

  get nativeElement(): HTMLElement {
    return this.trackEl().nativeElement;
  }
}

@Component({
  selector: 'z-slider-range',
  imports: [],
  template: `
    <span
      data-slot="slider-range"
      [attr.data-orientation]="orientation()"
      [class]="classes()"
      [style.left]="orientation() === 'horizontal' ? '0' : null"
      [style.right]="
        orientation() === 'horizontal' ? 100 - percent() + '%' : null
      "
      [style.bottom]="orientation() === 'vertical' ? '0' : null"
      [style.top]="orientation() === 'vertical' ? 100 - percent() + '%' : null"
    ></span>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
})
export class ZSliderRangeComponent {
  readonly percent = input(0);

  readonly orientation = input<'horizontal' | 'vertical'>('horizontal');
  readonly class = input<ClassValue>('');

  protected readonly classes = computed(() =>
    mergeClasses(
      sliderRangeVariants({zOrientation: this.orientation()}),
      this.class(),
    ),
  );
}

@Component({
  selector: 'z-slider-thumb',
  imports: [],
  template: `
    <span
      #thumb
      data-slot="slider-thumb"
      [attr.role]="'slider'"
      [attr.aria-valuemin]="min()"
      [attr.aria-valuemax]="max()"
      [attr.aria-valuenow]="value()"
      [attr.aria-valuetext]="valueText() ?? value() + ' of ' + max()"
      [attr.aria-label]="ariaLabel()"
      [attr.aria-disabled]="disabled() ? true : null"
      [class]="classes()"
      [attr.tabindex]="disabled() ? -1 : 0"
    ></span>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  host: {
    '[class]': 'orientationClasses()',
    '[style.left]':
      'orientation() === "horizontal" ? "calc(" + percent() + "% + " + offset() + "px)" : null',
    '[style.bottom]':
      'orientation() === "vertical" ? "calc(" + percent() + "% + " + offset() + "px)" : null',
  },
})
export class ZSliderThumbComponent {
  readonly value = input(0);
  readonly min = input(0);
  readonly max = input(100);
  readonly disabled = input(false);
  readonly percent = input(0);
  readonly offset = input(0);
  /** Spoken value; falls back to "<value> of <max>". */
  readonly valueText = input<string | null>(null);
  readonly ariaLabel = input<string | null>(null);

  readonly orientation = input<'horizontal' | 'vertical'>('horizontal');
  readonly class = input<ClassValue>('');

  protected readonly classes = computed(() =>
    mergeClasses(
      sliderThumbVariants({disabled: this.disabled()}),
      this.class(),
    ),
  );

  protected readonly orientationClasses = computed(() =>
    mergeClasses(sliderOrientationVariants({zOrientation: this.orientation()})),
  );

  private readonly thumbEl =
    viewChild.required<ElementRef<HTMLElement>>('thumb');

  get nativeElement(): HTMLElement {
    return this.thumbEl().nativeElement;
  }
}

@Component({
  selector: 'z-slider',
  imports: [
    ZSliderTrackComponent,
    ZSliderRangeComponent,
    ZSliderThumbComponent,
  ],
  template: `
    <span
      data-slot="slider"
      [attr.data-orientation]="zOrientation()"
      class="flex data-[orientation=horizontal]:w-full data-[orientation=horizontal]:items-center data-[orientation=vertical]:h-full data-[orientation=vertical]:justify-center"
    >
      <z-slider-track [orientation]="zOrientation()">
        <z-slider-range
          [orientation]="zOrientation()"
          [percent]="percentValue()"
        />
      </z-slider-track>

      <z-slider-thumb
        [orientation]="zOrientation()"
        [percent]="percentValue()"
        [offset]="thumbOffset()"
        [value]="lastEmittedValue()"
        [min]="zMin()"
        [max]="zMax()"
        [disabled]="disabled()"
        [valueText]="thumbValueText()"
        [ariaLabel]="zAriaLabel()"
        (keydown.{home,end,arrowleft,arrowright,arrowdown,arrowup}.prevent)="
          handleKeydown($event)
        "
      />
    </span>
  `,
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => ZardSliderComponent),
      multi: true,
    },
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  host: {
    '[class]': 'classes()',
    '[attr.data-orientation]': 'zOrientation()',
    '[attr.aria-disabled]': 'disabled() ? true : null',
    '[attr.data-disabled]': 'disabled() ? true : null',
  },
  exportAs: 'zSlider',
})
export class ZardSliderComponent extends ControlValueAccessorBase<number> {
  readonly zMin = input(0, {transform: numberAttribute});
  readonly zMax = input(100, {transform: numberAttribute});
  readonly zDefault = input(0, {transform: numberAttribute});
  readonly zValue = input(null, {transform: numberAttribute});
  readonly zStep = input(1, {transform: numberAttribute});
  readonly zDisabled = input(false, {transform: booleanAttribute});
  /**
   * Formats the thumb's value for screen readers, for sliders whose raw
   * value is not what the user is choosing (e.g. a position that maps to a
   * dollar amount).
   */
  readonly zValueText = input<((value: number) => string) | null>(null);
  /** Accessible name of the slider thumb. */
  readonly zAriaLabel = input<string | null>(null);

  readonly zOrientation = input<'horizontal' | 'vertical'>('horizontal');
  readonly class = input<ClassValue>('');

  readonly zSlideIndexChange = output<number>();

  readonly thumbRef = viewChild.required(ZSliderThumbComponent);
  readonly trackRef = viewChild.required(ZSliderTrackComponent);

  private elementRef = inject<ElementRef<HTMLElement>>(ElementRef);
  private document = inject(DOCUMENT);
  private destroyRef = inject(DestroyRef);

  protected readonly classes = computed(() =>
    mergeClasses(
      sliderVariants({orientation: this.zOrientation()}),
      this.class(),
    ),
  );

  readonly percentValue = signal(0);
  readonly lastEmittedValue = signal(NaN);

  readonly thumbOffset = signal(0);

  protected readonly thumbValueText = computed(() => {
    const format = this.zValueText();
    const value = this.lastEmittedValue();
    return format && !Number.isNaN(value) ? format(value) : null;
  });

  constructor() {
    super();
    effect(() => {
      this.disabled.set(this.zDisabled());
    });

    let initialized = false;
    let lastMin = Number.NaN;
    let lastMax = Number.NaN;
    let lastStep = Number.NaN;
    let lastZValue: number | null = null;
    effect(() => {
      const value = this.zValue();
      const min = this.zMin();
      const max = this.zMax();
      const step = this.zStep();
      untracked(() => {
        const boundsChanged =
          min !== lastMin || max !== lastMax || step !== lastStep;
        const valueChanged = !Object.is(value, lastZValue);
        lastMin = min;
        lastMax = max;
        lastStep = step;
        lastZValue = value;
        if (!initialized) {
          initialized = true;
          this.setInitialValue();
          return;
        }
        if (valueChanged && value !== this.lastEmittedValue()) {
          this.setInitialValue();
          return;
        }
        if (boundsChanged) {
          const current =
            typeof value === 'number' && !Number.isNaN(value)
              ? value
              : this.lastEmittedValue();
          if (Number.isNaN(current)) {
            this.setInitialValue();
          } else {
            const clamped = roundToStepClamped(
              clamp(current, [min, max]),
              min,
              max,
              step,
            );
            this.percentValue.set(convertValueToPercentage(clamped, min, max));
            this.lastEmittedValue.set(clamped);
            this.thumbOffset.set(0);
          }
        }
      });
    });

    // Set up pointer event listeners after view is rendered
    afterNextRender(() => {
      const pointerDown$ = fromEvent<PointerEvent>(
        this.elementRef.nativeElement,
        'pointerdown',
      ).pipe(
        filter(() => !this.disabled()),
        tap((event) => {
          const target = event.target as HTMLElement;
          const isThumb = this.thumbRef().nativeElement.contains(target);
          const isTrack = this.trackRef().nativeElement.contains(target);

          if (isTrack && !isThumb) {
            const coord =
              this.zOrientation() === 'vertical'
                ? event.clientY
                : event.clientX;
            const clickPercentage = this.calculatePercentage(coord);
            this.updateSliderFromPercentage(clickPercentage);
            this.onTouched();
            requestAnimationFrame(() => {
              this.thumbRef().nativeElement.focus();
            });
          }
        }),
      );

      const pointerMove$ = fromEvent<PointerEvent>(
        this.document,
        'pointermove',
      );
      const pointerUp$ = fromEvent<PointerEvent>(this.document, 'pointerup');

      pointerDown$
        .pipe(
          switchMap(() =>
            pointerMove$.pipe(
              takeUntil(pointerUp$),
              map((event) => {
                const coord =
                  this.zOrientation() === 'vertical'
                    ? event.clientY
                    : event.clientX;
                return this.calculatePercentage(coord);
              }),
            ),
          ),
          takeUntilDestroyed(this.destroyRef),
        )
        .subscribe((percentage) => {
          if (this.disabled()) {
            return;
          }
          this.updateSliderFromPercentage(percentage);
          this.onTouched();
        });
    });
  }

  writeValue(value: number): void {
    if (value == null) {
      this.setInitialValue();
      return;
    }

    const min = this.zMin();
    const max = this.zMax();
    const step = this.zStep();

    const roundedValue = roundToStepClamped(value, min, max, step);

    if (roundedValue === this.lastEmittedValue()) {
      return;
    }

    this.percentValue.set(convertValueToPercentage(roundedValue, min, max));
    this.lastEmittedValue.set(roundedValue);
  }

  handleKeydown(event: Event): void {
    if (this.disabled()) {
      return;
    }

    const percent = this.percentValue();
    const rawValue =
      this.zMin() + ((this.zMax() - this.zMin()) * percent) / 100;
    // Intentionally NOT clamped: roundToStep always lands on a step-grid point,
    // so `currentValue ± zStep` stays grid-aligned. At an off-grid zMax the
    // rounded value sits one grid point past the ceiling (e.g. 10 → 12), which
    // makes ArrowLeft snap to the nearest grid value below the max (12-4 = 8),
    // matching native <input type=range> step-down. The Math.max/Math.min bounds
    // below already keep every emitted value within [zMin, zMax].
    const currentValue = roundToStep(rawValue, this.zMin(), this.zStep());

    let newValue: number;

    const {key} = event as KeyboardEvent;

    switch (key) {
      case 'Home':
        newValue = this.zMin();
        break;
      case 'End':
        newValue = this.zMax();
        break;
      case 'ArrowLeft':
      case 'ArrowDown':
        newValue = Math.max(currentValue - this.zStep(), this.zMin());
        break;
      case 'ArrowRight':
      case 'ArrowUp':
        newValue = Math.min(currentValue + this.zStep(), this.zMax());
        break;

      default:
        return;
    }

    if (newValue !== currentValue) {
      this.percentValue.set(
        convertValueToPercentage(newValue, this.zMin(), this.zMax()),
      );
      this.zSlideIndexChange.emit(newValue);
      this.lastEmittedValue.set(newValue);
      this.onChange(newValue);
    }
  }

  private updateSliderFromPercentage(percentage: number): void {
    const clamped = clamp(percentage, [0, 1]);
    const rawValue = this.zMin() + (this.zMax() - this.zMin()) * clamped;
    const value = roundToStepClamped(
      rawValue,
      this.zMin(),
      this.zMax(),
      this.zStep(),
    );

    if (value !== this.lastEmittedValue()) {
      this.percentValue.set(
        convertValueToPercentage(value, this.zMin(), this.zMax()),
      );
      this.zSlideIndexChange.emit(value);
      this.lastEmittedValue.set(value);
      this.onChange(value);
    }
  }

  private calculatePercentage(clientCoord: number): number {
    const rect = this.elementRef.nativeElement.getBoundingClientRect();
    if (this.zOrientation() === 'vertical') {
      const relativeY = (clientCoord - rect.top) / rect.height;
      return clamp(1 - relativeY, [0, 1]);
    }
    const relativeX = (clientCoord - rect.left) / rect.width;
    return clamp(relativeX, [0, 1]);
  }

  private setInitialValue(): void {
    const min = this.zMin();
    const max = this.zMax();
    const step = this.zStep();

    const def = clamp(this.zDefault(), [min, max]);
    const raw = this.zValue();
    const value = raw != null && raw >= min && raw <= max ? raw : def;

    const initial = roundToStepClamped(value, min, max, step);
    this.percentValue.set(convertValueToPercentage(initial, min, max));
    this.lastEmittedValue.set(initial);
    this.thumbOffset.set(0);
  }
}
