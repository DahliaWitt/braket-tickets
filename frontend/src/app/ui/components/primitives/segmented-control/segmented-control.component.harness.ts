import {
  ComponentHarness,
  HarnessPredicate,
  type BaseHarnessFilters,
  type TestElement,
} from '@angular/cdk/testing';

export interface BraSegmentedControlHarnessFilters extends BaseHarnessFilters {
  /** Matches the group's aria-label. */
  label?: string | RegExp;
}

export class BraSegmentedControlHarness extends ComponentHarness {
  static hostSelector = 'bra-segmented-control';

  static with(
    options: BraSegmentedControlHarnessFilters = {},
  ): HarnessPredicate<BraSegmentedControlHarness> {
    return new HarnessPredicate(BraSegmentedControlHarness, options).addOption(
      'label',
      options.label,
      async (harness, label) =>
        HarnessPredicate.stringMatches(
          (await harness.host()).getAttribute('aria-label'),
          label,
        ),
    );
  }

  private readonly segments = this.locatorForAll('button[role="radio"]');

  async getRole(): Promise<string | null> {
    return (await this.host()).getAttribute('role');
  }

  async getLabels(): Promise<string[]> {
    const segments = await this.segments();
    return Promise.all(segments.map(async (s) => (await s.text()).trim()));
  }

  /** Label of the checked option, or null when nothing is selected. */
  async getSelectedLabel(): Promise<string | null> {
    const segment = await this.findSegment(
      async (s) => (await s.getAttribute('aria-checked')) === 'true',
    );
    return segment ? (await segment.text()).trim() : null;
  }

  async getSelectedValue(): Promise<string | null> {
    const segment = await this.findSegment(
      async (s) => (await s.getAttribute('aria-checked')) === 'true',
    );
    return segment ? segment.getAttribute('data-value') : null;
  }

  async isOptionChecked(label: string): Promise<boolean> {
    const segment = await this.requireSegment(label);
    return (await segment.getAttribute('aria-checked')) === 'true';
  }

  async isOptionDisabled(label: string): Promise<boolean> {
    const segment = await this.requireSegment(label);
    return (await segment.getProperty<boolean>('disabled')) ?? false;
  }

  async select(label: string): Promise<void> {
    await (await this.requireSegment(label)).click();
  }

  /** Labels of options that are in the tab order (exactly one in a usable group). */
  async getTabStopLabels(): Promise<string[]> {
    const segments = await this.segments();
    const labels: string[] = [];
    for (const segment of segments) {
      if ((await segment.getAttribute('tabindex')) === '0') {
        labels.push((await segment.text()).trim());
      }
    }
    return labels;
  }

  async pressKeyOn(
    label: string,
    key: 'ArrowRight' | 'ArrowLeft' | 'ArrowUp' | 'ArrowDown' | 'Home' | 'End',
  ): Promise<void> {
    const segment = await this.requireSegment(label);
    await segment.focus();
    await segment.dispatchEvent('keydown', {key});
  }

  async getFocusedLabel(): Promise<string | null> {
    const segment = await this.findSegment((s) => s.isFocused());
    return segment ? (await segment.text()).trim() : null;
  }

  private async findSegment(
    predicate: (segment: TestElement) => Promise<boolean>,
  ): Promise<TestElement | null> {
    for (const segment of await this.segments()) {
      if (await predicate(segment)) return segment;
    }
    return null;
  }

  private async requireSegment(label: string): Promise<TestElement> {
    const segment = await this.findSegment(
      async (s) => (await s.text()).trim() === label,
    );
    if (!segment) throw new Error(`No segment labelled "${label}"`);
    return segment;
  }
}
