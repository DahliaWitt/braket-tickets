import {ComponentHarness, TestKey} from '@angular/cdk/testing';

export class BraDatePickerComponentHarness extends ComponentHarness {
  static hostSelector = 'bra-date-picker, [bra-date-picker]';

  private getTriggerButton = this.locatorFor(
    'button[type="button"]:not([data-testid="date-picker-clear"])',
  );
  private getCalendarIconIfPresent = this.locatorForOptional(
    'button[type="button"]:not([data-testid="date-picker-clear"]) z-icon',
  );
  private getClearButtonIfPresent = this.locatorForOptional(
    '[data-testid="date-picker-clear"]',
  );

  /** Returns the display text shown on the trigger button (date or placeholder). */
  async getDisplayText(): Promise<string> {
    const btn = await this.getTriggerButton();
    const span = await btn.text();
    // Strip leading/trailing whitespace and the calendar icon text
    return span.trim();
  }

  /** Returns true if the trigger's trailing calendar icon is visible. */
  async isCalendarIconVisible(): Promise<boolean> {
    const icon = await this.getCalendarIconIfPresent();
    return icon !== null && !(await icon.hasClass('invisible'));
  }

  /** Returns true if the trigger button carries the given CSS class. */
  async triggerHasClass(className: string): Promise<boolean> {
    const btn = await this.getTriggerButton();
    return btn.hasClass(className);
  }

  /** Returns true if the trigger button is marked aria-invalid. */
  async isAriaInvalid(): Promise<boolean> {
    const btn = await this.getTriggerButton();
    return (await btn.getAttribute('aria-invalid')) === 'true';
  }

  /** Returns the trigger button's aria-describedby value. */
  async getAriaDescribedBy(): Promise<string | null> {
    const btn = await this.getTriggerButton();
    return btn.getAttribute('aria-describedby');
  }

  /** Returns true if the trigger button is disabled. */
  async isDisabled(): Promise<boolean> {
    const btn = await this.getTriggerButton();
    return (await btn.getAttribute('disabled')) !== null;
  }

  /** Returns the trigger button's accessible label. */
  async getAriaLabel(): Promise<string | null> {
    const btn = await this.getTriggerButton();
    return btn.getAttribute('aria-label');
  }

  /** Returns true if the popover trigger is currently marked as expanded. */
  async isOpen(): Promise<boolean> {
    const btn = await this.getTriggerButton();
    return (await btn.getAttribute('aria-expanded')) === 'true';
  }

  /** Returns true if the trigger button currently holds focus. */
  async isTriggerFocused(): Promise<boolean> {
    const btn = await this.getTriggerButton();
    return btn.matchesSelector(':focus');
  }

  /** Opens the date picker popover by clicking the trigger button. */
  async open(): Promise<void> {
    if (await this.isOpen()) {
      return;
    }
    await (await this.getTriggerButton()).click();
  }

  /** Closes the date picker popover by clicking the trigger button again. */
  async close(): Promise<void> {
    if (!(await this.isOpen())) {
      return;
    }
    await (await this.getTriggerButton()).click();
  }

  /** Clicks the trigger button to toggle the popover. */
  async toggle(): Promise<void> {
    await (await this.getTriggerButton()).click();
  }

  /** Returns true if the clear affordance is rendered (clearable + populated). */
  async hasClearButton(): Promise<boolean> {
    return (await this.getClearButtonIfPresent()) !== null;
  }

  /** Returns the clear button's accessible label, or null when hidden. */
  async getClearButtonLabel(): Promise<string | null> {
    const btn = await this.getClearButtonIfPresent();
    return btn ? btn.getAttribute('aria-label') : null;
  }

  /** Whether the clear affordance opts into a pointer cursor. */
  async clearButtonHasPointerCursor(): Promise<boolean> {
    const btn = await this.getClearButtonIfPresent();
    return btn ? btn.hasClass('cursor-pointer') : false;
  }

  /** Sends Escape from the clear affordance while leaving its value intact. */
  async dispatchEscapeFromClearButton(): Promise<void> {
    const btn = await this.getClearButtonIfPresent();
    if (!btn) {
      throw new Error(
        'Date picker has no clear button (not clearable or no value selected)',
      );
    }
    await btn.sendKeys(TestKey.ESCAPE);
  }

  /** Clears the selected date via the clear affordance. */
  async clear(): Promise<void> {
    const btn = await this.getClearButtonIfPresent();
    if (!btn) {
      throw new Error(
        'Date picker has no clear button (not clearable or no value selected)',
      );
    }
    await btn.click();
  }
}
