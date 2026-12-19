import {ComponentHarness, type TestElement} from '@angular/cdk/testing';
import {waitForHarnessCondition} from '@/testing/harness-wait';
import {ZardAccordionItemHarness} from '@ui/components/composites/accordion/accordion.component.harness';
import {
  EventTicketTierFormHarness,
  type TicketTierVisibilityValue,
} from './ticket-tier-form.component.harness';
import {TicketTierVisibilityWarningsHarness} from './ticket-tier-visibility-warnings.component.harness';

async function isButtonDisabled(button: TestElement): Promise<boolean> {
  return (
    (await button.getAttribute('aria-disabled')) === 'true' ||
    (await button.getAttribute('disabled')) !== null
  );
}

/**
 * One tier row. Field getters and setters open the row first (rows start
 * collapsed), so callers can treat every tier as editable.
 */
export class EventTicketTierRowHarness extends ComponentHarness {
  static hostSelector = '[data-testid="ticket-tier"]';

  private readonly item = this.locatorFor(ZardAccordionItemHarness);
  private readonly openForm = this.locatorForOptional(
    EventTicketTierFormHarness,
  );
  private readonly moveUpButton = this.locatorFor(
    '[data-testid="ticket-tier-move-up"]',
  );
  private readonly moveDownButton = this.locatorFor(
    '[data-testid="ticket-tier-move-down"]',
  );
  private readonly titleText = this.locatorFor(
    '[data-testid="ticket-tier-title"]',
  );
  private readonly rowPrice = this.locatorFor(
    '[data-testid="ticket-tier-row-price"]',
  );
  private readonly rowSold = this.locatorFor(
    '[data-testid="ticket-tier-row-sold"]',
  );
  private readonly rowError = this.locatorForOptional(
    '[data-testid="ticket-tier-row-error"]',
  );
  private readonly rowVisibility = this.locatorForOptional(
    '[data-testid="ticket-tier-row-visibility"]',
  );
  private readonly rowSummary = this.locatorFor(
    '[data-testid="ticket-tier-row-summary"]',
  );
  private readonly rowCompact = this.locatorFor(
    '[data-testid="ticket-tier-row-compact"]',
  );

  /** Draft key of this tier (its saved id, or a client key for new tiers). */
  async getKey(): Promise<string | null> {
    return (await this.host()).getAttribute('data-tier-key');
  }

  async isOpen(): Promise<boolean> {
    return (await this.item()).isExpanded();
  }

  async open(): Promise<void> {
    await (await this.item()).expand();
    await this.forceStabilize();
  }

  /** Closes the row from its header. */
  async close(): Promise<void> {
    await (await this.item()).collapse();
    await this.forceStabilize();
  }

  /** The open row's form, opening the row first. */
  async form(): Promise<EventTicketTierFormHarness> {
    await this.open();
    const form = await this.openForm();
    if (!form) throw new Error('Tier form did not render after opening');
    return form;
  }

  /** The typed name, readable while the row is closed. */
  async getName(): Promise<string> {
    return (await (await this.host()).getAttribute('data-tier-name')) ?? '';
  }

  async setName(value: string): Promise<void> {
    await (await this.form()).setName(value);
  }

  /** Header name: the typed name, or "untitled tier". */
  async getTitle(): Promise<string> {
    return (await (await this.titleText()).text()).trim();
  }

  /** Header second line: subtext preview, "no subtext", or the row's problem. */
  async getSummary(): Promise<string> {
    return (await (await this.rowSummary()).text()).trim();
  }

  /**
   * The phone layout's price and sales lines under the name, as one string
   * ("$25.00 sales stopped, 12 sold"). From sm up the same facts sit at the
   * right (see {@link getRowPrice} and {@link getRowSoldText}).
   */
  async getCompactMeta(): Promise<string> {
    return (await (await this.rowCompact()).text()).trim().replace(/\s+/g, ' ');
  }

  /** Header price: "$25.00", "$60.00 or more", "free to $10.00", "no price yet", or "fix the price". */
  async getRowPrice(): Promise<string> {
    return (await (await this.rowPrice()).text()).trim();
  }

