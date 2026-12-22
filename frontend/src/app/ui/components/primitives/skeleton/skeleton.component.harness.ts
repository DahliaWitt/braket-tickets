import {ComponentHarness} from '@angular/cdk/testing';

export class ZardSkeletonComponentHarness extends ComponentHarness {
  static hostSelector = 'z-skeleton';

  /** The host is the skeleton; it renders no child elements. */
  async hasInnerElement(): Promise<boolean> {
    return (await this.locatorForOptional('*')()) !== null;
  }

  async isVisible(): Promise<boolean> {
    const host = await this.host();
    const display = await host.getCssValue('display');
    return display !== 'none';
  }

  async getClassName(): Promise<string | null> {
    return (await this.host()).getAttribute('class');
  }

  async getRole(): Promise<string | null> {
    return (await this.host()).getAttribute('role');
  }

  async getAriaHidden(): Promise<string | null> {
    return (await this.host()).getAttribute('aria-hidden');
  }

  async getWidth(): Promise<string | null> {
    return (await this.host()).getCssValue('width');
  }

  async getWidthStyle(): Promise<string> {
    return (await this.host()).getCssValue('width');
  }

  async getHeight(): Promise<string | null> {
    return (await this.host()).getCssValue('height');
  }

  async getHeightStyle(): Promise<string> {
    return (await this.host()).getCssValue('height');
  }

  async hasClass(className: string): Promise<boolean> {
    return (await this.host()).hasClass(className);
  }

  async getAnimation(): Promise<'pulse' | 'shimmer'> {
    const host = await this.host();
    if (await host.hasClass('animate-shimmer')) return 'shimmer';
    return 'pulse';
  }
}
