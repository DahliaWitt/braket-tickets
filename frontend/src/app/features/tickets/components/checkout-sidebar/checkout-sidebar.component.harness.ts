import {
  ComponentHarness,
  HarnessPredicate,
  TestKey,
} from '@angular/cdk/testing';
import {waitForHarnessCondition} from '@/testing/harness-wait';
import {ZardSliderHarness} from '@ui/components/primitives/slider/slider.component.harness';
import {BraInputAffixHarness} from '@ui/components/primitives/input-affix/input-affix.component.harness';
import {BraTicketTierOptionHarness} from '@ui/components/composites/ticket-tier-option/ticket-tier-option.component.harness';

export class CheckoutSidebarHarness extends ComponentHarness {
  static hostSelector = 'app-checkout-sidebar';

  static with(
    options: {selector?: string} = {},
  ): HarnessPredicate<CheckoutSidebarHarness> {
    return new HarnessPredicate(CheckoutSidebarHarness, options);
  }

  // --- Locators ---
  private _heading = this.locatorForOptional('#sidebar-checkout-heading');
  private _closeButton = this.locatorFor('[data-testid="checkout-close"]');
  private _decreaseQty = this.locatorForOptional(
    '[data-testid="checkout-decrease-qty"]',
  );
  private _quantity = this.locatorForOptional(
    '[data-testid="checkout-quantity"]',
  );
  private _increaseQty = this.locatorForOptional(
    '[data-testid="checkout-increase-qty"]',
  );
  private _maxTicketsNotice = this.locatorForOptional(
    '[data-testid="checkout-max-tickets-notice"]',
  );
  private _vettingReferral = this.locatorForOptional(
    '[data-testid="checkout-max-tickets-notice"] [data-testid="checkout-vetting-referral"]',
  );
  private _customAmount = this.locatorForOptional(
    '[data-testid="checkout-custom-amount"]',
  );
  private _amountSlider = this.locatorForOptional(
    new HarnessPredicate(ZardSliderHarness, {
      selector: '[data-testid="checkout-amount-slider"]',
    }),
  );
  private _amountSliderThumb = this.locatorForOptional(
    '[data-testid="checkout-amount-slider"] [data-slot="slider-thumb"]',
  );
  private _amountError = this.locatorForOptional(
    '[data-testid="checkout-amount-error"]',
  );
  private _unitPrice = this.locatorForOptional(
    '[data-testid="checkout-unit-price"]',
  );
  private _total = this.locatorForOptional('[data-testid="checkout-total"]');
  private _vettingRequired = this.locatorForOptional(
    '[data-testid="checkout-vetting-required"]',
  );
  private _applyForVetting = this.locatorForOptional(
    '[data-testid="checkout-apply-for-vetting"]',
  );
  private _guestSidebarSignIn = this.locatorForOptional(
    '[data-testid="guest-sidebar-sign-in"]',
  );
  private _guestEmailInput = this.locatorForOptional('#guest-sidebar-email');
  private _guestSidebarContinue = this.locatorForOptional(
    '[data-testid="guest-sidebar-continue"]',
  );
  private _checkoutVettingSignIn = this.locatorForOptional(
    '[data-testid="checkout-vetting-sign-in"]',
  );
  private _paymentIncomplete = this.locatorForOptional(
    '[data-testid="payment-setup-incomplete"]',
  );
  private _chooseFreeAmount = this.locatorForOptional(
    '[data-testid="payment-setup-choose-free"]',
  );
  private _stripePayment = this.locatorForOptional('app-stripe-payment');
  private _stripePayButton = this.locatorForOptional(
    '[data-testid="stripe-pay-button"]',
  );
  private _freeTicket = this.locatorForOptional(
    '[data-testid="checkout-free-ticket"]',
  );
  private _amountInvalid = this.locatorForOptional(
    '[data-testid="checkout-amount-invalid"]',
  );
  private _amountInvalidCta = this.locatorForOptional(
    '[data-testid="checkout-amount-invalid-cta"]',
  );
  private _amountInvalidMessage = this.locatorForOptional(
    '[data-testid="checkout-amount-invalid-message"]',
  );
  private _termsCheckbox = this.locatorForOptional(
    '[data-testid="checkout-terms-checkbox"]',
  );
  private _termsLink = this.locatorForOptional(
    '[data-testid="checkout-terms-link"]',
  );
  private _privacyLink = this.locatorForOptional(
    '[data-testid="checkout-privacy-link"]',
  );
  private _priorPurchase = this.locatorForOptional(
    '[data-testid="checkout-prior-purchase"]',
  );
  private _priorPurchaseLink = this.locatorForOptional(
    '[data-testid="checkout-prior-purchase-link"]',
  );
  private _checking = this.locatorForOptional(
    '[data-testid="checkout-checking"]',
  );
  private _unconfirmed = this.locatorForOptional(
    '[data-testid="checkout-unconfirmed"]',
  );
  private _unconfirmedMessage = this.locatorForOptional(
    '[data-testid="checkout-unconfirmed-message"]',
  );
  private _checkStatus = this.locatorForOptional(
    '[data-testid="checkout-check-status"]',
  );
  private _viewTickets = this.locatorForOptional(
    '[data-testid="checkout-view-tickets"]',
  );
  private _retry = this.locatorForOptional('[data-testid="checkout-retry"]');

