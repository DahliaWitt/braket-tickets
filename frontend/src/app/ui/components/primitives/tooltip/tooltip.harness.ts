import {ComponentHarness} from '@angular/cdk/testing';

/**
 * Harness for a `[zTooltip]` trigger button. The input is usually a property
 * binding, which leaves no attribute in the DOM to select on, so pick the
 * button with a `HarnessPredicate` when the page has several.
 */
export class ZardTooltipTriggerHarness extends ComponentHarness {
  static hostSelector = 'button';

  private readonly tooltip =
    this.documentRootLocatorFactory().locatorForOptional('[role="tooltip"]');

  async hover(): Promise<void> {
    // Not `host.hover()`: its synthetic events carry no pointer type, and the
    // tooltip only opens for a mouse or pen.
    await (
      await this.host()
    ).dispatchEvent('pointerenter', {
      pointerType: 'mouse',
    });
  }

  async mouseAway(): Promise<void> {
    await (
      await this.host()
    ).dispatchEvent('pointerleave', {
      pointerType: 'mouse',
    });
  }

  /** Text of the open tooltip, or null when none is open. */
  async getTooltipText(): Promise<string | null> {
    return (await this.tooltip())?.text() ?? null;
  }

  /** Whether the trigger is described by the open tooltip. */
  async isDescribedByTooltip(): Promise<boolean> {
    const describedBy = await (
      await this.host()
    ).getAttribute('aria-describedby');
    const id = await (await this.tooltip())?.getAttribute('id');
    return !!id && describedBy === id;
  }
}
