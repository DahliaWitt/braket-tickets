import {
  ComponentHarness,
  HarnessPredicate,
  type TestElement,
} from '@angular/cdk/testing';
import {waitForHarnessCondition} from '@/testing/harness-wait';
import type {EventVisibility} from '@shared/domain/event-visibility';
import {BraDatePickerComponentHarness} from '@/ui/components/composites/date-picker/date-picker.component.harness';
import {ZardAccordionItemHarness} from '@ui/components/composites/accordion/accordion.component.harness';
import {EventTicketTiersEditorHarness} from './ticket-tiers-editor/ticket-tiers-editor.component.harness';
import {EventBuyerPreviewHarness} from './buyer-preview/event-buyer-preview.component.harness';
import {TicketTierVisibilityWarningsHarness} from './ticket-tiers-editor/ticket-tier-visibility-warnings.component.harness';
import {EventPosterUploaderHarness} from '../../components/event-poster-uploader/event-poster-uploader.component.harness';

/** Replaces an input's text; an empty value just clears it. */
async function replaceText(input: TestElement, value: string): Promise<void> {
  await input.clear();
  if (value !== '') await input.sendKeys(value);
  await input.blur();
}

/** The editor's sections, in page order. */
export type EventEditorSection =
  'details' | 'tickets' | 'access' | 'description';

const SECTIONS: readonly EventEditorSection[] = [
  'details',
  'tickets',
  'access',
  'description',
];

/**
 * Page harness. Fields live in collapsible sections whose bodies leave the DOM
 * while closed, so every field method opens the field's section first.
 */
export class EventEditorHarness extends ComponentHarness {
  static hostSelector = 'app-event-editor';

  // ── Sections ──────────────────────────────────────────────────────

  getSection(section: EventEditorSection): Promise<ZardAccordionItemHarness> {
    return this.locatorFor(
      ZardAccordionItemHarness.with({
        selector: `[data-testid="editor-section-${section}"]`,
      }),
    )();
  }

  async openSection(section: EventEditorSection): Promise<void> {
    await (await this.getSection(section)).expand();
    await this.forceStabilize();
  }

  async closeSection(section: EventEditorSection): Promise<void> {
    await (await this.getSection(section)).collapse();
    await this.forceStabilize();
  }

  /** The open section, or null when all are closed. */
  async getOpenSection(): Promise<EventEditorSection | null> {
    for (const section of SECTIONS) {
      if (await (await this.getSection(section)).isExpanded()) return section;
    }
    return null;
  }

  /** One-line summary in the section header. */
  async getSectionSummary(section: EventEditorSection): Promise<string> {
    const summary = await (await this.getSection(section)).getSummary();
    return summary.replace(/\s+/g, ' ');
  }

  /** Whether the section header says a field inside needs attention. */
  async sectionHasProblem(section: EventEditorSection): Promise<boolean> {
    const marker = await this.locatorForOptional(
      `[data-testid="editor-section-${section}"] [data-testid="editor-section-problem"]`,
    )();
    return marker !== null;
  }

  async isSectionTriggerFocused(section: EventEditorSection): Promise<boolean> {
    return (await this.getSection(section)).isTriggerFocused();
  }

  /** Community name shown in the "who can buy" header, or null. */
  async getHeaderCommunityName(): Promise<string | null> {
    const el = await this.locatorForOptional(
      '[data-testid="editor-section-community"]',
    )();
    return el ? (await el.text()).trim() : null;
  }

  // ── Buyer view ────────────────────────────────────────────────────

  private getBuyerViewAside = this.locatorFor('[data-testid="buyer-view"]');

  /** Whether the side buyer view is shown (tickets open; wide screens only via CSS). */
  async isBuyerViewShown(): Promise<boolean> {
    const aside = await this.getBuyerViewAside();
    return (await aside.getAttribute('data-state')) === 'open';
  }

