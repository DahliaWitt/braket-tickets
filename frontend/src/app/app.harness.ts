import {ComponentHarness} from '@angular/cdk/testing';
import {BraToastHarness} from '@ui/components/composites/toast/toast.component.harness';

export class AppHarness extends ComponentHarness {
  static hostSelector = 'app-root';

  private readonly initialRouteShell = this.locatorForOptional(
    '[data-testid="initial-route-shell"]',
  );
  private readonly toast = this.locatorForOptional(BraToastHarness);

  async isInitialRouteShellVisible(): Promise<boolean> {
    return (await this.initialRouteShell()) !== null;
  }

  /** False until the deferred toast host loads, and for good if its chunk fails. */
  async isToastHostRendered(): Promise<boolean> {
    return (await this.toast()) !== null;
  }
}