  // --- Heading / Close ---
  async getHeadingText(): Promise<string | null> {
    const el = await this._heading();
    if (!el) return null;
    const textContent = await el.getProperty<unknown>('textContent');
    return typeof textContent === 'string' ? textContent.trim() : '';
  }

  async getHostText(): Promise<string> {
    return (await this.host()).text();
  }

  async close(): Promise<void> {
    const btn = await this._closeButton();
    await btn.click();
  }

  async isCloseButtonFocused(): Promise<boolean> {
    const btn = await this._closeButton();
    return btn.isFocused();
  }

  private _focusedInteractive = this.locatorForOptional(
    'button:focus, input:focus, a:focus, [tabindex]:focus',
  );

  async isFocusWithinDialog(): Promise<boolean> {
    const focused = await this._focusedInteractive();
    return focused !== null;
  }

  async waitForFocusWithinDialog(timeoutMs = 5000): Promise<void> {
    await waitForHarnessCondition(async () => this.isFocusWithinDialog(), {
      description: 'focus inside checkout dialog',
      timeoutMs,
    });
  }

  async waitForCloseButtonFocus(timeoutMs = 5000): Promise<void> {
    await waitForHarnessCondition(async () => this.isCloseButtonFocused(), {
      description: 'checkout close button focus',
      timeoutMs,
    });
  }

  async pressEscape(): Promise<void> {
    // Send Escape via the close button (inside the focus-trapped dialog) so the
    // keydown event bubbles up to the dialog container and triggers its handler.
    const btn = await this._closeButton();
    await btn.sendKeys(TestKey.ESCAPE);
  }

  // --- Quantity ---
  async getQuantity(): Promise<string | null> {
    const el = await this._quantity();
    return el ? (await el.text()).trim() : null;
  }

  async decreaseQuantity(): Promise<void> {
    const btn = await this._decreaseQty();
    if (!btn) throw new Error('Decrease quantity button not found');
    await btn.click();
  }

  async increaseQuantity(): Promise<void> {
    const btn = await this._increaseQty();
    if (!btn) throw new Error('Increase quantity button not found');
    await btn.click();
  }

  async isDecreaseDisabled(): Promise<boolean> {
    const btn = await this._decreaseQty();
    return btn ? ((await btn.getProperty<boolean>('disabled')) ?? false) : true;
  }

  async isIncreaseDisabled(): Promise<boolean> {
    const btn = await this._increaseQty();
    return btn ? ((await btn.getProperty<boolean>('disabled')) ?? false) : true;
  }

  /** Note under the quantity once it is at its maximum, or null. */
  async getMaxTicketsNotice(): Promise<string | null> {
    const el = await this._maxTicketsNotice();
    return el ? (await el.text()).trim() : null;
  }

  /** Whether that note also suggests friends get vetted to buy their own. */
  async hasVettingReferral(): Promise<boolean> {
    return (await this._vettingReferral()) !== null;
  }

  // --- Tier Selection ---
  /**
   * Tier buttons (inside `bra-ticket-tier-option`) carry
   * `data-testid="checkout-tier-<tier id>"`. Seeded test events use the stable
   * ids `regular`, `supporter`, and `notaflof`.
   */
  private tierSelector(tierId: string): string {
    return `[data-testid="checkout-tier-${tierId}"]`;
  }

  private tierPart(tierId: string, part: string) {
    return this.locatorForOptional(
      `${this.tierSelector(tierId)} [data-testid="checkout-tier-${part}"]`,
    )();
  }

  async selectTier(tierId: string): Promise<void> {
    const btn = await this.locatorForOptional(this.tierSelector(tierId))();
    if (!btn) throw new Error(`Tier button "${tierId}" not found`);
    await btn.click();
  }

