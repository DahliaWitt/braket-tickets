import {
  ComponentHarness,
  HarnessPredicate,
  type BaseHarnessFilters,
} from '@angular/cdk/testing';

export interface BraTicketTierOptionHarnessFilters extends BaseHarnessFilters {
  /** Tier name, exact string or pattern. */
  name?: string | RegExp;
}

export class BraTicketTierOptionHarness extends ComponentHarness {
  static hostSelector = 'bra-ticket-tier-option';

  static with(
    options: BraTicketTierOptionHarnessFilters = {},
  ): HarnessPredicate<BraTicketTierOptionHarness> {
    return new HarnessPredicate(BraTicketTierOptionHarness, options).addOption(
      'name',
      options.name,
      (harness, name) =>
        HarnessPredicate.stringMatches(harness.getName(), name),
    );
  }

  private readonly _button = this.locatorFor(
    '[data-slot="tier-option-button"]',
  );

  private async optionalText(slot: string): Promise<string | null> {
    const el = await this.locatorForOptional(`[data-slot="${slot}"]`)();
    return el ? (await el.text()).trim() : null;
  }

  async getName(): Promise<string> {
    return (await this.optionalText('tier-option-name')) ?? '';
  }

  async getPriceText(): Promise<string> {
    return (await this.optionalText('tier-option-price')) ?? '';
  }

  /** Small label under the price ("min", or the range of a sliding scale). */
  async getPriceLabel(): Promise<string | null> {
    return this.optionalText('tier-option-price-label');
  }

  async getDescription(): Promise<string | null> {
    return this.optionalText('tier-option-description');
  }

  /** Longer note, shown only while the tier is selected. */
  async getDetails(): Promise<string | null> {
    return this.optionalText('tier-option-details');
  }

  /** Text of the area under a selected tier (note plus projected content). */
  async getPanelText(): Promise<string | null> {
    return this.optionalText('tier-option-panel');
  }

  /**
   * Whether the header sits tight on a panel below it. True only when the
   * panel holds a note or projected content; a panel holding nothing but
   * Angular's comment anchors counts as empty. Mirrors the button's `:has()`
   * bottom-padding utility.
   */
  async isHeaderTightToPanel(): Promise<boolean> {
    return (await this._button()).matchesSelector(
      ':has(+ [data-slot="tier-option-panel"]:not(:empty))',
    );
  }

  async isSelected(): Promise<boolean> {
    return (
      (await (await this._button()).getAttribute('aria-pressed')) === 'true'
    );
  }

  /** Cannot be picked: natively disabled, or `aria-disabled` while locked. */
  async isDisabled(): Promise<boolean> {
    const button = await this._button();
    return (
      ((await button.getProperty<boolean>('disabled')) ?? false) ||
      (await button.getAttribute('aria-disabled')) === 'true'
    );
  }

  /** Natively disabled, so out of the tab order. */
  async isNativelyDisabled(): Promise<boolean> {
    return (
      (await (await this._button()).getProperty<boolean>('disabled')) ?? false
    );
  }

  private async nestedText(
    parent: string,
    child: string,
  ): Promise<string | null> {
    const el = await this.locatorForOptional(
      `[data-slot="${parent}"] [data-slot="${child}"]`,
    )();
    return el ? (await el.text()).trim() : null;
  }

  /** Shows the locked marker: the viewer may see but not buy the tier. */
  async isVettedLocked(): Promise<boolean> {
    return (await this.optionalText('tier-option-vetted-locked')) !== null;
  }

  /** Visible words of the locked marker ("vetted only"), or null. */
  async getVettedLockedText(): Promise<string | null> {
    return this.nestedText(
      'tier-option-vetted-locked',
      'tier-option-vetted-label',
    );
  }

  /** What a screen reader hears after the locked marker's visible words. */
  async getVettedLockedScreenReaderText(): Promise<string | null> {
    return this.nestedText(
      'tier-option-vetted-locked',
      'tier-option-vetted-sr',
    );
  }

  /** Shows the marker on a vetted-only tier the viewer qualifies for. */
  async isVettedGranted(): Promise<boolean> {
    return (await this.optionalText('tier-option-vetted-granted')) !== null;
  }

