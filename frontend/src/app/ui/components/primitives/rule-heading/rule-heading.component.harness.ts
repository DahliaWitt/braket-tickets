import {
  ComponentHarness,
  HarnessPredicate,
  type BaseHarnessFilters,
} from '@angular/cdk/testing';

export interface BraRuleHeadingHarnessFilters extends BaseHarnessFilters {
  text?: string | RegExp;
}

export class BraRuleHeadingHarness extends ComponentHarness {
  static hostSelector = 'bra-rule-heading';

  static with(
    options: BraRuleHeadingHarnessFilters = {},
  ): HarnessPredicate<BraRuleHeadingHarness> {
    return new HarnessPredicate(BraRuleHeadingHarness, options).addOption(
      'text',
      options.text,
      (harness, text) =>
        HarnessPredicate.stringMatches(harness.getText(), text),
    );
  }

  private readonly heading = this.locatorFor('h2, h3, h4, h5, h6');
  private readonly rule = this.locatorForOptional('[data-slot="rule"]');

  async getText(): Promise<string> {
    return (await (await this.heading()).text()).trim();
  }

  async getLevel(): Promise<number> {
    const tag = await (await this.heading()).getProperty<string>('tagName');
    return Number(tag.slice(1));
  }

  /** The rule is decorative and hidden from assistive tech. */
  async hasDecorativeRule(): Promise<boolean> {
    const rule = await this.rule();
    return (await rule?.getAttribute('aria-hidden')) === 'true';
  }
}
