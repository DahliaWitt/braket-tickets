import {ComponentHarness} from '@angular/cdk/testing';

export class FooterHarness extends ComponentHarness {
  static hostSelector = 'app-footer';

  private readonly getFooterElement = this.locatorFor('footer');
  private readonly getNavElement = this.locatorFor('nav');
  private readonly getFeedbackButton = this.locatorFor(
    'nav button[type="button"]',
  );
  private readonly getAboutLink = this.locatorForOptional(
    'a[routerLink="/about"]',
  );

  async clickFeedback(): Promise<void> {
    const button = await this.getFeedbackButton();
    await button.click();
  }

  async hasFooterLandmark(): Promise<boolean> {
    const nav = await this.getNavElement();
    const ariaLabel = await nav.getAttribute('aria-label');
    return ariaLabel === 'Footer';
  }

  async getAboutHref(): Promise<string | null> {
    const link = await this.getAboutLink();
    return link ? link.getAttribute('href') : null;
  }

  async getFooterText(): Promise<string> {
    const footer = await this.getFooterElement();
    return footer.text();
  }
}