  async isTierSelected(tierId: string): Promise<boolean> {
    const btn = await this.locatorForOptional(this.tierSelector(tierId))();
    if (!btn) return false;
    return (await btn.getAttribute('aria-pressed')) === 'true';
  }

  async isTierVisible(tierId: string): Promise<boolean> {
    const el = await this.locatorForOptional(this.tierSelector(tierId))();
    return el !== null;
  }

  async isTierDisabled(tierId: string): Promise<boolean> {
    const btn = await this.locatorForOptional(this.tierSelector(tierId))();
    if (!btn) throw new Error(`Tier button "${tierId}" not found`);
    return (await btn.getProperty<boolean>('disabled')) ?? false;
  }

  async isTierSoldOut(tierId: string): Promise<boolean> {
    return (await this.tierPart(tierId, 'sold-out')) !== null;
  }

  /** Whether the tier shows "Sales ended" because the organizer stopped it. */
  async isTierSalesStopped(tierId: string): Promise<boolean> {
    return (await this.tierPart(tierId, 'sales-stopped')) !== null;
  }

  /** Whether the tier shows as vetted only, locked for this buyer. */
  async isTierLocked(tierId: string): Promise<boolean> {
    const option = await this.locatorForOptional(
      BraTicketTierOptionHarness.with({
        selector: `:has(${this.tierSelector(tierId)})`,
      }),
    )();
    return option ? option.isLocked() : false;
  }

  /** Where the link under a locked tier goes (sign in or vetting), or null. */
  async getTierActionHref(tierId: string): Promise<string | null> {
    const link = await this.locatorForOptional(
      `[data-testid="checkout-tier-action-${tierId}"]`,
    )();
    return link ? link.getAttribute('href') : null;
  }

  /** Tier names in display order. */
  async getTierNames(): Promise<string[]> {
    const names = await this.locatorForAll(
      '[data-testid="checkout-tier-name"]',
    )();
    return Promise.all(names.map(async (el) => (await el.text()).trim()));
  }

  async getTierPriceText(tierId: string): Promise<string | null> {
    const el = await this.tierPart(tierId, 'price');
    return el ? (await el.text()).trim() : null;
  }

  /** Small label under the price ("min", or the range of a sliding scale). */
  async getTierPriceLabel(tierId: string): Promise<string | null> {
    const el = await this.tierPart(tierId, 'price-label');
    return el ? (await el.text()).trim() : null;
  }

  async getTierDescription(tierId: string): Promise<string | null> {
    const el = await this.tierPart(tierId, 'description');
    return el ? (await el.text()).trim() : null;
  }

  /** Longer note of the selected tier, or null when none is shown. */
  async getSelectedTierDetails(): Promise<string | null> {
    const el = await this.locatorForOptional(
      '[data-testid="checkout-tier-details"]',
    )();
    return el ? (await el.text()).trim() : null;
  }

  // --- Range-tier amount ---
  async isCustomAmountVisible(): Promise<boolean> {
    return (await this._customAmount()) !== null;
  }

  async getCustomAmountValue(): Promise<string | null> {
    const input = await this._customAmount();
    if (!input) return null;
    return (await input.getProperty<string>('value')) ?? '';
  }

  async getCustomAmountLabel(): Promise<string | null> {
    const input = await this._customAmount();
    return input ? input.getAttribute('aria-label') : null;
  }

  /** Leading text drawn inside the custom amount input (`$`), or null. */
  async getCustomAmountPrefix(): Promise<string | null> {
    const affix = await this.locatorForOptional(
      BraInputAffixHarness.with({
        selector: '[data-testid="checkout-custom-amount-affix"]',
      }),
    )();
    return affix ? affix.getLeadingText() : null;
  }

  async setCustomAmount(value: string): Promise<void> {
    const input = await this._customAmount();
    if (!input) throw new Error('Custom amount input not found');
    await input.setInputValue(value);
    await input.dispatchEvent('input');
  }

  async getAmountSlider(): Promise<ZardSliderHarness | null> {
    return this._amountSlider();
  }

  /** Moves the amount slider with the keyboard, as a buyer would. */
  async pressAmountSliderKey(
    key: 'home' | 'end' | 'left' | 'right',
  ): Promise<void> {
    const thumb = await this._amountSliderThumb();
    if (!thumb) throw new Error('Amount slider not found');
    const keys = {
      home: TestKey.HOME,
      end: TestKey.END,
      left: TestKey.LEFT_ARROW,
      right: TestKey.RIGHT_ARROW,
    };
    await thumb.sendKeys(keys[key]);
  }

