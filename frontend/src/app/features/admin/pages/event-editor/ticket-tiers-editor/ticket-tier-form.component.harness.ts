import {
  ComponentHarness,
  HarnessPredicate,
  type TestElement,
} from '@angular/cdk/testing';
import {waitForHarnessCondition} from '@/testing/harness-wait';
import {BraSegmentedControlHarness} from '@ui/components/primitives/segmented-control/segmented-control.component.harness';
import {ZardSwitchHarness} from '@ui/components/primitives/switch/switch.harness';
import {ZardProgressBarComponentHarness} from '@ui/components/primitives/progress-bar/progress-bar.component.harness';

export async function replaceText(
  input: TestElement,
  value: string,
): Promise<void> {
  await input.clear();
  if (value !== '') {
    await input.sendKeys(value);
  }
  await input.blur();
}

async function textOf(element: TestElement | null): Promise<string | null> {
  return element ? (await element.text()).trim() : null;
}

/** Inputs of the tier form that can carry an error. */
export type TicketTierFormHarnessField =
  | 'name'
  | 'price'
  | 'min'
  | 'default'
  | 'max'
  | 'limit'
  | 'description'
  | 'details';

const FIELD_TEST_IDS: Record<TicketTierFormHarnessField, string> = {
  name: 'ticket-tier-name',
  price: 'ticket-tier-price',
  min: 'ticket-tier-min-price',
  default: 'ticket-tier-default-price',
  max: 'ticket-tier-max-price',
  limit: 'ticket-tier-limit',
  description: 'ticket-tier-description',
  details: 'ticket-tier-details',
};

/** A tier visibility value, as the radio carries it. */
export type TicketTierVisibilityValue =
  'public' | 'public_viewable' | 'private';

/** One visibility choice as the organizer reads it. */
export interface TicketTierVisibilityChoiceText {
  value: TicketTierVisibilityValue;
  label: string;
  description: string;
  /** "view: anyone buy: signed-in vetted users", lowercased, as read aloud. */
  audience: string;
  /** Marked "(no effect now)": the event already does what this choice would. */
  moot: boolean;
  checked: boolean;
}

function isVisibilityValue(
  value: string | null,
): value is TicketTierVisibilityValue {
  return (
    value === 'public' || value === 'public_viewable' || value === 'private'
  );
}

/** One radio card in the tier visibility group. */
class TicketTierVisibilityChoiceHarness extends ComponentHarness {
  static hostSelector = '[data-testid="ticket-tier-visibility-choice"]';

  readonly radio = this.locatorFor(
    '[data-testid="ticket-tier-visibility-option"]',
  );
  private readonly label = this.locatorFor(
    '[data-testid="ticket-tier-visibility-label"]',
  );
  private readonly description = this.locatorFor(
    '[data-testid="ticket-tier-visibility-description"]',
  );
  private readonly audience = this.locatorFor(
    '[data-testid="ticket-tier-visibility-audience"]',
  );
  private readonly mootTag = this.locatorForOptional(
    '[data-testid="ticket-tier-visibility-moot"]',
  );

  async read(): Promise<TicketTierVisibilityChoiceText> {
    const value = await (await this.host()).getAttribute('data-value');
    if (!isVisibilityValue(value)) {
      throw new Error(`Unknown tier visibility "${value}"`);
    }
    return {
      value,
      label: (await textOf(await this.label())) ?? '',
      description: (await textOf(await this.description())) ?? '',
      // Screen readers get a comma between view and buy; the "/" is visual.
      audience: ((await textOf(await this.audience())) ?? '')
        .replace(/\s*,\s*\/\s*/, ' ')
        .replace(/\s+/g, ' ')
        .toLowerCase(),
      moot: (await textOf(await this.mootTag())) === '(no effect now)',
      checked: await (await this.radio()).getProperty<boolean>('checked'),
    };
  }
}

/** The form inside an open tier row. */
export class EventTicketTierFormHarness extends ComponentHarness {
  static hostSelector = 'app-event-ticket-tier-form';

