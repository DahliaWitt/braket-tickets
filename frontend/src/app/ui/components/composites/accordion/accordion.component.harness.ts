import {
  ComponentHarness,
  ContentContainerComponentHarness,
  HarnessPredicate,
  type BaseHarnessFilters,
} from '@angular/cdk/testing';
import {waitForHarnessCondition} from '@/testing/harness-wait';

export interface ZardAccordionItemHarnessFilters extends BaseHarnessFilters {
  /** Matches the projected `[zAccordionTitle]` text. */
  title?: string | RegExp;
  /** Matches the item's `zValue`. */
  value?: string;
}

export class ZardAccordionItemHarness extends ContentContainerComponentHarness<string> {
  static hostSelector = 'z-accordion-item';

  static with(
    options: ZardAccordionItemHarnessFilters = {},
  ): HarnessPredicate<ZardAccordionItemHarness> {
    return new HarnessPredicate(ZardAccordionItemHarness, options)
      .addOption('title', options.title, (harness, title) =>
        HarnessPredicate.stringMatches(harness.getTitle(), title),
      )
      .addOption(
        'value',
        options.value,
        async (harness, value) => (await harness.getValue()) === value,
      );
  }

  private readonly trigger = this.locatorFor('[data-slot="accordion-trigger"]');
  private readonly title = this.locatorFor('[data-slot="accordion-title"]');
  private readonly summary = this.locatorFor('[data-slot="accordion-summary"]');
  private readonly meta = this.locatorFor('[data-slot="accordion-meta"]');
  private readonly panel = this.locatorFor('[data-slot="accordion-panel"]');
  private readonly heading = this.locatorForOptional(
    ':scope > [data-slot="accordion-header"] [role="heading"]',
  );

  async getValue(): Promise<string | null> {
    return (await this.host()).getAttribute('data-value');
  }

  async getTitle(): Promise<string> {
    return (await (await this.title()).text()).trim();
  }

  async getSummary(): Promise<string> {
    return (await (await this.summary()).text()).trim();
  }

  async getMeta(): Promise<string> {
    return (await (await this.meta()).text()).trim();
  }

  async isExpanded(): Promise<boolean> {
    return (
      (await (await this.trigger()).getAttribute('aria-expanded')) === 'true'
    );
  }

  async isDisabled(): Promise<boolean> {
    return (
      (await (await this.trigger()).getProperty<boolean>('disabled')) ?? false
    );
  }

  async toggle(): Promise<void> {
    await (await this.trigger()).click();
  }

  /** Opens the item and waits for the panel to render (zoneless Playwright does not wait). */
  async expand(): Promise<void> {
    if (await this.isExpanded()) return;
    await this.toggle();
    await this.waitForExpanded(true);
  }

  async collapse(): Promise<void> {
    if (!(await this.isExpanded())) return;
    await this.toggle();
    await this.waitForExpanded(false);
  }

  private async waitForExpanded(expanded: boolean): Promise<void> {
    await waitForHarnessCondition(
      async () =>
        (await this.isExpanded()) === expanded &&
        (await this.isPanelVisible()) === expanded,
      {description: `accordion item to ${expanded ? 'open' : 'close'}`},
    );
  }

  async focusTrigger(): Promise<void> {
    await (await this.trigger()).focus();
  }

  async isTriggerFocused(): Promise<boolean> {
    return (await this.trigger()).isFocused();
  }

  /** Tag name of the trigger; `button` means Enter and Space work natively. */
  async getTriggerTagName(): Promise<string> {
    return (
      await (await this.trigger()).getProperty<string>('tagName')
    ).toLowerCase();
  }

  /** `true` when the trigger points at the panel and the panel is labelled by the trigger. */
  async hasLinkedRegion(): Promise<boolean> {
    const trigger = await this.trigger();
    const panel = await this.panel();
    const [controls, panelId, labelledBy, triggerId, role] = await Promise.all([
      trigger.getAttribute('aria-controls'),
      panel.getAttribute('id'),
      panel.getAttribute('aria-labelledby'),
      trigger.getAttribute('id'),
      panel.getAttribute('role'),
    ]);
    return (
      role === 'region' &&
      !!controls &&
      controls === panelId &&
      !!triggerId &&
      labelledBy === triggerId
    );
  }

  /** Heading level wrapping the trigger, or null when the item has none. */
  async getHeadingLevel(): Promise<number | null> {
    const heading = await this.heading();
    const level = await heading?.getAttribute('aria-level');
    return level ? Number(level) : null;
  }

  /** Whether the body is shown (panel not hidden). */
  async isPanelVisible(): Promise<boolean> {
    return !(await (await this.panel()).getProperty<boolean>('hidden'));
  }

  async getPanelText(): Promise<string> {
    return (await (await this.panel()).text()).trim();
  }
}

export class ZardAccordionHarness extends ComponentHarness {
  static hostSelector = 'z-accordion';

  async getItems(
    filters: ZardAccordionItemHarnessFilters = {},
  ): Promise<ZardAccordionItemHarness[]> {
    const groupId = await (await this.host()).getAttribute('data-accordion-id');
    const items = await this.locatorForAll(
      ZardAccordionItemHarness.with(filters),
    )();
    if (!groupId) return items;
    const owners = await Promise.all(
      items.map(async (item) =>
        (await item.host()).getAttribute('data-accordion-owner'),
      ),
    );
    return items.filter((_, index) => owners[index] === groupId);
  }

  async getItem(
    filters: ZardAccordionItemHarnessFilters,
  ): Promise<ZardAccordionItemHarness> {
    const items = await this.getItems(filters);
    if (items.length === 0) {
      throw new Error(
        `Failed to find accordion item matching ${JSON.stringify(filters)}`,
      );
    }
    return items[0];
  }

  /** Values of the expanded items (at most one in a single-open group). */
  async getExpandedValues(): Promise<(string | null)[]> {
    const items = await this.getItems();
    const expanded = await Promise.all(items.map((item) => item.isExpanded()));
    const values = await Promise.all(items.map((item) => item.getValue()));
    return values.filter((_, index) => expanded[index]);
  }
}
