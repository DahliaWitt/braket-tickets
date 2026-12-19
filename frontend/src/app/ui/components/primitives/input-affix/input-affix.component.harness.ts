import {
  ContentContainerComponentHarness,
  HarnessPredicate,
  type BaseHarnessFilters,
} from '@angular/cdk/testing';

export class BraInputAffixHarness extends ContentContainerComponentHarness<string> {
  static hostSelector = 'bra-input-affix';

  static with(
    options: BaseHarnessFilters = {},
  ): HarnessPredicate<BraInputAffixHarness> {
    return new HarnessPredicate(BraInputAffixHarness, options);
  }

  private readonly leadingSlot = this.locatorForOptional(
    '[data-slot="leading"]',
  );
  private readonly trailingSlot = this.locatorForOptional(
    '[data-slot="trailing"]',
  );

  /** Leading text affix, or null when there is none or it is an icon. */
  async getLeadingText(): Promise<string | null> {
    const slot = await this.leadingSlot();
    if (!slot || (await slot.getAttribute('data-icon'))) return null;
    return (await slot.text()).trim();
  }

  async getTrailingText(): Promise<string | null> {
    const slot = await this.trailingSlot();
    if (!slot || (await slot.getAttribute('data-icon'))) return null;
    return (await slot.text()).trim();
  }

  /** Icon name of the leading affix, or null. */
  async getLeadingIcon(): Promise<string | null> {
    return (await this.leadingSlot())?.getAttribute('data-icon') ?? null;
  }

  async getTrailingIcon(): Promise<string | null> {
    return (await this.trailingSlot())?.getAttribute('data-icon') ?? null;
  }

  /** Every rendered affix is hidden from assistive tech. */
  async areAffixesDecorative(): Promise<boolean> {
    const slots = [await this.leadingSlot(), await this.trailingSlot()].filter(
      (slot) => slot !== null,
    );
    const hidden = await Promise.all(
      slots.map(
        async (slot) => (await slot.getAttribute('aria-hidden')) === 'true',
      ),
    );
    return hidden.every(Boolean);
  }

  /** Whether the host reserves input padding for the given side. */
  async reservesSpace(side: 'leading' | 'trailing'): Promise<boolean> {
    const className = (await (await this.host()).getAttribute('class')) ?? '';
    const prefix = side === 'leading' ? '[&>input]:pl-' : '[&>input]:pr-';
    return className.split(/\s+/).some((token) => token.startsWith(prefix));
  }
}
