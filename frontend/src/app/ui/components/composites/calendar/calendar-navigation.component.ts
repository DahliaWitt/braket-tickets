import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
  ViewEncapsulation,
} from '@angular/core';

import {calendarNavVariants} from './calendar.variants';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {ZardSelectComponent} from '@ui/components/primitives/select/select.component';

import {mergeClasses} from '@ui/utils/merge-classes';
import {logger} from '@/utils/logger';

@Component({
  selector: 'bra-calendar-navigation',
  imports: [ZardButtonComponent, ZardIconComponent, ZardSelectComponent],
  template: `
    <div [class]="navClasses()">
      <button
        type="button"
        z-button
        zType="ghost"
        zSize="sm"
        (click)="onPreviousClick()"
        [disabled]="isPreviousDisabled()"
        aria-label="Previous month"
        class="h-7 w-7 p-0"
      >
        <z-icon zType="chevron-left" />
      </button>

      <!-- Month and Year Selectors -->
      <div class="flex items-center space-x-2">
        <!-- Month Select -->
        <z-select
          [value]="currentMonth()"
          [zOptions]="monthOptions"
          zAriaLabel="Select month"
          (valueChange)="onMonthChange($event)"
        />

        <!-- Year Select -->
        <z-select
          [value]="currentYear()"
          [zOptions]="yearOptions()"
          zAriaLabel="Select year"
          (valueChange)="onYearChange($event)"
        />
      </div>

      <button
        type="button"
        z-button
        zType="ghost"
        zSize="sm"
        (click)="onNextClick()"
        [disabled]="isNextDisabled()"
        aria-label="Next month"
        class="h-7 w-7 p-0"
      >
        <z-icon zType="chevron-right" />
      </button>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  exportAs: 'zCalendarNavigation',
})
export class BraCalendarNavigationComponent {
  // Inputs
  readonly currentMonth = input.required<string>();
  readonly currentYear = input.required<string>();
  readonly minDate = input<Date | null>(null);
  readonly maxDate = input<Date | null>(null);
  readonly disabled = input<boolean>(false);

  // Outputs
  readonly monthChange = output<string>();
  readonly yearChange = output<string>();
  readonly previousMonth = output();
  readonly nextMonth = output();

  protected readonly monthOptions = [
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
  ].map((label, index) => ({value: index.toString(), label}));

  protected readonly navClasses = computed(() =>
    mergeClasses(calendarNavVariants()),
  );

  protected readonly yearOptions = computed(() => {
    const minYear =
      this.minDate()?.getFullYear() ?? new Date().getFullYear() - 10;
    const maxYear =
      this.maxDate()?.getFullYear() ?? new Date().getFullYear() + 10;
    const years = [];
    for (let i = minYear; i <= maxYear; i++) {
      years.push({value: i.toString(), label: i.toString()});
    }
    return years;
  });

  protected isPreviousDisabled(): boolean {
    if (this.disabled()) return true;

    const minDate = this.minDate();
    if (!minDate) return false;

    const currentMonth = Number.parseInt(this.currentMonth());
    const currentYear = Number.parseInt(this.currentYear());
    const lastDayOfPreviousMonth = new Date(currentYear, currentMonth, 0);

    return lastDayOfPreviousMonth.getTime() < minDate.getTime();
  }

  protected isNextDisabled(): boolean {
    if (this.disabled()) return true;

    const maxDate = this.maxDate();
    if (!maxDate) return false;

    const currentMonth = Number.parseInt(this.currentMonth());
    const currentYear = Number.parseInt(this.currentYear());
    const nextMonth = new Date(currentYear, currentMonth + 1, 1);

    return nextMonth.getTime() > maxDate.getTime();
  }

  protected onPreviousClick(): void {
    this.previousMonth.emit();
  }

  protected onNextClick(): void {
    this.nextMonth.emit();
  }

  protected onMonthChange(month: string | string[]): void {
    if (Array.isArray(month)) {
      logger.warn(
        'Calendar navigation received array for month selection, expected single value. Ignoring:',
        month,
      );
      return;
    }
    this.monthChange.emit(month);
  }

  protected onYearChange(year: string | string[]): void {
    if (Array.isArray(year)) {
      logger.warn(
        'Calendar navigation received array for year selection, expected single value. Ignoring:',
        year,
      );
      return;
    }
    this.yearChange.emit(year);
  }
}