  private readonly nameInput = this.locatorFor(
    '[data-testid="ticket-tier-name"]',
  );
  private readonly nameSuggestionButtons = this.locatorForAll(
    '[data-testid="ticket-tier-name-suggestion"]',
  );
  private readonly pricingControl = this.locatorFor(BraSegmentedControlHarness);
  private readonly priceInput = this.locatorFor(
    '[data-testid="ticket-tier-price"]',
  );
  private readonly minPriceInput = this.locatorFor(
    '[data-testid="ticket-tier-min-price"]',
  );
  private readonly maxPriceInput = this.locatorFor(
    '[data-testid="ticket-tier-max-price"]',
  );
  private readonly defaultPriceInput = this.locatorFor(
    '[data-testid="ticket-tier-default-price"]',
  );
  private readonly limitInput = this.locatorFor(
    '[data-testid="ticket-tier-limit"]',
  );
  private readonly buyersPay = this.locatorFor(
    '[data-testid="ticket-tier-buyers-pay"]',
  );
  private readonly salesToggle = this.locatorFor(
    new HarnessPredicate(ZardSwitchHarness, {
      selector: '[data-testid="ticket-tier-sales-toggle"]',
    }),
  );
  private readonly salesLabel = this.locatorFor(
    '[data-testid="ticket-tier-sales-label"]',
  );
  private readonly descriptionLabel = this.locatorFor(
    '[data-testid="ticket-tier-description-label"]',
  );
  private readonly soldText = this.locatorFor(
    '[data-testid="ticket-tier-sold"]',
  );
  private readonly soldBar = this.locatorForOptional(
    ZardProgressBarComponentHarness,
  );
  private readonly salesHelp = this.locatorForOptional(
    '[data-testid="ticket-tier-sales-help"]',
  );
  private readonly descriptionToggle = this.locatorFor(
    new HarnessPredicate(ZardSwitchHarness, {
      selector: '[data-testid="ticket-tier-description-toggle"]',
    }),
  );
  private readonly descriptionInput = this.locatorForOptional(
    '[data-testid="ticket-tier-description"]',
  );
  private readonly descriptionCount = this.locatorForOptional(
    '[data-testid="ticket-tier-description-count"]',
  );
  private readonly detailsInput = this.locatorForOptional(
    '[data-testid="ticket-tier-details"]',
  );
  private readonly detailsReveal = this.locatorForOptional(
    '[data-testid="ticket-tier-details-reveal"]',
  );
  private readonly detailsCount = this.locatorForOptional(
    '[data-testid="ticket-tier-details-count"]',
  );
  private readonly removeButton = this.locatorForOptional(
    '[data-testid="ticket-tier-remove"]',
  );
  private readonly deleteBlocked = this.locatorForOptional(
    '[data-testid="ticket-tier-delete-blocked"]',
  );
  private readonly limitWarnings = this.locatorForAll(
    '[data-testid="ticket-tier-limit-warning"]',
  );
  private readonly doneButton = this.locatorFor(
    '[data-testid="ticket-tier-done"]',
  );
  private readonly errorText = this.locatorForOptional(
    '[data-testid="ticket-tier-error"]',
  );

  async getName(): Promise<string> {
    return (await this.nameInput()).getProperty<string>('value');
  }

  /** The visibility choices in order, with their copy for this event. */
  async getVisibilityChoices(): Promise<TicketTierVisibilityChoiceText[]> {
    const choices = await this.locatorForAll(
      TicketTierVisibilityChoiceHarness,
    )();
    return Promise.all(choices.map((choice) => choice.read()));
  }

  /** The checked visibility. */
  async getVisibility(): Promise<TicketTierVisibilityValue | null> {
    const choices = await this.getVisibilityChoices();
    return choices.find((choice) => choice.checked)?.value ?? null;
  }