  async getAmountErrorText(): Promise<string | null> {
    const el = await this._amountError();
    return el ? (await el.text()).trim() : null;
  }

  async getUnitPriceText(): Promise<string | null> {
    const el = await this._unitPrice();
    return el ? (await el.text()).trim() : null;
  }

  // --- Total ---
  async getTotalText(): Promise<string | null> {
    const el = await this._total();
    return el ? (await el.text()).trim() : null;
  }

  // --- Payment States ---
  async isVettingRequiredVisible(): Promise<boolean> {
    const el = await this._vettingRequired();
    return el !== null;
  }

  async hasApplyForVettingLink(): Promise<boolean> {
    const link = await this._applyForVetting();
    return link !== null;
  }

  async getGuestSidebarSignInHref(): Promise<string | null> {
    const link = await this._guestSidebarSignIn();
    return link ? link.getAttribute('href') : null;
  }

  async clickGuestSidebarSignIn(): Promise<void> {
    const link = await this._guestSidebarSignIn();
    if (!link) throw new Error('Guest sidebar sign-in link not found');
    await link.click();
  }

  async setGuestEmail(value: string): Promise<void> {
    const input = await this._guestEmailInput();
    if (!input) throw new Error('Guest email input not found');
    await input.clear();
    await input.sendKeys(value);
    await input.dispatchEvent('input');
    await input.blur();
  }

  async pressEnterInGuestEmail(): Promise<void> {
    const input = await this._guestEmailInput();
    if (!input) throw new Error('Guest email input not found');
    await input.sendKeys(TestKey.ENTER);
  }

  async submitGuestEmail(): Promise<void> {
    const button = await this._guestSidebarContinue();
    if (!button) throw new Error('Guest sidebar continue button not found');
    await button.click();
  }

  async isGuestEmailContinueDisabled(): Promise<boolean> {
    const button = await this._guestSidebarContinue();
    if (!button) throw new Error('Guest sidebar continue button not found');
    // ZardButton reflects zDisabled via the data-disabled host attribute.
    return (await button.getAttribute('data-disabled')) !== null;
  }

  async isGuestEmailFormVisible(): Promise<boolean> {
    return (await this._guestEmailInput()) !== null;
  }

  async getGuestEmailLabel(): Promise<string | null> {
    const label = await this.locatorForOptional(
      'label[for="guest-sidebar-email"]',
    )();
    return label ? (await label.text()).trim() : null;
  }

  /** Text the email box points a screen reader to, or null. */
  async getGuestEmailDescription(): Promise<string | null> {
    const input = await this._guestEmailInput();
    const id = input ? await input.getAttribute('aria-describedby') : null;
    const el = id ? await this.locatorForOptional(`#${id}`)() : null;
    return el ? (await el.text()).trim() : null;
  }

  async getCheckoutVettingSignInHref(): Promise<string | null> {
    const link = await this._checkoutVettingSignIn();
    return link ? link.getAttribute('href') : null;
  }

  async isPaymentSetupIncomplete(): Promise<boolean> {
    const el = await this._paymentIncomplete();
    return el !== null;
  }

  async canChooseFreeAmount(): Promise<boolean> {
    return (await this._chooseFreeAmount()) !== null;
  }

  async chooseFreeAmount(): Promise<void> {
    const btn = await this._chooseFreeAmount();
    if (!btn) throw new Error('Choose-free button not found');
    await btn.click();
  }

  async isStripePaymentVisible(): Promise<boolean> {
    const el = await this._stripePayment();
    return el !== null;
  }

  async isStripePayButtonVisible(): Promise<boolean> {
    const el = await this._stripePayButton();
    return el !== null;
  }

  /**
   * Clicks the Stripe button: the first click starts the checkout session;
   * with mock payments, the next click completes the payment.
   */
  async clickStripePayButton(): Promise<void> {
    const btn = await this._stripePayButton();
    if (!btn) throw new Error('Stripe pay button not found');
    await btn.click();
  }

  async isFreeTicketVisible(): Promise<boolean> {
    const el = await this._freeTicket();
    return el !== null;
  }

  // --- Invalid custom amount CTA (below-min / above-max) ---
  async isAmountInvalidVisible(): Promise<boolean> {
    const el = await this._amountInvalid();
    return el !== null;
  }

  async isAmountInvalidCtaDisabled(): Promise<boolean> {
    const btn = await this._amountInvalidCta();
    if (!btn) return false;
    // ZardButton reflects zDisabled via the data-disabled host attribute
    // (empty string when disabled, absent when enabled).
    return (await btn.getAttribute('data-disabled')) !== null;
  }

