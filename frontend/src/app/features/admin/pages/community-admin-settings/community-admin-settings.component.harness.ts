import {ComponentHarness, HarnessPredicate} from '@angular/cdk/testing';
import {ZardSelectComponentHarness} from '@/ui/components/primitives/select/select.component.harness';
import {ZardSwitchHarness} from '@ui/components/primitives/switch/switch.harness';
import {VettingQuestionsEditorComponentHarness} from '@/features/admin/components/vetting-questions-editor/vetting-questions-editor.component.harness';

export class CommunityAdminSettingsHarness extends ComponentHarness {
  static hostSelector = 'app-community-admin-settings';

  static with(
    options: {selector?: string} = {},
  ): HarnessPredicate<CommunityAdminSettingsHarness> {
    return new HarnessPredicate(CommunityAdminSettingsHarness, options);
  }

  // ─── Profile ───────────────────────────────────────
  private _profileName = this.locatorFor('[data-testid="profile-name"]');
  private _profileEmail = this.locatorFor('[data-testid="profile-email"]');
  private _profileContactInfo = this.locatorFor(
    '[data-testid="profile-contactInfo"]',
  );
  private _profileDescription = this.locatorFor(
    '[data-testid="profile-description"]',
  );
  private _profileWebsite = this.locatorFor('[data-testid="profile-website"]');
  private _profileSlug = this.locatorFor('[data-testid="profile-slug"]');
  private _statusDraft = this.locatorFor(
    '[data-testid="profile-status-draft"]',
  );
  private _statusPublished = this.locatorFor(
    '[data-testid="profile-status-published"]',
  );
  private _logoPreview = this.locatorForOptional(
    '[data-testid="logo-preview"]',
  );
  private _removeLogo = this.locatorForOptional('[data-testid="remove-logo"]');
  private _publicDirectoryToggle = this.locatorForOptional(
    '[data-testid="public-directory-toggle"]',
  );
  private _saveProfile = this.locatorFor('[data-testid="save-profile"]');
  private _logoUpload = this.locatorForOptional('[data-testid="logo-upload"]');

  // Section locators
  private _sectionProfile = this.locatorForOptional(
    '[data-testid="section-profile"]',
  );
  private _sectionPayments = this.locatorForOptional(
    '[data-testid="section-payments"]',
  );
  private _sectionVetting = this.locatorForOptional(
    '[data-testid="section-vetting"]',
  );
  private _sectionTeam = this.locatorForOptional(
    '[data-testid="section-team"]',
  );
  private _settingsSkeleton = this.locatorForOptional(
    '[data-testid="settings-skeleton"]',
  );
  private _settingsUnavailable = this.locatorForOptional(
    '[data-testid="settings-unavailable"]',
  );
  private _settingsLoadError = this.locatorForOptional(
    '[data-testid="settings-load-error"]',
  );

  async isSuspended(): Promise<boolean> {
    return (await this.host()).getProperty<boolean>('hidden');
  }

  async getProfileName(): Promise<string> {
    const el = await this._profileName();
    return (await el.getProperty<string>('value')) ?? '';
  }

  async setProfileName(value: string): Promise<void> {
    const el = await this._profileName();
    await el.clear();
    await el.sendKeys(value);
  }

  async getProfileEmail(): Promise<string> {
    const el = await this._profileEmail();
    return (await el.getProperty<string>('value')) ?? '';
  }

  async setProfileEmail(value: string): Promise<void> {
    const el = await this._profileEmail();
    await el.clear();
    await el.sendKeys(value);
  }

  async getProfileDescription(): Promise<string> {
    const el = await this._profileDescription();
    return (await el.getProperty<string>('value')) ?? '';
  }

  async setProfileDescription(value: string): Promise<void> {
    const el = await this._profileDescription();
    await el.clear();
    await el.sendKeys(value);
  }

  async getProfileSlug(): Promise<string> {
    const el = await this._profileSlug();
    return (await el.getProperty<string>('value')) ?? '';
  }

  async setProfileSlug(value: string): Promise<void> {
    const el = await this._profileSlug();
    await el.clear();
    await el.sendKeys(value);
  }

