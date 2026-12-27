import {ComponentHarness} from '@angular/cdk/testing';

export class ConfirmationStateHarness extends ComponentHarness {
  static hostSelector = 'app-confirmation-state';

  private readonly iconCircle = this.locatorFor(
    '[data-testid="confirmation-icon-circle"]',
  );
  private readonly busyRegion = this.locatorForOptional('[aria-busy="true"]');
  private readonly icon = this.locatorForOptional(
    '[data-testid="confirmation-icon"]',
  );
  private readonly spinner = this.locatorForOptional(
    '[data-testid="confirmation-spinner"]',
  );
  private readonly heading = this.locatorFor('h2');
  private readonly description = this.locatorForOptional('p');

  async getHeadingText(): Promise<string> {
    return (await this.heading()).text();
  }

  async getDescriptionText(): Promise<string | null> {
    const desc = await this.description();
    return desc ? desc.text() : null;
  }

  async getIconCircleId(): Promise<string | null> {
    return (await this.iconCircle()).getAttribute('id');
  }

  async getDescriptionId(): Promise<string | null> {
    const desc = await this.description();
    return desc ? desc.getAttribute('id') : null;
  }

  async hasIcon(): Promise<boolean> {
    return (await this.icon()) !== null;
  }

  async hasSpinner(): Promise<boolean> {
    return (await this.spinner()) !== null;
  }

  async isBusy(): Promise<boolean> {
    return (await this.busyRegion()) !== null;
  }

  async getActionBtn() {
    return this.locatorForOptional('.action-btn')();
  }
}
