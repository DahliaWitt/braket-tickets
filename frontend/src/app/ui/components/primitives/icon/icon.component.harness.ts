import {ComponentHarness} from '@angular/cdk/testing';

export class ZardIconComponentHarness extends ComponentHarness {
  static hostSelector = 'z-icon, [z-icon]';

  private readonly svg = this.locatorFor('svg');

  async getIconName(): Promise<string | null> {
    const host = await this.host();
    return host.getAttribute('zType');
  }

  /** Consumer classes style the host; the svg only fills it. */
  async hasClass(className: string): Promise<boolean> {
    return (await this.host()).hasClass(className);
  }

  async getSvgClassName(): Promise<string | null> {
    return (await this.svg()).getAttribute('class');
  }

  async getSvgStrokeWidth(): Promise<string | null> {
    return (await this.svg()).getAttribute('stroke-width');
  }
}