  /** Picks a visibility with its radio, as a click or arrow key would. */
  async setVisibility(value: TicketTierVisibilityValue): Promise<void> {
    for (const choice of await this.locatorForAll(
      TicketTierVisibilityChoiceHarness,
    )()) {
      if ((await (await choice.host()).getAttribute('data-value')) === value) {
        await (await choice.radio()).click();
        await waitForHarnessCondition(
          async () => (await this.getVisibility()) === value,
          {description: `tier visibility to become ${value}`},
        );
        return;
      }
    }
    throw new Error(`No tier visibility choice "${value}"`);
  }

  /** The line under the choices about what a setting does on this event. */
  async getVisibilityContext(): Promise<string> {
    return (
      (await textOf(
        await this.locatorFor(
          '[data-testid="ticket-tier-visibility-context"]',
        )(),
      )) ?? ''
    ).replace(/\s+/g, ' ');
  }

  /** The visibility group's accessible name and description. */
  async getVisibilityGroupA11y(): Promise<{
    name: string;
    description: string | null;
    radioNames: string[];
    radiosDescribed: boolean;
  }> {
    const group = await this.locatorFor(
      '[data-testid="ticket-tier-visibility"]',
    )();
    const legend = await this.locatorFor(
      '[data-testid="ticket-tier-visibility"] > legend',
    )();
    const describedBy = await group.getAttribute('aria-describedby');
    const description = describedBy
      ? await textOf(await this.locatorForOptional(`[id="${describedBy}"]`)())
      : null;
    const radios = await this.locatorForAll(
      '[data-testid="ticket-tier-visibility-option"]',
    )();
    const radioNames = await Promise.all(
      radios.map((radio) => radio.getAttribute('name')),
    );
    const described = await Promise.all(
      radios.map(async (radio) => {
        const id = await radio.getAttribute('aria-describedby');
        return (
          id !== null &&
          (await this.locatorForOptional(`[id="${id}"]`)()) !== null
        );
      }),
    );
    return {
      name: (await textOf(legend)) ?? '',
      description: description?.replace(/\s+/g, ' ') ?? null,
      radioNames: radioNames.filter((name) => name !== null),
      radiosDescribed: described.every(Boolean),
    };
  }

  async setName(value: string): Promise<void> {
    await replaceText(await this.nameInput(), value);
  }

  async isNameFocused(): Promise<boolean> {
    return (await this.nameInput()).isFocused();
  }

  /** Focuses and leaves an input without typing, as tabbing through does. */
  async touchField(field: TicketTierFormHarnessField): Promise<void> {
    const input = await this.fieldInput(field);
    await input.focus();
    await input.blur();
  }

  /** Whether `field` is marked invalid (aria-invalid and the error style). */
  async isFieldInvalid(field: TicketTierFormHarnessField): Promise<boolean> {
    const input = await this.fieldInput(field);
    return (await input.getAttribute('aria-invalid')) === 'true';
  }

  /** Text of the elements `field` points at with aria-describedby. */
  async getFieldDescription(
    field: TicketTierFormHarnessField,
  ): Promise<string | null> {
    const ids = await (
      await this.fieldInput(field)
    ).getAttribute('aria-describedby');
    if (!ids) return null;
    const texts = await Promise.all(
      ids
        .split(' ')
        .map(async (id) =>
          textOf(await this.locatorForOptional(`[id="${id}"]`)()),
        ),
    );
    return texts
      .filter((text) => text !== null)
      .join(' ')
      .replace(/\s+/g, ' ');
  }

  /** The amount and limit inputs in tab order, as field names. */
  async getAmountFieldOrder(): Promise<TicketTierFormHarnessField[]> {
    const fields: TicketTierFormHarnessField[] = [
      'price',
      'min',
      'default',
      'max',
      'limit',
    ];
    const byTestId = new Map(
      fields.map((field) => [FIELD_TEST_IDS[field], field]),
    );
    const inputs = await this.locatorForAll(
      fields
        .map((field) => `[data-testid="${FIELD_TEST_IDS[field]}"]`)
        .join(', '),
    )();
    const order = await Promise.all(
      inputs.map((input) => input.getAttribute('data-testid')),
    );
    return order.flatMap((testId) => {
      const field = testId ? byTestId.get(testId) : undefined;
      return field ? [field] : [];
    });
  }

