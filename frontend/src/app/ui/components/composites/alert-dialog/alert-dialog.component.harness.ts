import {ComponentHarness} from '@angular/cdk/testing';

const FOCUS_TRAP_ANCHOR = '.cdk-focus-trap-anchor';
const FOCUS_FALLBACK = '[data-testid="z-alert-focus-fallback"]';
const CANCEL_BUTTON = '[data-testid="z-alert-cancel-button"]';
const OK_BUTTON = '[data-testid="z-alert-ok-button"]';

export class BraAlertDialogComponentHarness extends ComponentHarness {
  static hostSelector = 'bra-alert-dialog';

  private readonly title = this.locatorForOptional(
    '[data-testid="z-alert-title"]',
  );
  private readonly description = this.locatorForOptional(
    '[data-testid="z-alert-description"]',
  );
  private readonly content = this.locatorForOptional(
    '[data-testid="z-alert-content"]',
  );
  private readonly focusTrapAnchors = this.locatorForAll(FOCUS_TRAP_ANCHOR);
  private readonly focusFallback = this.locatorForOptional(FOCUS_FALLBACK);
  private readonly cancelButton = this.locatorForOptional(CANCEL_BUTTON);
  private readonly okButton = this.locatorForOptional(OK_BUTTON);

  async getTitleText(): Promise<string | null> {
    const el = await this.title();
    return el ? el.text() : null;
  }

  async getDescriptionText(): Promise<string | null> {
    const el = await this.description();
    return el ? el.text() : null;
  }

  async getContentText(): Promise<string | null> {
    const el = await this.content();
    return el ? el.text() : null;
  }

  async getCancelText(): Promise<string | null> {
    const btn = await this.cancelButton();
    return btn ? (await btn.text()).trim() : null;
  }

  async getOkText(): Promise<string | null> {
    const btn = await this.okButton();
    return btn ? (await btn.text()).trim() : null;
  }

  async hasCancelButton(): Promise<boolean> {
    return (await this.cancelButton()) !== null;
  }

  async hasOkButton(): Promise<boolean> {
    return (await this.okButton()) !== null;
  }

  async getCancelAriaLabel(): Promise<string | null> {
    const btn = await this.locatorFor(CANCEL_BUTTON)();
    return btn.getAttribute('aria-label');
  }

  async getOkAriaLabel(): Promise<string | null> {
    const btn = await this.locatorFor(OK_BUTTON)();
    return btn.getAttribute('aria-label');
  }

  async hasFocusTrapAnchors(): Promise<boolean> {
    return (await this.focusTrapAnchors()).length === 2;
  }

  async isCancelInitialFocus(): Promise<boolean> {
    const btn = await this.locatorFor(CANCEL_BUTTON)();
    return (await btn.getAttribute('cdkFocusInitial')) !== null;
  }

  async isFallbackInitialFocus(): Promise<boolean> {
    const fallback = await this.locatorFor(FOCUS_FALLBACK)();
    return (await fallback.getAttribute('cdkFocusInitial')) !== null;
  }

  async isFallbackFocused(): Promise<boolean> {
    const fallback = await this.focusFallback();
    return (await fallback?.isFocused()) ?? false;
  }

  async isCancelFocused(): Promise<boolean> {
    const btn = await this.cancelButton();
    return (await btn?.isFocused()) ?? false;
  }

  async isOkFocused(): Promise<boolean> {
    const btn = await this.okButton();
    return (await btn?.isFocused()) ?? false;
  }

  async focusStartTrapAnchor(): Promise<void> {
    const startAnchor = await this.locatorFor(FOCUS_TRAP_ANCHOR)();
    await startAnchor.focus();
  }

  async focusEndTrapAnchor(): Promise<void> {
    const anchors = await this.focusTrapAnchors();
    const endAnchor = anchors.length >= 2 ? anchors.at(-1) : undefined;
    if (!endAnchor) {
      throw new Error('End focus trap anchor is not present in the dialog');
    }
    await endAnchor.focus();
  }

  async clickCancel(): Promise<void> {
    const btn = await this.cancelButton();
    if (btn) {
      await btn.click();
    }
  }

  async clickOk(): Promise<void> {
    const btn = await this.okButton();
    if (btn) {
      await btn.click();
    }
  }
}

export {BraAlertDialogComponentHarness as BraAlertDialogHarness};