  /** Visible words of the granted marker ("vetted only"), or null. */
  async getVettedGrantedText(): Promise<string | null> {
    return this.nestedText(
      'tier-option-vetted-granted',
      'tier-option-vetted-label',
    );
  }

  /** What a screen reader hears after the granted marker's visible words. */
  async getVettedGrantedScreenReaderText(): Promise<string | null> {
    return this.nestedText(
      'tier-option-vetted-granted',
      'tier-option-vetted-sr',
    );
  }

  /** Whether the card edge is dashed (locked tiers). */
  async hasDashedBorder(): Promise<boolean> {
    return (await this.host()).hasClass('border-dashed');
  }

  /**
   * Whether the card edge uses the stronger neutral that stays visible on the
   * dark background (locked tiers), rather than the faint `border-border`.
   */
  async hasStrongEdge(): Promise<boolean> {
    const host = await this.host();
    return (
      (await host.hasClass('border-muted-foreground/60')) &&
      !(await host.hasClass('border-border'))
    );
  }

  /** The button's accessible name as text content (name, price, and status). */
  async getButtonText(): Promise<string> {
    return (await (await this._button()).text()).replace(/\s+/g, ' ').trim();
  }

  /** Shows the link-style hand cursor on hover (not-allowed while disabled). */
  async hasPointerCursor(): Promise<boolean> {
    return (await this._button()).hasClass('cursor-pointer');
  }

  /** Whether hovering the card changes its border or fill. */
  async hasHoverState(): Promise<boolean> {
    const host = await this.host();
    return (
      (await host.hasClass('hover:bg-muted/40')) ||
      (await host.hasClass('hover:bg-secondary/10'))
    );
  }

  async isSoldOut(): Promise<boolean> {
    return (await this.optionalText('tier-option-sold-out')) !== null;
  }

  async isSalesStopped(): Promise<boolean> {
    return (await this.optionalText('tier-option-sales-stopped')) !== null;
  }

  /** "Sold Out", "Sales ended", "vetted only", or null when the tier can be picked. */
  async getUnavailableText(): Promise<string | null> {
    return (
      (await this.optionalText('tier-option-sales-stopped')) ??
      (await this.optionalText('tier-option-sold-out')) ??
      (await this.getVettedLockedText())
    );
  }

  /** Drawn as unavailable or disabled: muted fill, name, and price. */
  async isDimmed(): Promise<boolean> {
    return (await (await this.host()).getAttribute('data-dimmed')) !== null;
  }

  /** Whether the card fades with opacity, which drags its text below AA. */
  async usesOpacity(): Promise<boolean> {
    const classes = (await (await this.host()).getAttribute('class')) ?? '';
    return classes.split(/\s+/).some((name) => name.startsWith('opacity-'));
  }

  /** Whether the name and price use the muted text token. */
  async hasMutedText(): Promise<boolean> {
    const name = await this.locatorFor('[data-slot="tier-option-name"]')();
    const price = await this.locatorFor('[data-slot="tier-option-price"]')();
    return (
      (await name.hasClass('text-muted-foreground')) &&
      (await price.hasClass('text-muted-foreground'))
    );
  }

  /**
   * Whether the price is drawn lighter than the tier name, as on a locked
   * tier, so it does not read as a price the buyer can pay.
   */
  async isPriceLighterThanName(): Promise<boolean> {
    const price = await this.locatorFor('[data-slot="tier-option-price"]')();
    return price.hasClass('text-muted-foreground/80');
  }

  async isPriceStruckThrough(): Promise<boolean> {
    const price = await this.locatorFor('[data-slot="tier-option-price"]')();
    return price.hasClass('line-through');
  }

  async getTestId(): Promise<string | null> {
    return (await this._button()).getAttribute('data-testid');
  }

  async click(): Promise<void> {
    await (await this._button()).click();
  }

  async focus(): Promise<void> {
    await (await this._button()).focus();
  }

  async isFocused(): Promise<boolean> {
    return (await this._button()).isFocused();
  }
}