  async setStatusDraft(): Promise<void> {
    const btn = await this._statusDraft();
    await btn.click();
  }

  async setStatusPublished(): Promise<void> {
    const btn = await this._statusPublished();
    await btn.click();
  }

  /** Selected state of the draft option ('true' / 'false'); the control is a radio group. */
  async getDraftAriaPressed(): Promise<string | null> {
    const btn = await this._statusDraft();
    return btn.getAttribute('aria-checked');
  }

  /** Selected state of the published option ('true' / 'false'). */
  async getPublishedAriaPressed(): Promise<string | null> {
    const btn = await this._statusPublished();
    return btn.getAttribute('aria-checked');
  }

  async isLogoVisible(): Promise<boolean> {
    const el = await this._logoPreview();
    return el !== null;
  }

  async removeLogo(): Promise<void> {
    const btn = await this._removeLogo();
    if (!btn) throw new Error('Remove logo button not found');
    await btn.click();
  }

  async isLogoUploadDisabled(): Promise<boolean> {
    const el = await this._logoUpload();
    return el !== null && (await el.getAttribute('disabled')) !== null;
  }

  async isRemoveLogoDisabled(): Promise<boolean> {
    const el = await this._removeLogo();
    return el !== null && (await el.getAttribute('disabled')) !== null;
  }

  async isPublicDirectoryChecked(): Promise<boolean> {
    const el = await this._publicDirectoryToggle();
    if (!el) return false;
    return (await el.getProperty<boolean>('checked')) ?? false;
  }

  async togglePublicDirectory(): Promise<void> {
    const el = await this._publicDirectoryToggle();
    if (!el) throw new Error('Public directory toggle not found');
    await el.click();
  }

  async clickSaveProfile(): Promise<void> {
    const btn = await this._saveProfile();
    await btn.click();
  }

  async isSaveProfileDisabled(): Promise<boolean> {
    const btn = await this._saveProfile();
    return (await btn.getAttribute('disabled')) !== null;
  }

  async isPublishButtonDisabled(): Promise<boolean> {
    const el = await this._statusPublished();
    return (await el.getAttribute('disabled')) !== null;
  }

  private _publishBlockedWarning = this.locatorForOptional(
    '[data-testid="publish-blocked-warning"]',
  );
  private _publishPaymentBlockedWarning = this.locatorForOptional(
    '[data-testid="publish-payment-blocked-warning"]',
  );
  private _slugError = this.locatorForOptional(
    '[data-testid="community-slug-error"]',
  );

  async isPublishBlockedWarningVisible(): Promise<boolean> {
    return (await this._publishBlockedWarning()) !== null;
  }

  async isPublishPaymentBlockedWarningVisible(): Promise<boolean> {
    return (await this._publishPaymentBlockedWarning()) !== null;
  }

  async getSlugErrorText(): Promise<string | null> {
    const el = await this._slugError();
    return el ? (await el.text()).trim() : null;
  }

  // ─── Char counters and validation errors ───────────
  private _profileNameCharCount = this.locatorForOptional(
    '[data-testid="profile-name-char-count"]',
  );
  private _profileNameMaxlengthError = this.locatorForOptional(
    '[data-testid="profile-name-maxlength"]',
  );
  private _profileDescriptionCharCount = this.locatorForOptional(
    '[data-testid="profile-description-char-count"]',
  );
  private _profileDescriptionMaxlengthError = this.locatorForOptional(
    '[data-testid="profile-description-maxlength"]',
  );

  async getNameCharCountText(): Promise<string | null> {
    const el = await this._profileNameCharCount();
    return el ? (await el.text()).trim() : null;
  }

  async getNameMaxlengthError(): Promise<string | null> {
    const el = await this._profileNameMaxlengthError();
    return el ? (await el.text()).trim() : null;
  }

  async getDescriptionCharCountText(): Promise<string | null> {
    const el = await this._profileDescriptionCharCount();
    return el ? (await el.text()).trim() : null;
  }