  /** Hidden from assistive tech and out of the tab order. */
  async isBuyerViewInert(): Promise<boolean> {
    const aside = await this.getBuyerViewAside();
    return (
      (await aside.getAttribute('aria-hidden')) === 'true' &&
      (await aside.getAttribute('inert')) !== null
    );
  }

  /** The side buyer view (present in the DOM even while hidden). */
  getBuyerView(): Promise<EventBuyerPreviewHarness> {
    return this.locatorFor(
      new HarnessPredicate(EventBuyerPreviewHarness, {
        ancestor: '[data-testid="buyer-view"]',
      }),
    )();
  }

  /** Opens the narrow-screen sheet from the tickets section. */
  async openBuyerViewSheet(): Promise<EventBuyerPreviewHarness> {
    await this.openSection('tickets');
    const button = await this.locatorFor(
      '[data-testid="see-buyer-view-btn"]',
    )();
    await button.click();
    await this.forceStabilize();
    await waitForHarnessCondition(
      async () => (await this.getBuyerViewSheet()) !== null,
      {description: 'buyer view sheet to open'},
    );
    const sheet = await this.getBuyerViewSheet();
    if (!sheet) throw new Error('Buyer view sheet did not open');
    return sheet;
  }

  /**
   * The buyer view inside the open sheet, or null when the sheet is closed or
   * playing its close transition.
   */
  getBuyerViewSheet(): Promise<EventBuyerPreviewHarness | null> {
    return this.documentRootLocatorFactory().locatorForOptional(
      new HarnessPredicate(EventBuyerPreviewHarness, {
        ancestor:
          'bra-dialog:not(.dialog-leave) [data-testid="buyer-view-sheet"]',
      }),
    )();
  }

  /**
   * Waits until the buyer sheet has left the DOM. A sheet playing its close
   * transition still counts as present, unlike {@link getBuyerViewSheet}.
   */
  async waitForBuyerViewSheetGone(): Promise<void> {
    const findSheet = this.documentRootLocatorFactory().locatorForOptional(
      '[data-testid="buyer-view-sheet"]',
    );
    await waitForHarnessCondition(async () => (await findSheet()) === null, {
      description: 'buyer view sheet to leave the DOM',
    });
  }

  /** Whether the side panel is capped to the viewport and scrolls inside. */
  async isBuyerViewPanelScrollable(): Promise<boolean> {
    const panel = await this.locatorFor('[data-testid="buyer-view-panel"]')();
    return (
      (await panel.hasClass('overflow-y-auto')) &&
      (await panel.hasClass('max-h-[calc(100dvh-3rem)]'))
    );
  }

  /** Whether "[ see buyer view ]" holds focus. */
  async isSeeBuyerViewFocused(): Promise<boolean> {
    const button = await this.locatorForOptional(
      '[data-testid="see-buyer-view-btn"]',
    )();
    return (await button?.isFocused()) ?? false;
  }

  async closeBuyerViewSheet(): Promise<void> {
    const button = await this.documentRootLocatorFactory().locatorFor(
      '[data-testid="buyer-view-sheet-close"]',
    )();
    await button.click();
    await this.forceStabilize();
  }

  // ── Publish dialog ────────────────────────────────────────────────

  private getPublishSaveBtn = this.locatorFor(
    '[data-testid="publish-save-btn"]',
  );
  private getPublishDialogEl = this.locatorForOptional(
    '[data-testid="publish-dialog"]',
  );
  private getPublishDialogConfirmBtn = this.locatorFor(
    '[data-testid="publish-dialog-confirm"]',
  );
  private getPublishDialogCancelBtn = this.locatorFor(
    '[data-testid="publish-dialog-cancel"]',
  );
  private getRecipientCountEl = this.locatorForOptional(
    '[data-testid="recipient-count"]',
  );

  async openPublishDialog(): Promise<void> {
    const btn = await this.getPublishSaveBtn();
    await btn.click();
  }

  async isPublishDialogVisible(): Promise<boolean> {
    const el = await this.getPublishDialogEl();
    return el !== null;
  }

