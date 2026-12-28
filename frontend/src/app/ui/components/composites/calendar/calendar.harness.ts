import {ComponentHarness} from '@angular/cdk/testing';

export class BraCalendarComponentHarness extends ComponentHarness {
  static hostSelector = 'bra-calendar';

  private readonly grid = this.locatorFor('[role="grid"]');
  private readonly previousButton = this.locatorFor(
    'button[aria-label="Previous month"]',
  );
  private readonly nextButton = this.locatorFor(
    'button[aria-label="Next month"]',
  );
  private readonly selectedDay = this.locatorForOptional(
    '[role="gridcell"][aria-selected="true"]',
  );

  /** The month on screen, e.g. "Feb 2026". */
  async getMonth(): Promise<string | null> {
    return (await this.grid()).getAttribute('aria-label');
  }

  async clickPreviousMonth(): Promise<void> {
    await (await this.previousButton()).click();
  }

  async clickNextMonth(): Promise<void> {
    await (await this.nextButton()).click();
  }

  async isPreviousMonthDisabled(): Promise<boolean> {
    return (await this.previousButton()).getProperty<boolean>('disabled');
  }

  async isNextMonthDisabled(): Promise<boolean> {
    return (await this.nextButton()).getProperty<boolean>('disabled');
  }

  async focusNextMonthButton(): Promise<void> {
    await (await this.nextButton()).focus();
  }

  async isNextMonthButtonFocused(): Promise<boolean> {
    return (await this.nextButton()).isFocused();
  }

  /** Clicks a day by its full name, e.g. "Friday, February 13, 2026". */
  async clickDay(name: string): Promise<void> {
    await (await this.locatorFor(`button[aria-label="${name}"]`)()).click();
  }

  /** Full name of the selected day, or null. */
  async getSelectedDay(): Promise<string | null> {
    return (await this.selectedDay())?.getAttribute('aria-label') ?? null;
  }

  /** Day numbers that can be picked, in grid order. */
  async getEnabledDays(): Promise<string[]> {
    const days = await this.locatorForAll(
      '[role="gridcell"]:not([aria-disabled="true"])',
    )();
    return Promise.all(days.map((day) => day.text()));
  }
}
