import {ComponentHarness, type TestKey} from '@angular/cdk/testing';

export class ZardSliderHarness extends ComponentHarness {
  static hostSelector = 'z-slider';

  private readonly thumb = this.locatorFor('[role="slider"]');

  async getValue(): Promise<number> {
    return Number(await (await this.thumb()).getAttribute('aria-valuenow'));
  }

  async getMax(): Promise<number> {
    return Number(await (await this.thumb()).getAttribute('aria-valuemax'));
  }

  async getMin(): Promise<number> {
    return Number(await (await this.thumb()).getAttribute('aria-valuemin'));
  }

  async getValueText(): Promise<string | null> {
    return (await this.thumb()).getAttribute('aria-valuetext');
  }

  async getAccessibleName(): Promise<string | null> {
    return (await this.thumb()).getAttribute('aria-label');
  }

  async isDisabled(): Promise<boolean> {
    const disabled = await (await this.thumb()).getAttribute('aria-disabled');
    return disabled === 'true';
  }

  async pressKey(key: TestKey): Promise<void> {
    await (await this.thumb()).sendKeys(key);
  }
}