  /** Header sold line: "86 sold", "20 of 20 sold", "sales stopped, 12 sold". */
  async getRowSoldText(): Promise<string> {
    return (await (await this.rowSold()).text()).trim();
  }

  /**
   * Header visibility marker, read without opening the row: its visible text
   * ("vetted only", "vetted only, hidden (no effect now)"), its full text as
   * read aloud, and whether the setting is in effect on this event. Null for a
   * tier that follows the event.
   */
  async getVisibilityMarker(): Promise<{
    text: string;
    spoken: string;
    active: boolean;
  } | null> {
    const marker = await this.rowVisibility();
    if (!marker) return null;
    const spoken = (await marker.text()).trim().replace(/\s+/g, ' ');
    return {
      text: spoken.replace(/^visibility:\s*/, ''),
      spoken,
      active: (await marker.getAttribute('data-active')) === 'true',
    };
  }

  async getVisibility(): Promise<TicketTierVisibilityValue | null> {
    return (await this.form()).getVisibility();
  }

  async setVisibility(value: TicketTierVisibilityValue): Promise<void> {
    await (await this.form()).setVisibility(value);
  }

  /** Whether a closed row shows that the tier has a validation problem. */
  async hasErrorMarker(): Promise<boolean> {
    return (await this.rowError()) !== null;
  }

  async getPricingKind(): Promise<'fixed' | 'range' | null> {
    return (await this.form()).getPricingKind();
  }

  async setPricingKind(kind: 'fixed' | 'range'): Promise<void> {
    await (await this.form()).setPricingKind(kind);
  }

  async getPrice(): Promise<string> {
    return (await this.form()).getPrice();
  }

  async setPrice(value: string): Promise<void> {
    await (await this.form()).setPrice(value);
  }

  async getMinPrice(): Promise<string> {
    return (await this.form()).getMinPrice();
  }

  async setMinPrice(value: string): Promise<void> {
    await (await this.form()).setMinPrice(value);
  }

  async getMaxPrice(): Promise<string> {
    return (await this.form()).getMaxPrice();
  }

  async setMaxPrice(value: string): Promise<void> {
    await (await this.form()).setMaxPrice(value);
  }

  async getDefaultPrice(): Promise<string> {
    return (await this.form()).getDefaultPrice();
  }

  async setDefaultPrice(value: string): Promise<void> {
    await (await this.form()).setDefaultPrice(value);
  }

  async getLimit(): Promise<string> {
    return (await this.form()).getLimit();
  }

  async setLimit(value: string): Promise<void> {
    await (await this.form()).setLimit(value);
  }

  async getBuyersPayText(): Promise<string> {
    return (await this.form()).getBuyersPayText();
  }

  async isBuyersPayError(): Promise<boolean> {
    return (await this.form()).isBuyersPayError();
  }

  async isSalesStopped(): Promise<boolean> {
    return (await this.form()).isSalesStopped();
  }

  async setSalesStopped(stopped: boolean): Promise<void> {
    await (await this.form()).setSalesStopped(stopped);
  }

  async getSoldText(): Promise<string> {
    return (await this.form()).getSoldText();
  }

  async isSubtextEnabled(): Promise<boolean> {
    return (await this.form()).isSubtextEnabled();
  }

  async setSubtextEnabled(enabled: boolean): Promise<void> {
    await (await this.form()).setSubtextEnabled(enabled);
  }

  /** Subtext, or null while the subtext switch is off. */
  async getDescription(): Promise<string | null> {
    return (await this.form()).getDescription();
  }

  async setDescription(value: string): Promise<void> {
    await (await this.form()).setDescription(value);
  }

  async getDetails(): Promise<string> {
    return (await this.form()).getDetails();
  }

  async setDetails(value: string): Promise<void> {
    await (await this.form()).setDetails(value);
  }

  async getNameSuggestions(): Promise<string[]> {
    return (await this.form()).getNameSuggestions();
  }

  async moveUp(): Promise<void> {
    await (await this.moveUpButton()).click();
  }