  async getDescriptionMaxlengthError(): Promise<string | null> {
    const el = await this._profileDescriptionMaxlengthError();
    return el ? (await el.text()).trim() : null;
  }

  async getNameInputMaxlength(): Promise<string | null> {
    const el = await this._profileName();
    return el.getAttribute('maxlength');
  }

  async getDescriptionInputMaxlength(): Promise<string | null> {
    const el = await this._profileDescription();
    return el.getAttribute('maxlength');
  }

  // ─── Payments / Stripe ─────────────────────────────
  // V2 note: the Express dashboard button + resume-onboarding button
  // were removed when the embedded Connect components replaced the
  // hosted redirect flows. Status and the "Connect with Stripe" button
  // remain; everything else is driven by the embedded component.
  private _stripeSection = this.locatorFor(
    '[data-testid="stripe-connect-section"]',
  );
  private _stripeConnectedStatus = this.locatorForOptional(
    '[data-testid="stripe-connected-status"]',
  );
  private _stripeOnboardingIncomplete = this.locatorForOptional(
    '[data-testid="stripe-onboarding-incomplete"]',
  );
  private _connectWithStripeBtn = this.locatorForOptional(
    '[data-testid="connect-with-stripe-btn"]',
  );
  private _stripeConnectEmbed = this.locatorForOptional(
    '[data-testid="stripe-connect-embed"]',
  );
  private _stripeError = this.locatorForOptional(
    '[data-testid="stripe-error"]',
  );
  private _stripeChargesState = this.locatorForOptional(
    '[data-testid="stripe-status-charges-state"]',
  );
  private _stripePayoutsState = this.locatorForOptional(
    '[data-testid="stripe-status-payouts-state"]',
  );
  private _stripeUserStepsState = this.locatorForOptional(
    '[data-testid="stripe-status-user-steps-state"]',
  );
  private _platformOrganizerSection = this.locatorForOptional(
    '[data-testid="platform-organizer-section"]',
  );
  private _platformOrganizerToggle = this.locatorFor(
    new HarnessPredicate(ZardSwitchHarness, {
      selector: '[data-testid="platform-organizer-toggle"]',
    }),
  );
  private _platformOrganizerBadge = this.locatorForOptional(
    '[data-testid="platform-organizer-badge"]',
  );
  private _platformOrganizerError = this.locatorForOptional(
    '[data-testid="platform-organizer-error"]',
  );

  async isStripeConnected(): Promise<boolean> {
    const el = await this._stripeConnectedStatus();
    return el !== null;
  }

  async isStripeOnboardingIncomplete(): Promise<boolean> {
    const el = await this._stripeOnboardingIncomplete();
    return el !== null;
  }

  async clickConnectWithStripe(): Promise<void> {
    const btn = await this._connectWithStripeBtn();
    if (!btn) throw new Error('Connect with Stripe button not found');
    await btn.click();
  }

  async clickContinueStripeOnboarding(): Promise<void> {
    const btn = await this.locatorForOptional(
      '[data-testid="continue-stripe-onboarding-btn"]',
    )();
    if (!btn) throw new Error('Continue Stripe onboarding button not found');
    await btn.click();
  }

  async hasStripeConnectEmbed(): Promise<boolean> {
    const el = await this._stripeConnectEmbed();
    return el !== null;
  }

  async getStripeError(): Promise<string | null> {
    const el = await this._stripeError();
    return el ? (await el.text()).trim() : null;
  }

  /** Visible state word for the Stripe charges indicator ('enabled' | 'pending'). */
  async getStripeChargesStateText(): Promise<string | null> {
    const el = await this._stripeChargesState();
    return el ? (await el.text()).trim() : null;
  }

  /** Visible state word for the Stripe payouts indicator ('enabled' | 'pending'). */
  async getStripePayoutsStateText(): Promise<string | null> {
    const el = await this._stripePayoutsState();
    return el ? (await el.text()).trim() : null;
  }

  /** Visible state word for the Stripe user-steps indicator ('clear' | 'pending'). */
  async getStripeUserStepsStateText(): Promise<string | null> {
    const el = await this._stripeUserStepsState();
    return el ? (await el.text()).trim() : null;
  }