  async getAmountInvalidMessage(): Promise<string | null> {
    const el = await this._amountInvalidMessage();
    return el ? (await el.text()).trim() : null;
  }

  async isFreeTicketEnabled(): Promise<boolean> {
    const btn = await this._freeTicket();
    if (!btn) return false;
    // ZardButton reflects zDisabled via the data-disabled host attribute
    // (empty string when disabled, absent when enabled).
    return (await btn.getAttribute('data-disabled')) === null;
  }

  async getFreeTicketType(): Promise<string | null> {
    const btn = await this._freeTicket();
    if (!btn) throw new Error('Free ticket button not found');
    return btn.getAttribute('data-type');
  }

  async freeTicketHasClass(className: string): Promise<boolean> {
    const btn = await this._freeTicket();
    if (!btn) throw new Error('Free ticket button not found');
    return btn.hasClass(className);
  }

  async claimFreeTicket(): Promise<void> {
    const btn = await this._freeTicket();
    if (!btn) throw new Error('Free ticket button not found');
    await btn.click();
  }

  // --- Guest ToS assent (BRA-455) ---
  async isTermsCheckboxVisible(): Promise<boolean> {
    const el = await this._termsCheckbox();
    return el !== null;
  }

  async isTermsChecked(): Promise<boolean> {
    const el = await this._termsCheckbox();
    if (!el) return false;
    return (await el.getProperty<boolean>('checked')) ?? false;
  }

  async acceptTerms(): Promise<void> {
    const el = await this._termsCheckbox();
    if (!el) throw new Error('Terms checkbox not found');
    if (await this.isTermsChecked()) return;
    await this.toggleTerms();
  }

  async toggleTerms(): Promise<void> {
    const el = await this._termsCheckbox();
    if (!el) throw new Error('Terms checkbox not found');
    await el.click();
    await el.dispatchEvent('change');
  }

  async getTermsLinkHrefs(): Promise<{
    terms: string | null;
    privacy: string | null;
  }> {
    const termsEl = await this._termsLink();
    const privacyEl = await this._privacyLink();
    return {
      terms: termsEl ? await termsEl.getAttribute('href') : null,
      privacy: privacyEl ? await privacyEl.getAttribute('href') : null,
    };
  }

  // --- Post-payment ---
  async isViewTicketsVisible(): Promise<boolean> {
    const el = await this._viewTickets();
    return el !== null;
  }

  async getViewTicketsType(): Promise<string | null> {
    const btn = await this._viewTickets();
    if (!btn) throw new Error('View tickets button not found');
    return btn.getAttribute('data-type');
  }

  async viewTicketsHasClass(className: string): Promise<boolean> {
    const btn = await this._viewTickets();
    if (!btn) throw new Error('View tickets button not found');
    return btn.hasClass(className);
  }

  async clickViewTickets(): Promise<void> {
    const btn = await this._viewTickets();
    if (!btn) throw new Error('View tickets button not found');
    await btn.click();
  }

  async isRetryVisible(): Promise<boolean> {
    const el = await this._retry();
    return el !== null;
  }

  async clickRetry(): Promise<void> {
    const btn = await this._retry();
    if (!btn) throw new Error('Retry button not found');
    await btn.click();
  }

  async getPriorPurchaseText(): Promise<string | null> {
    const el = await this._priorPurchase();
    return el ? (await el.text()).trim() : null;
  }

  async hasPriorPurchaseTicketsLink(): Promise<boolean> {
    return (await this._priorPurchaseLink()) !== null;
  }

  async isCheckingVisible(): Promise<boolean> {
    return (await this._checking()) !== null;
  }

  async hasCheckingAriaLabel(label: string): Promise<boolean> {
    const el = await this._checking();
    if (!el) return false;
    if ((await el.getAttribute('aria-label')) === label) return true;
    const nested = await this.locatorForOptional(
      `[data-testid="checkout-checking"] [aria-label="${label}"]`,
    )();
    return nested !== null;
  }

  async isUnconfirmedVisible(): Promise<boolean> {
    return (await this._unconfirmed()) !== null;
  }

  async getUnconfirmedMessage(): Promise<string | null> {
    const el = await this._unconfirmedMessage();
    return el ? (await el.text()).trim() : null;
  }

  async clickCheckPaymentStatus(): Promise<void> {
    const btn = await this._checkStatus();
    if (!btn) throw new Error('Check payment status button not found');
    await btn.click();
  }
}