  async moveDown(): Promise<void> {
    await (await this.moveDownButton()).click();
  }

  async isMoveUpDisabled(): Promise<boolean> {
    return isButtonDisabled(await this.moveUpButton());
  }

  async isMoveDownDisabled(): Promise<boolean> {
    return isButtonDisabled(await this.moveDownButton());
  }

  /** Which reorder arrow has focus, if either. */
  async getFocusedMoveButton(): Promise<'up' | 'down' | null> {
    if (await (await this.moveUpButton()).isFocused()) return 'up';
    if (await (await this.moveDownButton()).isFocused()) return 'down';
    return null;
  }

  async getMoveUpLabel(): Promise<string | null> {
    return (await this.moveUpButton()).getAttribute('aria-label');
  }

  async getMoveDownLabel(): Promise<string | null> {
    return (await this.moveDownButton()).getAttribute('aria-label');
  }

  /** Whether the open row offers "delete tier". */
  async isDeleteOffered(): Promise<boolean> {
    return (await this.form()).isDeleteOffered();
  }

  /** True when the tier cannot be deleted (no delete control is offered). */
  async isRemoveDisabled(): Promise<boolean> {
    return !(await this.isDeleteOffered());
  }

  /** Why the open row offers no "delete tier", or null. */
  async getDeleteBlockedReason(): Promise<string | null> {
    return (await this.form()).getDeleteBlockedReason();
  }

  /** Clicks "delete tier"; throws when the tier offers none. */
  async remove(): Promise<void> {
    await (await this.form()).remove();
  }

  /** Clicks "[ done ]" in the open row. */
  async done(): Promise<void> {
    await (await this.form()).done();
  }

  /**
   * This tier's validation message: the field message while open, the header
   * marker while closed, or null when the tier is valid.
   */
  async getErrorText(): Promise<string | null> {
    const form = (await this.isOpen()) ? await this.openForm() : null;
    if (form) return form.getErrorText();
    const marker = await this.rowError();
    return marker
      ? (await marker.text()).trim().replace(/^problem:\s*/, '')
      : null;
  }
}

/** One preset in the list revealed by "[ create from preset ]". */
export class EventTicketTierPresetHarness extends ComponentHarness {
  static hostSelector = '[data-testid="ticket-tier-preset"]';

  private readonly nameText = this.locatorFor(
    '[data-testid="ticket-tier-preset-name"]',
  );
  private readonly applyButton = this.locatorFor(
    '[data-testid="ticket-tier-preset-apply"]',
  );

  async getName(): Promise<string> {
    return (await (await this.nameText()).text()).trim();
  }

  async getId(): Promise<string | null> {
    return (await this.host()).getAttribute('data-preset-id');
  }

  async apply(): Promise<void> {
    await (await this.applyButton()).click();
  }
}

export class EventTicketTiersEditorHarness extends ComponentHarness {
  static hostSelector = 'app-event-ticket-tiers-editor';

  private readonly addButton = this.locatorFor(
    '[data-testid="ticket-tier-add"]',
  );
  private readonly presetsToggle = this.locatorForOptional(
    '[data-testid="ticket-tier-presets-toggle"]',
  );
  private readonly listErrorText = this.locatorForOptional(
    '[data-testid="ticket-tiers-error"]',
  );
  private readonly capacityWarning = this.locatorForOptional(
    '[data-testid="ticket-tiers-capacity-warning"]',
  );
  private readonly undoText = this.locatorForOptional(
    '[data-testid="ticket-tier-undo-text"]',
  );
  private readonly undoButton = this.locatorForOptional(
    '[data-testid="ticket-tier-undo-button"]',
  );

  getTiers(): Promise<EventTicketTierRowHarness[]> {
    return this.locatorForAll(EventTicketTierRowHarness)();
  }

  async getTier(index: number): Promise<EventTicketTierRowHarness> {
    const tiers = await this.getTiers();
    const tier = tiers.at(index);
    if (!tier) {
      throw new Error(
        `No ticket tier at index ${index} (found ${tiers.length})`,
      );
    }
    return tier;
  }