  async getAnnouncementChoice(): Promise<'skip' | 'now' | 'scheduled' | null> {
    for (const choice of ['skip', 'now', 'scheduled'] as const) {
      const radio = await this.locatorForOptional(
        `input[name="announcement"][value="${choice}"]`,
      )();
      // The template uses [checked] binding not value attr — check via property
      if (radio) {
        const checked = await radio.getProperty<boolean>('checked');
        if (checked) return choice;
      }
    }
    return null;
  }

  async setAnnouncementChoice(
    choice: 'skip' | 'now' | 'scheduled',
  ): Promise<void> {
    const radio = await this.locatorFor(
      `input[type="radio"][value="${choice}"]`,
    )();
    await radio.click();
  }

  async getRecipientCountText(): Promise<string | null> {
    const el = await this.getRecipientCountEl();
    return el ? (await el.text()).trim() : null;
  }

  async confirmPublish(): Promise<void> {
    const btn = await this.getPublishDialogConfirmBtn();
    await btn.click();
  }

  async cancelPublishDialog(): Promise<void> {
    const btn = await this.getPublishDialogCancelBtn();
    await btn.click();
  }

  private getTitleInput = this.locatorFor('input#title');
  private getLocationInput = this.locatorFor('input#location');
  private getDescriptionTextArea = this.locatorFor('textarea#description');
  private getSaveButton = this.locatorFor('[data-testid="publish-save-btn"]');
  private getCancelButton = this.locatorFor('button[z-button][zType="ghost"]');
  private getPosterUploaderEl = this.locatorFor(EventPosterUploaderHarness);
  private getClearFileButton = this.locatorFor(
    '[data-testid="poster-clear-btn"]',
  );
  private getTotalTicketsInput = this.locatorFor('input#totalTickets');
  private getMaxTicketsPerUserInput = this.locatorFor(
    'input#maxTicketsPerUser',
  );
  private getTitleTooLongError = this.locatorForOptional(
    '[data-testid="title-too-long-error"]',
  );
  private getTitleBlankError = this.locatorForOptional(
    '[data-testid="title-blank-error"]',
  );
  private getDateError = this.locatorForOptional('[data-testid="date-error"]');
  private getTimeError = this.locatorForOptional('[data-testid="time-error"]');
  private getEndTimeInput = this.locatorFor('input#endTime');
  private getEndWindowError = this.locatorForOptional(
    '[data-testid="end-window-error"]',
  );
  private getTotalTicketsError = this.locatorForOptional(
    '[data-testid="totalTickets-error"]',
  );
  private getMaxTicketsPerUserError = this.locatorForOptional(
    '[data-testid="maxTicketsPerUser-error"]',
  );
  private getSubmitError = this.locatorForOptional(
    '[data-testid="event-save-error"]',
  );

  async setTitle(value: string) {
    await this.openSection('details');
    const input = await this.getTitleInput();
    await replaceText(input, value);
  }

  async getTitle(): Promise<string> {
    await this.openSection('details');
    const input = await this.getTitleInput();
    return input.getProperty('value');
  }

  async setLocation(value: string) {
    await this.openSection('details');
    const input = await this.getLocationInput();
    await replaceText(input, value);
  }

  async getLocation(): Promise<string> {
    await this.openSection('details');
    const input = await this.getLocationInput();
    return input.getProperty('value');
  }

  async setDescription(value: string) {
    await this.openSection('description');
    const input = await this.getDescriptionTextArea();
    await replaceText(input, value);
  }

  async isSaveButtonDisabled() {
    const button = await this.getSaveButton();
    // For native button elements with [zDisabled], the disabled property is set
    const disabled = (await button.getProperty('disabled')) as unknown;
    if (typeof disabled === 'boolean') {
      return disabled;
    }
    // Fallback to checking the attribute
    const attr = await button.getAttribute('disabled');
    return attr !== null;
  }

