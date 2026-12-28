import {ComponentHarness, TestKey} from '@angular/cdk/testing';

/** The button that opens a popover. */
export class PopoverTriggerHarness extends ComponentHarness {
  static hostSelector = 'button[aria-haspopup="dialog"]';

  async click(): Promise<void> {
    await (await this.host()).click();
  }

  async pressEscape(): Promise<void> {
    await (await this.host()).sendKeys(TestKey.ESCAPE);
  }

  async isOpen(): Promise<boolean> {
    const expanded = await (await this.host()).getAttribute('aria-expanded');
    return expanded === 'true';
  }
}

/** The open panel. It renders in the overlay, so load it from the document root. */
export class PopoverContentHarness extends ComponentHarness {
  static hostSelector = 'z-popover';

  async getText(): Promise<string> {
    return (await this.host()).text();
  }

  async getAccessibleName(): Promise<string | null> {
    return (await this.host()).getAttribute('aria-label');
  }

  async click(): Promise<void> {
    await (await this.host()).click();
  }
}
