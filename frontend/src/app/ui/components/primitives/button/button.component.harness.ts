import {
  type BaseHarnessFilters,
  ComponentHarness,
  HarnessPredicate,
} from '@angular/cdk/testing';

export interface ZardButtonHarnessFilters extends BaseHarnessFilters {
  text?: string | RegExp;
}

export class ZardButtonComponentHarness extends ComponentHarness {
  static hostSelector = 'z-button, button[z-button], a[z-button]';

  static with(
    options: ZardButtonHarnessFilters,
  ): HarnessPredicate<ZardButtonComponentHarness> {
    return new HarnessPredicate(ZardButtonComponentHarness, options).addOption(
      'text',
      options.text,
      (harness, text) =>
        HarnessPredicate.stringMatches(harness.getText(), text),
    );
  }

  async getText(): Promise<string> {
    const host = await this.host();
    return host.text();
  }

  async click(): Promise<void> {
    const host = await this.host();
    return host.click();
  }

  async isDisabled(): Promise<boolean> {
    const host = await this.host();
    const disabled = await host.getAttribute('disabled');
    const ariaDisabled = await host.getAttribute('aria-disabled');
    const dataDisabled = await host.getAttribute('data-disabled');
    return (
      disabled !== null || ariaDisabled === 'true' || dataDisabled !== null
    );
  }

  async isLoading(): Promise<boolean> {
    const spinner = await this.locatorForOptional(
      '[data-slot="button-spinner"]',
    )();
    return spinner !== null;
  }

  async getAriaBusy(): Promise<string | null> {
    const host = await this.host();
    return host.getAttribute('aria-busy');
  }

  async getAriaLabel(): Promise<string | null> {
    const host = await this.host();
    return host.getAttribute('aria-label');
  }

  async getAriaDisabled(): Promise<string | null> {
    const host = await this.host();
    return host.getAttribute('aria-disabled');
  }

  async getHref(): Promise<string | null> {
    const host = await this.host();
    return host.getAttribute('href');
  }

  async getRole(): Promise<string | null> {
    const host = await this.host();
    return host.getAttribute('role');
  }

  async getTabIndex(): Promise<string | null> {
    const host = await this.host();
    return host.getAttribute('tabindex');
  }

  async keydown(key: string): Promise<void> {
    const host = await this.host();
    await host.dispatchEvent('keydown', {key});
  }
}
