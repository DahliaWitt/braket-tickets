import {ComponentHarness} from '@angular/cdk/testing';

export class HeaderHarness extends ComponentHarness {
  static hostSelector = 'app-header';

  private readonly getSkipLinkEl = this.locatorForOptional(
    'a[href="#main-content"]',
  );
  private readonly getMobileNavEl = this.locatorForOptional('nav.mobile-menu');
  private readonly getMenuToggleBtnEl = this.locatorForOptional(
    '[data-testid="mobile-menu-toggle"]',
  );

  async getSkipLinkText(): Promise<string | null> {
    const link = await this.getSkipLinkEl();
    return link ? link.text() : null;
  }

  async clickSkipLink(): Promise<void> {
    const link = await this.getSkipLinkEl();
    if (!link) throw new Error('Skip link not found');
    await link.click();
  }

  async getMobileNavTabindex(): Promise<string | null> {
    const nav = await this.getMobileNavEl();
    return nav ? nav.getAttribute('tabindex') : null;
  }

  async isMobileNavInert(): Promise<boolean> {
    const nav = await this.getMobileNavEl();
    if (!nav) return false;
    return (await nav.getAttribute('inert')) !== null;
  }

  async focusMenuToggle(): Promise<void> {
    const btn = await this.getMenuToggleBtnEl();
    if (!btn) throw new Error('Mobile menu toggle button not found');
    await btn.focus();
  }

  async isMenuToggleFocused(): Promise<boolean> {
    const btn = await this.getMenuToggleBtnEl();
    if (!btn) return false;
    return btn.isFocused();
  }
}