  async isPlatformOrganizerSectionVisible(): Promise<boolean> {
    return (await this._platformOrganizerSection()) !== null;
  }

  async isPlatformOrganizerEnabled(): Promise<boolean> {
    const toggle = await this._platformOrganizerToggle();
    return toggle.isChecked();
  }

  async isPlatformOrganizerToggleDisabled(): Promise<boolean> {
    const toggle = await this._platformOrganizerToggle();
    return toggle.isDisabled();
  }

  async clickPlatformOrganizerToggle(): Promise<void> {
    const toggle = await this._platformOrganizerToggle();
    await toggle.toggle();
  }

  async isPlatformOrganizerBadgeVisible(): Promise<boolean> {
    return (await this._platformOrganizerBadge()) !== null;
  }

  async getPlatformOrganizerErrorText(): Promise<string | null> {
    const el = await this._platformOrganizerError();
    return el ? (await el.text()).trim() : null;
  }

  // ─── Vetting Questions ─────────────────────────────
  private _vettingEditor = this.locatorFor(
    VettingQuestionsEditorComponentHarness,
  );
  private _addQuestion = this.locatorFor('[data-testid="add-question"]');
  private _vettingQuestions = this.locatorForAll(
    '[data-testid="vetting-question"]',
  );
  private _vettingEmpty = this.locatorForOptional(
    '[data-testid="vetting-empty"]',
  );
  private _saveVetting = this.locatorForOptional(
    '[data-testid="save-vetting"]',
  );

  async getVettingEditor(): Promise<VettingQuestionsEditorComponentHarness> {
    return this._vettingEditor();
  }

  async getQuestionText(index: number): Promise<string> {
    return (await this._vettingEditor()).getQuestionText(index);
  }

  async setQuestionText(index: number, value: string): Promise<void> {
    await (await this._vettingEditor()).setQuestionText(index, value);
  }

  async getQuestionOptionsText(index: number): Promise<string> {
    return (await this._vettingEditor()).getOptionsText(index);
  }

  async setQuestionOptionsText(index: number, value: string): Promise<void> {
    await (await this._vettingEditor()).setOptionsText(index, value);
  }

  async getQuestionTypeText(index: number): Promise<string> {
    return (await this._vettingEditor()).getQuestionTypeText(index);
  }

  async selectQuestionType(index: number, label: string): Promise<void> {
    await (await this._vettingEditor()).selectQuestionType(index, label);
  }

  async toggleQuestionRequired(index: number): Promise<void> {
    const checkbox = await this.locatorFor(`#settings-req-${index}`)();
    await checkbox.click();
  }

  async clickRemoveQuestion(index: number): Promise<void> {
    await (await this._vettingEditor()).clickRemoveQuestion(index);
  }

  async getQuestionProblems(): Promise<string[]> {
    const problems = await this.locatorForAll(
      '[data-testid="question-problem"]',
    )();
    return Promise.all(problems.map((problem) => problem.text()));
  }

  /** The error text a vetting field points to, or null when it is valid. */
  async getQuestionFieldError(
    field: 'question' | 'options',
    index: number,
  ): Promise<string | null> {
    const input = await this.locatorFor(`#settings-${field}-${index}`)();
    if ((await input.getAttribute('aria-invalid')) !== 'true') return null;
    const errorId = await input.getAttribute('aria-describedby');
    return (await this.locatorFor(`#${errorId}`)()).text();
  }

  async clickAddQuestion(): Promise<void> {
    const btn = await this._addQuestion();
    await btn.click();
  }

  async getVettingQuestionCount(): Promise<number> {
    const els = await this._vettingQuestions();
    return els.length;
  }

  async isVettingEmpty(): Promise<boolean> {
    const el = await this._vettingEmpty();
    return el !== null;
  }

  async clickSaveVetting(): Promise<void> {
    const btn = await this._saveVetting();
    if (!btn) throw new Error('Save vetting button not found');
    await btn.click();
  }

