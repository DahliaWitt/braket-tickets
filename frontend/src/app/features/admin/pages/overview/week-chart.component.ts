import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  model,
} from '@angular/core';

export interface WeekBar {
  /** Carried over from earlier weeks, drawn dim under `added`. */
  base: number;
  added: number;
  /** Drawn below the baseline. */
  removed: number;
}

/**
 * One column per week. Hover, drag or use the arrow keys to pick a week;
 * charts that share `selected` move together.
 */
@Component({
  selector: 'app-week-chart',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {class: 'block'},
  template: `
    <div
      class="relative size-full cursor-ew-resize touch-pan-y rounded outline-offset-4 outline-primary select-none has-focus-visible:outline-2"
      (pointerdown)="scrub($event)"
      (pointermove)="scrub($event)"
      (pointerleave)="selected.set(null)"
    >
      <input
        type="range"
        class="pointer-events-none absolute inset-0 size-full opacity-0"
        [attr.aria-label]="label()"
        [attr.aria-valuetext]="valueText()"
        min="0"
        [max]="bars().length - 1"
        [value]="selected() ?? bars().length - 1"
        #week
        (input)="selected.set(week.valueAsNumber)"
        (keydown.escape)="selected.set(null)"
      />
      <div class="flex h-full gap-px" aria-hidden="true">
        @for (column of columns(); track $index) {
          @let isSelected = $index === selected();
          <div class="relative flex-1" [style.--i]="$index / columns().length">
            <div
              class="bar absolute inset-x-0 flex min-h-0.5 origin-bottom flex-col"
              [style.bottom.%]="column.floor"
              [style.height.%]="column.height"
            >
              <div
                [style.flex-grow]="column.added"
                [class.bg-foreground]="isSelected"
                [class.bg-primary]="!isSelected && tone() === 'primary'"
                [class.bg-secondary]="!isSelected && tone() === 'secondary'"
              ></div>
              <div
                [style.flex-grow]="column.base"
                [class.bg-muted-foreground]="isSelected"
                [class.bg-primary/35]="!isSelected"
              ></div>
            </div>
            <div
              class="bar absolute inset-x-0 origin-top"
              [style.top.%]="100 - column.floor"
              [style.height.%]="column.removedHeight"
              [class.bg-foreground]="isSelected"
              [class.bg-accent]="!isSelected"
            ></div>
          </div>
        }
      </div>
    </div>
  `,
  styles: `
    .bar {
      animation: rise 500ms cubic-bezier(0.16, 1, 0.3, 1) backwards;
      animation-delay: calc(var(--i) * 400ms);
    }
    @keyframes rise {
      from {
        transform: scaleY(0);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .bar {
        animation: none;
      }
    }
  `,
})
export class WeekChartComponent {
  readonly bars = input.required<WeekBar[]>();
  readonly tone = input.required<'primary' | 'secondary'>();
  readonly label = input.required<string>();
  /** What the picked week says, for screen readers. */
  readonly valueText = input.required<string>();
  /** Index of the picked week, or null for all time. */
  readonly selected = model.required<number | null>();

  protected readonly columns = computed(() => {
    const bars = this.bars();
    const maxAbove = Math.max(...bars.map(({base, added}) => base + added));
    const maxBelow = Math.max(...bars.map(({removed}) => removed));
    const percent = (value: number) =>
      (value / (maxAbove + maxBelow || 1)) * 100;

    return bars.map(({base, added, removed}) => ({
      // An empty week keeps its sliver of `added`.
      added: base + added > 0 ? added : 1,
      base,
      floor: percent(maxBelow),
      height: percent(base + added),
      removedHeight: percent(removed),
    }));
  });

  protected scrub(event: PointerEvent): void {
    const {left, width} = (
      event.currentTarget as HTMLElement
    ).getBoundingClientRect();
    const count = this.bars().length;
    const index = Math.floor(((event.clientX - left) / width) * count);
    this.selected.set(Math.min(count - 1, Math.max(0, index)));
  }
}
