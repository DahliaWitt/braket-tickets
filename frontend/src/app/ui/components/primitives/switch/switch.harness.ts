import { ComponentHarness } from '@angular/cdk/testing';

export class ZardSwitchHarness extends ComponentHarness {
  static hostSelector = 'z-switch';

  private getButton = this.locatorFor('button[role="switch"]');

  async isChecked(): Promise<boolean> {
    const btn = await this.getButton();
    return (await btn.getAttribute('aria-checked')) === 'true';
  }

  async isDisabled(): Promise<boolean> {
    const btn = await this.getButton();
    return (await btn.getProperty<boolean>('disabled')) ?? false;
  }

  async toggle(): Promise<void> {
    const btn = await this.getButton();
    return btn.click();
  }

  /**
   * Text of the `<label>` whose `for` points at the switch button, which is
   * the button's accessible name. Throws when no label is tied to the button,
   * so a broken `for` binding fails instead of reading a detached label.
   */
  async getLabel(): Promise<string> {
    const id = await (await this.getButton()).getAttribute('id');
    if (id) {
      for (const label of await this.locatorForAll('label')()) {
        if ((await label.getAttribute('for')) === id) return label.text();
      }
    }
    throw new Error('No <label for> is tied to the switch button');
  }
}
