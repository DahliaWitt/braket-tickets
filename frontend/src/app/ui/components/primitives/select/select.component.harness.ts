import {ComboboxHarness} from '@angular/aria/combobox/testing';
import {
  ListboxHarness,
  type ListboxOptionHarness,
} from '@angular/aria/listbox/testing';
import {
  type BaseHarnessFilters,
  ComponentHarness,
  HarnessPredicate,
} from '@angular/cdk/testing';
import {waitForHarnessCondition} from '@/testing/harness-wait';

export class ZardSelectComponentHarness extends ComponentHarness {
  static hostSelector = 'z-select';

  static with(
    options: BaseHarnessFilters,
  ): HarnessPredicate<ZardSelectComponentHarness> {
    return new HarnessPredicate(ZardSelectComponentHarness, options);
  }

  private readonly combobox = this.locatorFor(ComboboxHarness);

  /** The selected option's label, or the placeholder. */
  async getSelectedText(): Promise<string> {
    return (await (await this.combobox()).host()).text();
  }

  async getTriggerAttribute(name: string): Promise<string | null> {
    return (await (await this.combobox()).host()).getAttribute(name);
  }

  async isOpen(): Promise<boolean> {
    return (await this.combobox()).isOpen();
  }

  async isDisabled(): Promise<boolean> {
    return (await (await this.combobox()).host()).getProperty('disabled');
  }

  async blur(): Promise<void> {
    await (await this.combobox()).blur();
  }

  async open(): Promise<void> {
    await (await this.combobox()).open();
    // Zoneless Playwright does not wait for the list to render.
    await waitForHarnessCondition(
      async () => (await this.options()).length > 0,
      {description: 'select options'},
    );
  }

  async getOptionLabels(): Promise<string[]> {
    await this.open();
    return Promise.all((await this.options()).map((o) => o.getText()));
  }

  async selectOption(label: string): Promise<void> {
    await this.open();
    for (const option of await this.options()) {
      if ((await option.getText()).trim() === label) return option.click();
    }
    throw new Error(`Option "${label}" not found in z-select`);
  }

  private async options(): Promise<ListboxOptionHarness[]> {
    if (!(await this.getTriggerAttribute('aria-controls'))) return [];
    const combobox = await this.combobox();
    return (await combobox.getPopupWidget(ListboxHarness)).getOptions();
  }
}