  private async fieldInput(
    field: TicketTierFormHarnessField,
  ): Promise<TestElement> {
    const input = await this.locatorForOptional(
      `[data-testid="${FIELD_TEST_IDS[field]}"]`,
    )();
    if (!input) throw new Error(`Tier field "${field}" is not shown`);
    return input;
  }

  /** Quick-pick names shown while the name is blank. */
  async getNameSuggestions(): Promise<string[]> {
    const buttons = await this.nameSuggestionButtons();
    return Promise.all(buttons.map(async (b) => (await b.text()).trim()));
  }

  async pickNameSuggestion(name: string): Promise<void> {
    for (const button of await this.nameSuggestionButtons()) {
      if ((await button.text()).trim() === name) {
        await button.click();
        return;
      }
    }
    throw new Error(`No suggested tier name "${name}"`);
  }

  /** The checked pricing option, or null when neither is checked. */
  async getPricingKind(): Promise<'fixed' | 'range' | null> {
    const value = await (await this.pricingControl()).getSelectedValue();
    return value === 'fixed' || value === 'range' ? value : null;
  }

  async setPricingKind(kind: 'fixed' | 'range'): Promise<void> {
    await (
      await this.pricingControl()
    ).select(kind === 'fixed' ? 'one price' : 'buyer picks the amount');
  }

  async getPrice(): Promise<string> {
    return (await this.priceInput()).getProperty<string>('value');
  }

  async setPrice(value: string): Promise<void> {
    await replaceText(await this.priceInput(), value);
  }

  async getMinPrice(): Promise<string> {
    return (await this.minPriceInput()).getProperty<string>('value');
  }

  async setMinPrice(value: string): Promise<void> {
    await replaceText(await this.minPriceInput(), value);
  }

  async getMaxPrice(): Promise<string> {
    return (await this.maxPriceInput()).getProperty<string>('value');
  }

  async setMaxPrice(value: string): Promise<void> {
    await replaceText(await this.maxPriceInput(), value);
  }

  async getDefaultPrice(): Promise<string> {
    return (await this.defaultPriceInput()).getProperty<string>('value');
  }

  async setDefaultPrice(value: string): Promise<void> {
    await replaceText(await this.defaultPriceInput(), value);
  }

  async getLimit(): Promise<string> {
    return (await this.limitInput()).getProperty<string>('value');
  }

  async setLimit(value: string): Promise<void> {
    await replaceText(await this.limitInput(), value);
  }

  /** The "buyers pay" readout: "$25.00", "free", or the pricing problem. */
  async getBuyersPayText(): Promise<string> {
    const text = (await (await this.buyersPay()).text()).trim();
    return text.replace(/^buyers pay:\s*/, '');
  }

  /** Whether the readout shows a validation problem in the error colour. */
  async isBuyersPayError(): Promise<boolean> {
    return (await this.buyersPay()).hasClass('text-destructive-text');
  }

  async isSalesStopped(): Promise<boolean> {
    return !(await (await this.salesToggle()).isChecked());
  }

  async setSalesStopped(stopped: boolean): Promise<void> {
    if ((await this.isSalesStopped()) !== stopped) {
      await (await this.salesToggle()).toggle();
      await waitForHarnessCondition(
        async () => (await this.isSalesStopped()) === stopped,
        {description: 'tier sales switch to change'},
      );
    }
  }

  /** The switch's visible label, which stays "on sale" in both states. */
  async getSalesLabel(): Promise<string> {
    return (await (await this.salesLabel()).text()).trim();
  }

  /** The sales switch's accessible name: the `<label>` whose `for` names its button. */
  async getSalesSwitchName(): Promise<string> {
    return (await (await this.salesToggle()).getLabel()).trim();
  }

  /** "12 sold", or "12 of 50 sold" when the tier has a limit. */
  async getSoldText(): Promise<string> {
    return (await (await this.soldText()).text()).trim();
  }

  /** Sold share of the limit in percent, or null when the tier has no limit. */
  async getSoldProgress(): Promise<number | null> {
    const bar = await this.soldBar();
    return bar ? bar.getProgress() : null;
  }