  // ─── Team Management ───────────────────────────────
  private _adminEmailInput = this.locatorFor(
    '[data-testid="admin-email-input"]',
  );
  private _grantAdminBtn = this.locatorFor('[data-testid="grant-admin"]');
  private _adminList = this.locatorForOptional('[data-testid="admin-list"]');
  private _removeAdminBtns = this.locatorForAll('[data-testid="remove-admin"]');
  private _adminEmpty = this.locatorForOptional('[data-testid="admin-empty"]');

  private _scannerSearchInput = this.locatorFor(
    '[data-testid="scanner-search-input"]',
  );
  private _scannerSearchResultsPanel = this.locatorForOptional(
    '[data-testid="scanner-search-results"]',
  );
  private _scannerSearchResults = this.locatorForAll(
    '[data-testid="scanner-search-result"]',
  );
  private _scannerEmailFallback = this.locatorForOptional(
    '[data-testid="scanner-email-fallback"]',
  );
  private _scannerSearchEmpty = this.locatorForOptional(
    '[data-testid="scanner-search-empty"]',
  );
  private _scannerSearchCapped = this.locatorForOptional(
    '[data-testid="scanner-search-capped"]',
  );
  private _scannerSearchLoading = this.locatorForOptional(
    '[data-testid="scanner-search-loading"]',
  );
  private _scannerList = this.locatorForOptional(
    '[data-testid="scanner-list"]',
  );
  private _removeScannerBtns = this.locatorForAll(
    '[data-testid="remove-scanner"]',
  );
  private _scannerEmpty = this.locatorForOptional(
    '[data-testid="scanner-empty"]',
  );

  async setAdminEmail(email: string): Promise<void> {
    const el = await this._adminEmailInput();
    await el.clear();
    await el.sendKeys(email);
  }

  async clickGrantAdmin(): Promise<void> {
    const btn = await this._grantAdminBtn();
    await btn.click();
  }

  async getAdminCount(): Promise<number> {
    const btns = await this._removeAdminBtns();
    return btns.length;
  }

  async isAdminListEmpty(): Promise<boolean> {
    const el = await this._adminEmpty();
    return el !== null;
  }

  /**
   * Sets the door staff search input value. Uses `sendKeys` (real input
   * events) so Signal Forms / zoneless `(input)` bindings observe the change.
   */
  async setScannerSearch(term: string): Promise<void> {
    const el = await this._scannerSearchInput();
    await el.clear();
    if (term) {
      await el.sendKeys(term);
    }
  }

  async getScannerSearchValue(): Promise<string> {
    const el = await this._scannerSearchInput();
    return (await el.getProperty<string>('value')) ?? '';
  }

  async pressScannerSearchKey(
    key: 'ArrowDown' | 'ArrowUp' | 'Enter' | 'Escape',
  ): Promise<void> {
    const el = await this._scannerSearchInput();
    await el.dispatchEvent('keydown', {key});
  }

  async hasScannerSearchResultsPanel(): Promise<boolean> {
    return (await this._scannerSearchResultsPanel()) !== null;
  }

  async getScannerSearchResultCount(): Promise<number> {
    const rows = await this._scannerSearchResults();
    return rows.length;
  }

  async getScannerSearchResultText(index: number): Promise<string> {
    const rows = await this._scannerSearchResults();
    const row = rows[index];
    if (!row) throw new Error(`Scanner search result ${index} not found`);
    return (await row.text()).trim();
  }

  /** Text of every rendered search result row, in DOM order. */
  async getScannerSearchResultTexts(): Promise<string[]> {
    const rows = await this._scannerSearchResults();
    return Promise.all(rows.map(async (row) => (await row.text()).trim()));
  }

  /**
   * Index of the first search result row whose text contains `text`, or -1.
   * Use with `expect.poll` to wait for a specific row without assuming
   * result count or ordering — Convex name search is OR-over-tokens, so a
   * multi-token term can surface additional (e.g. already-admin) rows.
   */
  async findScannerSearchResultIndex(text: string): Promise<number> {
    const texts = await this.getScannerSearchResultTexts();
    return texts.findIndex((rowText) => rowText.includes(text));
  }

