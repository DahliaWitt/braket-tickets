import {
  ComponentHarness,
  type TestElement,
  TestKey,
} from '@angular/cdk/testing';
import {waitForHarnessCondition} from '@/testing/harness-wait';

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
  private readonly body = this.locatorFor('[data-testid="z-body"]');
  private readonly cancelButton = this.locatorForOptional(
    '[data-testid="z-cancel-button"]',
  );
  private readonly okButton = this.locatorForOptional(
    '[data-testid="z-ok-button"]',
  );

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
    const className = (await (await this.body()).getAttribute('class')) ?? '';
    return className.split(/\s+/).includes('overflow-y-auto');
  }

  /** Whether everything behind the dialog is hidden from assistive technology. */
  async isPageHidden(): Promise<boolean> {
    const hidden = await this.documentRootLocatorFactory().locatorForOptional(
      'body > [aria-hidden="true"]',
    )();
    return hidden !== null;
  }

  /** Text of the element that `aria-labelledby` points to. */
  async getLabelText(): Promise<string | null> {
    return this.getReferencedText('aria-labelledby');
  }

  /** Text of the element that `aria-describedby` points to. */
  async getDescribedByText(): Promise<string | null> {
    return this.getReferencedText('aria-describedby');
  }

  private async getReferencedText(attribute: string): Promise<string | null> {
    const id = await (await this.host()).getAttribute(attribute);
    if (!id) return null;
    const element = await this.locatorForOptional(`[id="${id}"]`)();
    return element ? (await element.text()).trim() : null;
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

  async hasCloseHeaderButton(): Promise<boolean> {
    return (await this.closeHeaderButton()) !== null;
  }

  async hasCancelButton(): Promise<boolean> {
    return (await this.cancelButton()) !== null;
  }

  async hasOkButton(): Promise<boolean> {
    return (await this.okButton()) !== null;
  }

  /** CDK focuses the dialog itself when it holds nothing tabbable. */
  async isDialogFocused(): Promise<boolean> {
    return (await this.host()).isFocused();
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

  /** Stands in for Shift+Tab off the first control. */
  async focusStartTrapAnchor(): Promise<void> {
    await this.focusTrapAnchor(0);
  }

  /** Stands in for Tab off the last control. */
  async focusEndTrapAnchor(): Promise<void> {
    await this.focusTrapAnchor(1);
  }

  /** CDK puts the anchors beside the dialog, so this reads the topmost pair. */
  private async focusTrapAnchor(index: 0 | 1): Promise<void> {
    const anchors = await this.documentRootLocatorFactory().locatorForAll(
      '.cdk-focus-trap-anchor',
    )();
    const anchor = anchors.slice(-2)[index];
    if (!anchor) {
      throw new Error('Focus trap anchor is not present beside the dialog');
    }
    await anchor.focus();
  }

  async pressEscape(): Promise<void> {
    await (await this.host()).sendKeys(TestKey.ESCAPE);
  }

  async clickBackdrop(): Promise<void> {
    const backdrops = await this.documentRootLocatorFactory().locatorForAll(
      '.cdk-overlay-backdrop',
    )();
    const backdrop = backdrops.at(-1);
    if (!backdrop) throw new Error('Dialog backdrop is not present');
    await backdrop.click();
  }

  /** Clicks a button in the projected content. */
  async clickButton(text: string): Promise<void> {
    for (const button of await this.locatorForAll('button')()) {
      if ((await button.text()).trim() === text) return button.click();
    }
    throw new Error(`Button "${text}" is not present in the dialog`);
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
