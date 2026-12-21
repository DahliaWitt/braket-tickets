import {ComponentHarness} from '@angular/cdk/testing';
import {BraTicketTierOptionHarness} from '@ui/components/composites/ticket-tier-option/ticket-tier-option.component.harness';

export class EventBuyerPreviewHarness extends ComponentHarness {
  static hostSelector = 'app-event-buyer-preview';

  private readonly eventTitle = this.locatorFor(
    '[data-testid="buyer-preview-event-title"]',
  );
  private readonly totalEl = this.locatorFor(
    '[data-testid="buyer-preview-total"]',
  );
  private readonly amount = this.locatorForOptional(
    '[data-testid="buyer-preview-amount"]',
  );

  getTiers(): Promise<BraTicketTierOptionHarness[]> {
    return this.locatorForAll(BraTicketTierOptionHarness)();
  }

  /**
   * Tier names as rendered. The card uppercases them with CSS, so compare
   * case-insensitively in Playwright.
   */
  async getTierNames(): Promise<string[]> {
    const tiers = await this.getTiers();
    return Promise.all(tiers.map((tier) => tier.getName()));
  }

  /** Name of the selected tier, or null when none is selected. */
  async getSelectedTierName(): Promise<string | null> {
    for (const tier of await this.getTiers()) {
      if (await tier.isSelected()) return tier.getName();
    }
    return null;
  }

  /** Clicks the tier whose name matches, ignoring case. */
  async clickTier(name: string): Promise<void> {
    const wanted = name.trim().toLowerCase();
    for (const tier of await this.getTiers()) {
      if ((await tier.getName()).trim().toLowerCase() === wanted) {
        await tier.click();
        return;
      }
    }
    throw new Error(`No buyer-view tier named "${name}"`);
  }

  async getEventTitle(): Promise<string> {
    return (await (await this.eventTitle()).text()).trim();
  }

  async getTotal(): Promise<string> {
    return (await (await this.totalEl()).text()).trim();
  }

  /** Text of the amount stand-in under a selected range tier, or null. */
  async getAmountText(): Promise<string | null> {
    const el = await this.amount();
    return el ? (await el.text()).trim() : null;
  }

  /** Note tying the editor's "sales stopped" to the card's "sales ended", or null. */
  async getStoppedNote(): Promise<string | null> {
    const note = await this.locatorForOptional(
      '[data-testid="buyer-preview-stopped-note"]',
    )();
    return note ? (await note.text()).trim() : null;
  }

  /** Where the amount stand-in's thumb sits (its inline `left`), or null. */
  async getAmountThumbLeft(): Promise<string | null> {
    const thumb = await this.locatorForOptional(
      '[data-testid="buyer-preview-amount-thumb"]',
    )();
    return thumb ? thumb.getCssValue('left') : null;
  }

  /** Note shown under a selected tier whose price is not valid, or null. */
  async getPriceNote(): Promise<string | null> {
    const note = await this.locatorForOptional(
      '[data-testid="buyer-preview-price-note"]',
    )();
    return note ? (await note.text()).trim() : null;
  }

  /**
   * The stand-in is display only: no field, and no button that submits. A
   * button with no `type` submits by default, so this reads the `type`
   * property rather than the attribute.
   */
  async hasFormControls(): Promise<boolean> {
    const fields = await this.locatorForAll('input, select, textarea')();
    if (fields.length > 0) return true;
    for (const button of await this.locatorForAll('button')()) {
      if ((await button.getProperty<string>('type')) === 'submit') return true;
    }
    return false;
  }
}