  async clickSave() {
    const button = await this.getSaveButton();
    await button.click();
    await this.forceStabilize();
  }

  /** Clicks "[ save draft ]" (or "[ unpublish ]" on a published event). */
  async clickSaveDraft(): Promise<void> {
    const button = await this.locatorFor('[data-testid="save-draft-btn"]')();
    await button.click();
    await this.forceStabilize();
  }

  /** The page-level community scope alert, or null when there is none. */
  async getCommunityScopeMessage(): Promise<string | null> {
    const el = await this.locatorForOptional(
      '[data-testid="create-community-scope-message"]',
    )();
    return el ? (await el.text()).trim() : null;
  }

  async clickCancel() {
    const button = await this.getCancelButton();
    await button.click();
  }

  /** Picked poster file name, or '' when none is picked. */
  async getFileName(): Promise<string> {
    return (await (await this.getPosterUploader()).getFileName()) ?? '';
  }

  /** The poster uploader in the details section (opens the section). */
  async getPosterUploader(): Promise<EventPosterUploaderHarness> {
    await this.openSection('details');
    return this.getPosterUploaderEl();
  }

  /** Whether the details fields refuse input, as they do while a save runs. */
  async areDetailsLocked(): Promise<boolean> {
    await this.openSection('details');
    return (await this.getTitleInput()).matchesSelector(':disabled');
  }

  /** Whether the tickets fields and tier list refuse input during a save. */
  async areTicketsLocked(): Promise<boolean> {
    await this.openSection('tickets');
    const [totalTickets, addTier] = await Promise.all([
      this.getTotalTicketsInput(),
      this.locatorFor('[data-testid="ticket-tier-add"]')(),
    ]);
    const locked = await Promise.all([
      totalTickets.matchesSelector(':disabled'),
      addTier.matchesSelector(':disabled'),
    ]);
    return locked.every(Boolean);
  }

  /** Whether the picked poster's "[ cancel ]" can be pressed. */
  async isPosterCancelEnabled(): Promise<boolean> {
    await this.openSection('details');
    const btn = await this.getClearFileButton();
    return !(await btn.matchesSelector(':disabled'));
  }

  async hasClearFileButton() {
    await this.openSection('details');
    const btn = await this.locatorForOptional(
      '[data-testid="poster-clear-btn"]',
    )();
    return !!btn;
  }

  async clickClearFile() {
    await this.openSection('details');
    const btn = await this.getClearFileButton();
    await btn.click();
  }

  async getVisibilitySelector(): Promise<TestElement> {
    await this.openSection('access');
    return this.locatorFor('[data-testid="visibility-selector"]')();
  }

  async getSelectedVisibility(): Promise<string> {
    await this.openSection('access');
    for (const value of ['private', 'public_viewable', 'public'] as const) {
      const radio = await this.locatorFor(
        `input[name="visibility"][value="${value}"]`,
      )();
      if (await radio.getProperty<boolean>('checked')) {
        return value;
      }
    }
    return 'private';
  }

  async selectVisibility(value: EventVisibility): Promise<void> {
    await this.openSection('access');
    const radio = await this.locatorFor(
      `input[name="visibility"][value="${value}"]`,
    )();
    await radio.click();
  }

  async getVisibilityHelperText(value: EventVisibility): Promise<string> {
    await this.openSection('access');
    const testId =
      value === 'public_viewable'
        ? 'visibility-public-viewable-helper'
        : `visibility-${value}-helper`;
    const helper = await this.locatorFor(`[data-testid="${testId}"]`)();
    return (
      (await helper.text())
        .replace(/\s+/g, ' ')
        // Screen readers get ", " between view and buy; the "/" is visual.
        .replace(/\s*,\s*\/\s*/g, ' / ')
        .trim()
    );
  }

  /** The who-can-buy banner under the event's visibility options, or null. */
  async getVisibilityInfoBannerText(): Promise<string | null> {
    await this.openSection('access');
    const banner = await this.locatorForOptional(
      '[data-testid="visibility-info-banner"]',
    )();
    return banner ? (await banner.text()).replace(/\s+/g, ' ').trim() : null;
  }