  /** Nth-of-type is 1-based; index here is 0-based to match array conventions. */
  private scannerResultAddButton(index: number) {
    return this.locatorForOptional(
      `[data-testid="scanner-search-result"]:nth-of-type(${
        index + 1
      }) [data-testid="grant-scanner"]`,
    );
  }

  async clickScannerSearchResult(index: number): Promise<void> {
    const btn = await this.scannerResultAddButton(index)();
    if (!btn) {
      throw new Error(
        `Scanner search result ${index} has no add button (likely disabled)`,
      );
    }
    await btn.click();
  }

  async isScannerResultDisabled(index: number): Promise<boolean> {
    const rows = await this._scannerSearchResults();
    const row = rows[index];
    if (!row) throw new Error(`Scanner search result ${index} not found`);
    return (await row.getAttribute('aria-disabled')) === 'true';
  }

  async hasScannerEmailFallback(): Promise<boolean> {
    return (await this._scannerEmailFallback()) !== null;
  }

  async clickScannerEmailFallback(): Promise<void> {
    const btn = await this.locatorForOptional(
      '[data-testid="scanner-email-fallback"] button',
    )();
    if (!btn) throw new Error('Scanner email fallback add button not found');
    await btn.click();
  }

  async hasScannerSearchEmptyState(): Promise<boolean> {
    return (await this._scannerSearchEmpty()) !== null;
  }

  async hasScannerSearchCapped(): Promise<boolean> {
    return (await this._scannerSearchCapped()) !== null;
  }

  async getScannerSearchCappedText(): Promise<string | null> {
    const el = await this._scannerSearchCapped();
    return el ? (await el.text()).trim() : null;
  }

  /** True when the neutral "searching..." state renders (stale/in-flight). */
  async hasScannerSearchLoading(): Promise<boolean> {
    return (await this._scannerSearchLoading()) !== null;
  }

  async getScannerCount(): Promise<number> {
    const btns = await this._removeScannerBtns();
    return btns.length;
  }

  async isScannerListEmpty(): Promise<boolean> {
    const el = await this._scannerEmpty();
    return el !== null;
  }

  async scannerListContainsText(text: string): Promise<boolean> {
    const el = await this._scannerList();
    if (!el) return false;
    return (await el.text()).includes(text);
  }

  async clickRemoveScanner(index: number): Promise<void> {
    const btns = await this._removeScannerBtns();
    const btn = btns[index];
    if (!btn) throw new Error(`Remove scanner button ${index} not found`);
    await btn.click();
  }

  // ─── Notifications ─────────────────────────────────
  private _notificationsSection = this.locatorFor(
    '[data-testid="notifications-section"]',
  );
  private _digestHourSelect = this.locatorForOptional(
    '[data-testid="digest-hour-select"]',
  );
  private _saveNotificationsBtn = this.locatorFor(
    '[data-testid="save-notifications-btn"]',
  );

  async hasNotificationsSection(): Promise<boolean> {
    const el = await this._notificationsSection();
    return el !== null;
  }

  async hasDigestHourSelect(): Promise<boolean> {
    const el = await this._digestHourSelect();
    return el !== null;
  }

  async getNotificationModeSelect(): Promise<ZardSelectComponentHarness> {
    return this.locatorFor(
      ZardSelectComponentHarness.with({
        selector: '[data-testid="notif-mode-select"]',
      }),
    )();
  }

  async selectNotifMode(mode: 'off' | 'all' | 'digest'): Promise<void> {
    const select = await this.getNotificationModeSelect();
    const labels = {
      off: 'Off',
      all: 'All (immediate)',
      digest: 'Daily digest',
    };
    await select.selectOption(labels[mode]);
  }

  async getSelectedNotifMode(): Promise<string> {
    const select = await this.getNotificationModeSelect();
    const text = await select.getSelectedText();
    if (text.includes('Off')) return 'off';
    if (text.includes('All') || text.includes('immediate')) return 'all';
    if (text.includes('Daily digest')) return 'digest';
    return 'off';
  }