  async getSalesHelpText(): Promise<string | null> {
    return textOf(await this.salesHelp());
  }

  async isSubtextEnabled(): Promise<boolean> {
    return (await this.descriptionToggle()).isChecked();
  }

  async setSubtextEnabled(enabled: boolean): Promise<void> {
    if ((await this.isSubtextEnabled()) !== enabled) {
      await (await this.descriptionToggle()).toggle();
      // Zoneless Playwright does not wait for the input to (dis)appear.
      await waitForHarnessCondition(
        async () => ((await this.descriptionInput()) !== null) === enabled,
        {description: 'tier subtext input to follow its switch'},
      );
    }
  }

  /** The subtext switch's visible label, the same in both states. */
  async getSubtextLabel(): Promise<string> {
    return (await (await this.descriptionLabel()).text()).trim();
  }

  /** The subtext switch's accessible name: the `<label>` whose `for` names its button. */
  async getSubtextSwitchName(): Promise<string> {
    return (await (await this.descriptionToggle()).getLabel()).trim();
  }

  /** Subtext, or null while the subtext switch is off. */
  async getDescription(): Promise<string | null> {
    const input = await this.descriptionInput();
    return input ? input.getProperty<string>('value') : null;
  }

  /** Turns the subtext on if needed, then types it. */
  async setDescription(value: string): Promise<void> {
    await this.setSubtextEnabled(true);
    const input = await this.descriptionInput();
    if (!input) {
      throw new Error('Subtext input did not appear after enabling it');
    }
    await replaceText(input, value);
  }

  /** "31 / 200", or null while the subtext switch is off. */
  async getSubtextCount(): Promise<string | null> {
    return textOf(await this.descriptionCount());
  }

  /** "120 / 500", or null while the details are hidden. */
  async getDetailsCount(): Promise<string | null> {
    return textOf(await this.detailsCount());
  }

  /** Non-blocking notes about the tier limit (above capacity, below sold). */
  async getLimitWarnings(): Promise<string[]> {
    const warnings = await this.limitWarnings();
    return Promise.all(warnings.map(async (w) => (await w.text()).trim()));
  }

  /** Whether the details textarea is shown (rather than "+ add details"). */
  async isDetailsShown(): Promise<boolean> {
    return (await this.detailsInput()) !== null;
  }

  async revealDetails(): Promise<void> {
    const reveal = await this.detailsReveal();
    if (!reveal) return;
    await reveal.click();
    await waitForHarnessCondition(
      async () => (await this.detailsInput()) !== null,
      {description: 'tier details to appear'},
    );
  }

  /** Details; empty while hidden behind "+ add details". */
  async getDetails(): Promise<string> {
    const input = await this.detailsInput();
    return input ? input.getProperty<string>('value') : '';
  }

  /** Reveals the details if needed, then types them. */
  async setDetails(value: string): Promise<void> {
    await this.revealDetails();
    const input = await this.detailsInput();
    if (!input) {
      throw new Error('Details did not appear after revealing them');
    }
    await replaceText(input, value);
  }

  async isDeleteOffered(): Promise<boolean> {
    return (await this.removeButton()) !== null;
  }

  /** Accessible name of "delete tier", or null when it is not offered. */
  async getDeleteLabel(): Promise<string | null> {
    const button = await this.removeButton();
    return button ? button.getAttribute('aria-label') : null;
  }

  /** Why "delete tier" is not offered, shown in its place, or null. */
  async getDeleteBlockedReason(): Promise<string | null> {
    return textOf(await this.deleteBlocked());
  }

  async remove(): Promise<void> {
    const button = await this.removeButton();
    if (!button) {
      throw new Error('This tier offers no delete control');
    }
    await button.click();
  }

  async done(): Promise<void> {
    await (await this.doneButton()).click();
  }

  /** Validation message for this tier, or null when it is valid. */
  async getErrorText(): Promise<string | null> {
    return textOf(await this.errorText());
  }
}