  /** Tier visibility warnings under the event's visibility options, as `{id, text}`. */
  async getAccessTierWarnings(): Promise<{id: string | null; text: string}[]> {
    return (await this.getAccessTierWarningsHarness()).getWarnings();
  }

  /** The warnings under the event's visibility options, opening that section. */
  async getAccessTierWarningsHarness(): Promise<TicketTierVisibilityWarningsHarness> {
    await this.openSection('access');
    return this.locatorFor(
      new HarnessPredicate(TicketTierVisibilityWarningsHarness, {
        ancestor: '[data-testid="editor-section-access"]',
      }),
    )();
  }

  /** Value of the event visibility radio that has focus, or null. */
  async getFocusedVisibility(): Promise<EventVisibility | null> {
    for (const value of ['private', 'public_viewable', 'public'] as const) {
      const radio = await this.locatorForOptional(
        `input[name="visibility"][value="${value}"]`,
      )();
      if (radio && (await radio.isFocused())) return value;
    }
    return null;
  }

  private getCommunitySelect = this.locatorFor(
    '[data-testid="editor-community-name"]',
  );

  async getCommunitySelectText(): Promise<string> {
    await this.openSection('access');
    const select = await this.getCommunitySelect();
    return (await select.text()).trim();
  }

  async isLoading() {
    const loader = await this.locatorForOptional('.animate-spin')();
    return !!loader;
  }

  async getErrorText() {
    const error = await this.locatorForOptional(
      '[data-testid="event-editor-error"]',
    )();
    return error ? error.text() : null;
  }

  /** The ticket tier list (add, remove, reorder, presets, per-tier fields). */
  async getTicketTiersEditor(): Promise<EventTicketTiersEditorHarness> {
    await this.openSection('tickets');
    return this.locatorFor(EventTicketTiersEditorHarness)();
  }

  async setTotalTickets(value: string) {
    await this.openSection('tickets');
    const input = await this.getTotalTicketsInput();
    await replaceText(input, value);
  }

  async setMaxTicketsPerUser(value: string) {
    await this.openSection('tickets');
    const input = await this.getMaxTicketsPerUserInput();
    await replaceText(input, value);
  }

  async getTotalTickets(): Promise<string> {
    await this.openSection('tickets');
    return (await this.getTotalTicketsInput()).getProperty('value');
  }

  async getMaxTicketsPerUser(): Promise<string> {
    await this.openSection('tickets');
    return (await this.getMaxTicketsPerUserInput()).getProperty('value');
  }

  async getTitleTooLongErrorText() {
    await this.openSection('details');
    const error = await this.getTitleTooLongError();
    return error ? (await error.text()).trim() : null;
  }

  async getTitleBlankErrorText() {
    await this.openSection('details');
    const error = await this.getTitleBlankError();
    return error ? (await error.text()).trim() : null;
  }

  async getTotalTicketsErrorText() {
    await this.openSection('tickets');
    const error = await this.getTotalTicketsError();
    return error ? (await error.text()).trim() : null;
  }

  async getDateErrorText() {
    await this.openSection('details');
    const error = await this.getDateError();
    return error ? (await error.text()).trim() : null;
  }

  async getTimeErrorText() {
    await this.openSection('details');
    const error = await this.getTimeError();
    return error ? (await error.text()).trim() : null;
  }

  async setStartTime(value: string) {
    await this.openSection('details');
    const input = await this.locatorFor('input#time')();
    await replaceText(input, value);
  }

  async setEndTime(value: string) {
    await this.openSection('details');
    const input = await this.getEndTimeInput();
    await replaceText(input, value);
  }

  async getEndTimeAriaDescribedBy(): Promise<string | null> {
    await this.openSection('details');
    const input = await this.getEndTimeInput();
    return input.getAttribute('aria-describedby');
  }