  async clickSaveNotifications(): Promise<void> {
    const btn = await this._saveNotificationsBtn();
    await btn.click();
  }

  async isSaveNotificationsDisabled(): Promise<boolean> {
    const btn = await this._saveNotificationsBtn();
    return (await btn.getAttribute('disabled')) !== null;
  }

  // ─── Aliases for test compatibility ───────────────────
  async typeInProfileName(value: string): Promise<void> {
    return this.setProfileName(value);
  }
  async getProfileNameValue(): Promise<string> {
    return this.getProfileName();
  }
  async getProfileEmailValue(): Promise<string> {
    return this.getProfileEmail();
  }
  async typeAdminEmail(email: string): Promise<void> {
    return this.setAdminEmail(email);
  }
  async clickSave(): Promise<void> {
    return this.clickSaveProfile();
  }
  async isSaveButtonDisabled(): Promise<boolean> {
    return this.isSaveProfileDisabled();
  }
  async clickProfileStatusPublished(): Promise<void> {
    return this.setStatusPublished();
  }
  async getQuestionCount(): Promise<number> {
    return this.getVettingQuestionCount();
  }

  // Section existence checks
  async hasSettingsSkeleton(): Promise<boolean> {
    return (await this._settingsSkeleton()) !== null;
  }
  async hasSettingsUnavailable(): Promise<boolean> {
    return (await this._settingsUnavailable()) !== null;
  }
  async getSettingsUnavailableText(): Promise<string | null> {
    const el = await this._settingsUnavailable();
    return el ? (await el.text()).trim() : null;
  }
  async hasSettingsLoadError(): Promise<boolean> {
    return (await this._settingsLoadError()) !== null;
  }
  async hasProfileSection(): Promise<boolean> {
    return (await this._sectionProfile()) !== null;
  }
  async hasPaymentsSection(): Promise<boolean> {
    return (await this._sectionPayments()) !== null;
  }
  async hasVettingSection(): Promise<boolean> {
    return (await this._sectionVetting()) !== null;
  }
  async hasTeamSection(): Promise<boolean> {
    return (await this._sectionTeam()) !== null;
  }
  async hasVettingEmptyState(): Promise<boolean> {
    return (await this._vettingEmpty()) !== null;
  }
  async hasAdminList(): Promise<boolean> {
    return (await this._adminList()) !== null;
  }
  async hasScannerEmptyState(): Promise<boolean> {
    return (await this._scannerEmpty()) !== null;
  }
  async getAdminListText(): Promise<string | null> {
    const el = await this._adminList();
    return el ? (await el.text()).trim() : null;
  }
  async getScannerListText(): Promise<string | null> {
    const el = await this._scannerList();
    return el ? (await el.text()).trim() : null;
  }

  async getLogoUploadAccept(): Promise<string | null> {
    const el = await this._logoUpload();
    return el ? el.getAttribute('accept') : null;
  }

  async getProfileContactInfoValue(): Promise<string> {
    const el = await this.locatorForOptional(
      '[data-testid="profile-contactInfo"]',
    )();
    return el ? ((await el.getProperty<string>('value')) ?? '') : '';
  }

  async hasSaveVettingButton(): Promise<boolean> {
    return (await this._saveVetting()) !== null;
  }

  async isSaveVettingDisabled(): Promise<boolean> {
    const btn = await this._saveVetting();
    if (!btn) return true;
    return (await btn.getAttribute('disabled')) !== null;
  }

  // ─── Label associations (BRA-343) ─────────────────
  /** Returns true when both `<label for="inputId">` and `#inputId` exist in the DOM. */
  async hasLabelForInput(inputId: string): Promise<boolean> {
    const label = await this.locatorForOptional(`label[for="${inputId}"]`)();
    const input = await this.locatorForOptional(`#${inputId}`)();
    return label !== null && input !== null;
  }

  /** Returns the aria-label attribute value for the element identified by data-testid. */
  async getInputAriaLabel(testId: string): Promise<string | null> {
    const el = await this.locatorForOptional(`[data-testid="${testId}"]`)();
    return el ? el.getAttribute('aria-label') : null;
  }
}
