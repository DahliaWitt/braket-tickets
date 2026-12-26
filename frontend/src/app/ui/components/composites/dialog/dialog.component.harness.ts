import {ComponentHarness, type TestElement} from '@angular/cdk/testing';
import {waitForHarnessCondition} from '@/testing/harness-wait';

const FOCUS_TRAP_ANCHOR = '.cdk-focus-trap-anchor';
const FOCUS_FALLBACK = '[data-testid="z-focus-fallback"]';
const CANCEL_BUTTON = '[data-testid="z-cancel-button"]';
const OK_BUTTON = '[data-testid="z-ok-button"]';

export class BraDialogHarness extends ComponentHarness {
  static hostSelector = 'bra-dialog';

  private readonly title = this.locatorForOptional('[data-testid="z-title"]');
  private readonly description = this.locatorForOptional(
    '[data-testid="z-description"]',
  );
  private readonly content = this.locatorForOptional(
    '[data-testid="z-content"]',
  );
  private readonly closeHeaderButton = this.locatorForOptional(
    '[data-testid="z-close-header-button"]',
  );
  private readonly focusTrapAnchors = this.locatorForAll(FOCUS_TRAP_ANCHOR);
  private readonly focusFallback = this.locatorForOptional(FOCUS_FALLBACK);
  private readonly cancelButton = this.locatorForOptional(CANCEL_BUTTON);
  private readonly okButton = this.locatorForOptional(OK_BUTTON);

  async getRole(): Promise<string | null> {
    return (await this.host()).getAttribute('role');
  }

  /** `default` (centered) or `sheet` (bottom sheet on phones). */
  async getVariant(): Promise<string | null> {
    return (await this.host()).getAttribute('data-variant');
  }

  /** The sheet variant anchors to the bottom edge below the `sm` breakpoint. */
  async isBottomAnchoredOnPhones(): Promise<boolean> {
    const tokens = await this.getHostClassTokens();
    return (
      tokens.includes('bottom-0') &&
      tokens.includes('inset-x-0') &&
      !tokens.includes('top-[50%]')
    );
  }

  private async getHostClassTokens(): Promise<string[]> {
    const className = (await (await this.host()).getAttribute('class')) ?? '';
    return className.split(/\s+/);
  }

  /** The dialog panel must never grow past the viewport. */
  async hasViewportMaxHeight(): Promise<boolean> {
    const tokens = await this.getHostClassTokens();
    if ((await this.getVariant()) === 'sheet') {
      return (
        tokens.includes('max-h-[85dvh]') &&
        tokens.includes('sm:max-h-[calc(100dvh-2rem)]')
      );
    }
    return tokens.includes('max-h-[calc(100dvh-2rem)]');
  }

  /** The body region scrolls while header/footer stay visible. */
  async hasScrollableBody(): Promise<boolean> {
    const body = await this.focusFallback();
    const className = (await body?.getAttribute('class')) ?? '';
    return className.split(/\s+/).includes('overflow-y-auto');
  }

  async getAriaLabelledBy(): Promise<string | null> {
    return (await this.host()).getAttribute('aria-labelledby');
  }

  async getAriaDescribedBy(): Promise<string | null> {
    return (await this.host()).getAttribute('aria-describedby');
  }

  async getTitleText(): Promise<string | null> {
    const el = await this.title();
    return el ? (await el.text()).trim() : null;
  }

  async getDescriptionText(): Promise<string | null> {
    const el = await this.description();
    return el ? (await el.text()).trim() : null;
  }

  async getContentText(): Promise<string | null> {
    const el = await this.content();
    return el ? (await el.text()).trim() : null;
  }

  async getCancelText(): Promise<string | null> {
    const btn = await this.cancelButton();
    return btn ? (await btn.text()).trim() : null;
  }

  async getOkText(): Promise<string | null> {
    const btn = await this.okButton();
    return btn ? (await btn.text()).trim() : null;
  }

  async isOkDisabled(): Promise<boolean> {
    const btn = await this.okButton();
    if (!btn) return false;
    return (await btn.getAttribute('disabled')) !== null;
  }

  async hasCloseHeaderButton(): Promise<boolean> {
    return (await this.closeHeaderButton()) !== null;
  }

  async hasCancelButton(): Promise<boolean> {
    return (await this.cancelButton()) !== null;
  }

  async hasOkButton(): Promise<boolean> {
    return (await this.okButton()) !== null;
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

  async isHeaderCloseFocused(): Promise<boolean> {
    const btn = await this.closeHeaderButton();
    return (await btn?.isFocused()) ?? false;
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

  async clickHeaderClose(): Promise<void> {
    const btn = await this.closeHeaderButton();
    if (!btn) {
      throw new Error(
        'Close button [data-testid="z-close-header-button"] is not present in the dialog',
      );
    }
    await btn.click();
  }

  async clickCancel(): Promise<void> {
    const btn = await this.waitForFooterButton(
      this.cancelButton,
      'Cancel button [data-testid="z-cancel-button"]',
    );
    await btn.click();
  }

  async clickOk(): Promise<void> {
    const btn = await this.waitForFooterButton(
      this.okButton,
      'OK button [data-testid="z-ok-button"]',
    );
    await btn.click();
  }

  /**
   * The dialog host is attached before its footer renders, and zoneless
   * locators do not retry, so a click right after opening has to wait.
   */
  private async waitForFooterButton(
    locate: () => Promise<TestElement | null>,
    name: string,
  ): Promise<TestElement> {
    let button: TestElement | null = null;
    await waitForHarnessCondition(
      async () => {
        button = await locate();
        return button !== null;
      },
      {description: `${name} to be present in the dialog`},
    );
    if (!button) {
      throw new Error(`${name} is not present in the dialog`);
    }
    return button;
  }
}
