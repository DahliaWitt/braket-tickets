import {
  afterNextRender,
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
  viewChild,
} from '@angular/core';

import {BrnCalendar, BrnCalendarImports} from '@spartan-ng/brain/calendar';

import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {ZardSelectItemComponent} from '@ui/components/primitives/select/select-item.component';
import {ZardSelectComponent} from '@ui/components/primitives/select/select.component';

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/**
 * A single-date month calendar: Braket styling on
 * `@spartan-ng/brain/calendar`, which owns the day grid, date limits and
 * keyboard navigation. Dates are local midnights.
 */
@Component({
  selector: 'bra-calendar',
  imports: [
    BrnCalendarImports,
    ZardButtonComponent,
    ZardIconComponent,
    ZardSelectComponent,
    ZardSelectItemComponent,
  ],
  template: `
    <div
      brnCalendar
      class="w-fit p-3 text-popover-foreground"
      [date]="selected()"
      [min]="minDate() ?? undefined"
      [max]="maxDate() ?? undefined"
      [disabled]="disabled()"
      (dateChange)="onDateChange($event)"
    >
      <div class="mb-4 flex items-center justify-between gap-2">
        <button
          type="button"
          z-button
          zType="ghost"
          zSize="sm"
          class="h-7 w-7 p-0"
          aria-label="Previous month"
          [disabled]="!canShowMonth(month() - 1)"
          (click)="showMonth(year(), month() - 1)"
        >
          <z-icon zType="chevron-left" />
        </button>
        <!-- Tighter menus on phones, so the calendar fits a 320px screen. -->
        <div class="flex items-center space-x-2 max-sm:[&_button]:px-2">
          <z-select
            zAriaLabel="Select month"
            [zValue]="month().toString()"
            [zLabel]="months[month()]"
            (zSelectionChange)="showMonth(year(), +$event)"
          >
            @for (name of months; track name) {
              <z-select-item
                [zValue]="$index.toString()"
                [zDisabled]="!canShowMonth($index)"
                >{{ name }}</z-select-item
              >
            }
          </z-select>
          <z-select
            zAriaLabel="Select year"
            [zValue]="year().toString()"
            [zLabel]="year().toString()"
            (zSelectionChange)="showMonth(+$event, month())"
          >
            @for (option of years(); track option) {
              <z-select-item [zValue]="option.toString()">{{
                option
              }}</z-select-item>
            }
          </z-select>
        </div>
        <button
          type="button"
          z-button
          zType="ghost"
          zSize="sm"
          class="h-7 w-7 p-0"
          aria-label="Next month"
          [disabled]="!canShowMonth(month() + 1)"
          (click)="showMonth(year(), month() + 1)"
        >
          <z-icon zType="chevron-right" />
        </button>
      </div>

      <table
        brnCalendarGrid
        class="mx-auto block w-fit font-mono"
        [attr.aria-label]="months[month()] + ' ' + year()"
      >
        <thead class="block">
          <tr class="flex">
            <th
              *brnCalendarWeekday="let weekday"
              scope="col"
              class="w-8 text-center text-[0.7rem] font-normal tracking-widest text-muted-foreground uppercase"
            >
              {{ weekdays[weekday] }}
            </th>
          </tr>
        </thead>
        <tbody class="mt-2 block">
          <tr *brnCalendarWeek="let week" class="mt-1 flex">
            @for (day of week; track day.getTime()) {
              <td brnCalendarCell class="size-8 p-0">
                <button
                  #cell="brnCalendarCellButton"
                  brnCalendarCellButton
                  type="button"
                  class="flex size-full cursor-pointer items-center justify-center rounded-md text-sm transition-colors hover:bg-primary/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/20 focus-visible:outline-none disabled:pointer-events-none disabled:text-muted-foreground disabled:opacity-40 data-outside:text-muted-foreground data-outside:opacity-60 data-outside:disabled:opacity-40 data-selected-single:bg-primary data-selected-single:text-primary-foreground data-selected-single:hover:bg-primary/90 data-today:bg-primary/10 data-today:text-primary data-today:ring-1 data-today:ring-primary/30"
                  [date]="day"
                  [attr.aria-label]="dayLabel.format(day)"
                  [attr.aria-current]="cell.today() ? 'date' : null"
                >
                  {{ day.getDate() }}
                </button>
              </td>
            }
          </tr>
        </tbody>
      </table>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BraCalendarComponent {
  readonly value = input<Date | null>(null);
  readonly minDate = input<Date | null>(null);
  readonly maxDate = input<Date | null>(null);
  readonly disabled = input(false, {transform: booleanAttribute});

  /** Focuses the selected day, or the first one on offer, once rendered. */
  readonly autoFocus = input(false, {transform: booleanAttribute});

  readonly dateChange = output<Date>();

  protected readonly months = MONTHS;
  protected readonly weekdays = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
  protected readonly dayLabel = new Intl.DateTimeFormat('en-US', {
    dateStyle: 'full',
  });

  /** The library loops forever on an Invalid Date, so treat one as empty. */
  protected readonly selected = computed(() => {
    const value = this.value();
    return value && !Number.isNaN(value.getTime()) ? value : undefined;
  });

  private readonly calendar =
    viewChild.required<BrnCalendar<Date>>(BrnCalendar);
  protected readonly month = computed(() =>
    this.calendar().focusedDate().getMonth(),
  );
  protected readonly year = computed(() =>
    this.calendar().focusedDate().getFullYear(),
  );
  protected readonly years = computed(() => {
    const thisYear = new Date().getFullYear();
    const first = this.minDate()?.getFullYear() ?? thisYear - 10;
    const last = this.maxDate()?.getFullYear() ?? thisYear + 10;
    return Array.from({length: last - first + 1}, (_, i) => first + i);
  });

  constructor() {
    afterNextRender(() => {
      const calendar = this.calendar();
      if (this.autoFocus()) calendar.setFocusedDate(calendar.focusedDate());
    });
  }

  protected canShowMonth(month: number): boolean {
    const min = this.minDate();
    const max = this.maxDate();
    return (
      !this.disabled() &&
      (!min || new Date(this.year(), month + 1, 0) >= min) &&
      (!max || new Date(this.year(), month, 1) <= max)
    );
  }

  /**
   * The library's own month buttons also move focus into the grid, so a
   * keyboard user could not press "next month" twice. This leaves focus on
   * the control.
   */
  protected showMonth(year: number, month: number): void {
    const calendar = this.calendar();
    const lastDay = new Date(year, month + 1, 0).getDate();
    const day = Math.min(calendar.focusedDate().getDate(), lastDay);
    calendar.focusedDate.set(
      calendar.constrainDate(new Date(year, month, day)),
    );
  }

  protected onDateChange(date: Date | undefined): void {
    // Picking the selected day again makes the library clear it. A date field
    // treats that as confirming the day, so put it back, which emits it.
    if (date) this.dateChange.emit(date);
    else this.calendar().date.set(this.selected());
  }
}