  async getTierCount(): Promise<number> {
    return (await this.getTiers()).length;
  }

  async getTierNames(): Promise<string[]> {
    const tiers = await this.getTiers();
    return Promise.all(tiers.map((tier) => tier.getName()));
  }

  /** Index of the open row, or null when every row is closed. */
  async getOpenTierIndex(): Promise<number | null> {
    const tiers = await this.getTiers();
    const open = await Promise.all(tiers.map((tier) => tier.isOpen()));
    const index = open.indexOf(true);
    return index < 0 ? null : index;
  }

  async addTier(): Promise<void> {
    await (await this.addButton()).click();
  }

  async isAddTierDisabled(): Promise<boolean> {
    return isButtonDisabled(await this.addButton());
  }

  /** Whether "[ create from preset ]" is offered at all. */
  async hasPresets(): Promise<boolean> {
    return (await this.presetsToggle()) !== null;
  }

  async isPresetsToggleFocused(): Promise<boolean> {
    const toggle = await this.presetsToggle();
    return toggle ? toggle.isFocused() : false;
  }

  async isPresetListOpen(): Promise<boolean> {
    const toggle = await this.presetsToggle();
    return (await toggle?.getAttribute('aria-expanded')) === 'true';
  }

  /** Reveals the preset list under "[ create from preset ]". */
  async openPresets(): Promise<void> {
    const toggle = await this.presetsToggle();
    if (!toggle) throw new Error('No ticket tier presets are offered');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
      await toggle.click();
      await this.forceStabilize();
    }
    // Zoneless Playwright does not wait for the list to render.
    await waitForHarnessCondition(
      async () =>
        (await this.locatorForAll(EventTicketTierPresetHarness)()).length > 0,
      {description: 'ticket tier presets to render'},
    );
  }

  /** Opens the preset list, then returns its entries. */
  async getPresets(): Promise<EventTicketTierPresetHarness[]> {
    await this.openPresets();
    return this.locatorForAll(EventTicketTierPresetHarness)();
  }

  async getPresetNames(): Promise<string[]> {
    const presets = await this.getPresets();
    return Promise.all(presets.map((preset) => preset.getName()));
  }

  /** Note under the open preset list about tiers a preset keeps, or null. */
  async getPresetNote(): Promise<string | null> {
    await this.openPresets();
    const note = await this.locatorForOptional(
      '[data-testid="ticket-tier-presets-note"]',
    )();
    return note ? (await note.text()).trim() : null;
  }

  async applyPreset(name: string): Promise<void> {
    for (const preset of await this.getPresets()) {
      if ((await preset.getName()) === name) {
        await preset.apply();
        return;
      }
    }
    throw new Error(`No ticket tier preset named "${name}"`);
  }

  /** "Regular deleted." after a delete, or null when there is nothing to undo. */
  async getUndoText(): Promise<string | null> {
    const text = await this.undoText();
    return text ? (await text.text()).trim() : null;
  }

  /** Clicks "[ undo ]" after a delete. */
  async undoRemove(): Promise<void> {
    const button = await this.undoButton();
    if (!button) throw new Error('No tier deletion to undo');
    await button.click();
  }

  /** Note that tier limits leave tickets unsellable, or null. */
  async getCapacityWarning(): Promise<string | null> {
    const el = await this.capacityWarning();
    return el ? (await el.text()).trim() : null;
  }

  /** Tier visibility warnings under the list, as `{id, text}`. */
  async getVisibilityWarnings(): Promise<{id: string | null; text: string}[]> {
    return (
      await this.locatorFor(TicketTierVisibilityWarningsHarness)()
    ).getWarnings();
  }

  /** The warnings under the list, for their "go to who can buy" button. */
  getVisibilityWarningsHarness(): Promise<TicketTierVisibilityWarningsHarness> {
    return this.locatorFor(TicketTierVisibilityWarningsHarness)();
  }

  /** List-level validation message (for example, too many tiers). */
  async getListErrorText(): Promise<string | null> {
    const el = await this.listErrorText();
    return el ? (await el.text()).trim() : null;
  }
}
