import {ComponentHarness} from '@angular/cdk/testing';
import {ZardInputHarness} from '@ui/components/primitives/input/input.harness';

export class BraPasswordFieldHarness extends ComponentHarness {
  static hostSelector = 'bra-password-field';

  readonly getInput = this.locatorFor(ZardInputHarness);
  private readonly toggle = this.locatorFor('button[aria-controls]');

  async toggleVisibility(): Promise<void> {
    await (await this.toggle()).click();
  }

  async isMasked(): Promise<boolean> {
    return (await (await this.getInput()).getAttribute('type')) === 'password';
  }

  async getDescribedError(): Promise<string | null> {
    const id = await (await this.getInput()).getAriaDescribedBy();
    if (!id) return null;
    const error = await this.locatorForOptional(`[id="${id}"]`)();
    return error ? error.text() : null;
  }
}