  async isEndTimeAriaInvalid(): Promise<boolean> {
    await this.openSection('details');
    const input = await this.getEndTimeInput();
    return (await input.getAttribute('aria-invalid')) === 'true';
  }

  async getEndTimeValue(): Promise<string> {
    await this.openSection('details');
    const input = await this.getEndTimeInput();
    return input.getProperty('value');
  }

  /** The start-date picker (required — must never expose a clear affordance). */
  async getStartDatePicker(): Promise<BraDatePickerComponentHarness> {
    await this.openSection('details');
    return this.locatorFor(
      new HarnessPredicate(BraDatePickerComponentHarness, {
        selector: '[data-testid="start-date-picker"]',
      }),
    )();
  }

  /** The optional end-date picker (clearable), revealing it first if hidden. */
  async getEndDatePicker(): Promise<BraDatePickerComponentHarness> {
    await this.revealEndDay();
    return this.locatorFor(
      new HarnessPredicate(BraDatePickerComponentHarness, {
        selector: '[data-testid="end-date-picker"]',
      }),
    )();
  }

  /** Whether the end-date field is shown (else it follows the start day). */
  async isEndDayShown(): Promise<boolean> {
    await this.openSection('details');
    const picker = await this.locatorForOptional(
      '[data-testid="end-date-picker"]',
    )();
    return picker !== null;
  }

  /** Clicks "+ ends on a different day" when the end-date field is hidden. */
  async revealEndDay(): Promise<void> {
    await this.openSection('details');
    const reveal = await this.locatorForOptional(
      '[data-testid="end-day-reveal"]',
    )();
    if (reveal) {
      await reveal.click();
      await this.forceStabilize();
      await waitForHarnessCondition(
        async () =>
          (await this.locatorForOptional(
            '[data-testid="end-date-picker"]',
          )()) !== null,
        {description: 'end-date picker to appear'},
      );
    }
  }

  async getWhenHelpText(): Promise<string> {
    await this.openSection('details');
    const help = await this.locatorFor('[data-testid="when-help"]')();
    return (await help.text()).trim();
  }

  // ── Tier focus ────────────────────────────────────────────────────

  /** Draft key of the tier row holding focus, or null. */
  async getFocusedTierKey(): Promise<string | null> {
    const row = await this.locatorForOptional(
      '[data-testid="ticket-tier"]:has(:focus)',
    )();
    return row ? row.getAttribute('data-tier-key') : null;
  }

  /** Whether focus sits on a tier row's header. */
  async isTierHeaderFocused(): Promise<boolean> {
    const header = await this.locatorForOptional(
      '[data-testid="ticket-tier"] [data-slot="accordion-trigger"]:focus',
    )();
    return header !== null;
  }

  /** Whether focus sits on a tier field marked invalid. */
  async isInvalidTierFieldFocused(): Promise<boolean> {
    const field = await this.locatorForOptional(
      '[data-testid="ticket-tier"] [aria-invalid="true"]:focus',
    )();
    return field !== null;
  }

  /** Whether the given section's body holds the focused element. */
  async isFocusInSection(section: EventEditorSection): Promise<boolean> {
    const focused = await this.locatorForOptional(
      `[data-testid="editor-section-${section}"] [data-slot="accordion-panel"] :focus`,
    )();
    return focused !== null;
  }

  async clearEndDate(): Promise<void> {
    const picker = await this.getEndDatePicker();
    await picker.clear();
  }

  /** The shared end date/time error, shown under both end fields. */
  async getEndWindowErrorText() {
    await this.openSection('details');
    const error = await this.getEndWindowError();
    return error ? (await error.text()).trim() : null;
  }

  async getMaxTicketsPerUserErrorText() {
    await this.openSection('tickets');
    const error = await this.getMaxTicketsPerUserError();
    return error ? (await error.text()).trim() : null;
  }

  async getSubmitErrorText() {
    const error = await this.getSubmitError();
    return error ? (await error.text()).trim() : null;
  }
}
