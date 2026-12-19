import {ComponentHarness} from '@angular/cdk/testing';
import {BraTicketTierOptionHarness} from '@ui/components/composites/ticket-tier-option/ticket-tier-option.component.harness';
import {BraSegmentedControlHarness} from '@ui/components/primitives/segmented-control/segmented-control.component.harness';
import {waitForHarnessCondition} from '@/testing/harness-wait';

/** Who the preview stands in for, by the switch's labels. */
export type BuyerPreviewAudienceLabel = 'vetted user' | 'not vetted';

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

  private readonly audienceSwitch = this.locatorFor(
    BraSegmentedControlHarness.with({label: 'preview as'}),
  );

  /** Label of the audience the preview stands in for. */
  async getAudience(): Promise<string | null> {
    return (await this.audienceSwitch()).getSelectedLabel();
  }

  async getAudienceLabels(): Promise<string[]> {
    return (await this.audienceSwitch()).getLabels();
  }

  async setAudience(label: BuyerPreviewAudienceLabel): Promise<void> {
    await (await this.audienceSwitch()).select(label);
    await waitForHarnessCondition(
      async () => (await this.getAudience()) === label,
      {description: `buyer preview to show ${label}`},
    );
  }

  /** The audience switch, for keyboard checks. */
  getAudienceSwitch(): Promise<BraSegmentedControlHarness> {
    return this.audienceSwitch();
  }

  /**
   * Each shown tier's vetted mark for this audience, in order: `none`,
   * `granted` (marked vetted-only, pickable), or `locked`.
   */
  async getTierAccess(): Promise<{name: string; access: string | null}[]> {
    const tiers = await this.getTiers();
    return Promise.all(
      tiers.map(async (tier) => ({
        name: await tier.getName(),
        access: await (await tier.host()).getAttribute('data-vetted-access'),
      })),
    );
  }

  /** Note under the preview about what this audience misses, or null. */
  async getAudienceNote(): Promise<string | null> {
    const note = await this.locatorForOptional(
      '[data-testid="buyer-preview-audience-note"]',
    )();
    return note ? (await note.text()).trim() : null;
  }

  /** Text shown in place of an empty tier list, or null when tiers show. */
  async getEmptyText(): Promise<string | null> {
    const empty = await this.locatorForOptional(
      '[data-testid="buyer-preview-empty"]',
    )();
    return empty ? (await empty.text()).trim() : null;
  }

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

  /** The total as shown: "$25.00", or "—" when there is nothing to pay for. */
  async getTotal(): Promise<string> {
    return (await (await this.totalEl()).text()).trim();
  }

  /**
   * Why there is no total, as shown under the dash and read in its place, or
   * null when a total shows. Null too if the reason is only for screen
   * readers, so a sighted organizer would see a bare dash.
   */
  async getTotalReason(): Promise<string | null> {
    const total = await this.totalEl();
    if ((await total.getAttribute('aria-hidden')) !== 'true') return null;
    const reason = await this.locatorForOptional(
      '[data-testid="buyer-preview-total-reason"]',
    )();
    if (!reason || (await reason.hasClass('sr-only'))) return null;
    return (await reason.text()).trim();
  }

  /** Note that signed-out visitors see no prices, or null. */
  async getSignedOutNote(): Promise<string | null> {
    const note = await this.locatorForOptional(
      '[data-testid="buyer-preview-signed-out-note"]',
    )();
    return note ? (await note.text()).trim() : null;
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
