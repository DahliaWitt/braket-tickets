import {ComponentHarness, type TestKey} from '@angular/cdk/testing';
import {waitForHarnessCondition} from '@/testing/harness-wait';

export class ZardTabListHarness extends ComponentHarness {
  static hostSelector = '[role="tablist"]';

  protected readonly getList = () => this.host();
  readonly getTabs = this.locatorForAll('button[role="tab"]');

  async pressKey(key: TestKey, fromIndex?: number): Promise<void> {
    const tab =
      fromIndex === undefined
        ? await this.locatorFor('[role="tab"][aria-selected="true"]')()
        : (await this.getTabs())[fromIndex];
    await tab.focus();
    await tab.sendKeys(key);
  }

  async getFocusedTabIndex(): Promise<number> {
    const tabs = await this.getTabs();
    const focused = await Promise.all(tabs.map((tab) => tab.isFocused()));
    return focused.indexOf(true);
  }

  async getTabStopCount(): Promise<number> {
    const tabs = await this.locatorForAll('button[role="tab"]:enabled')();
    const controls = [await this.getList(), ...tabs];
    const indices = await Promise.all(
      controls.map((control) => control.getProperty<number>('tabIndex')),
    );
    return indices.filter((index) => index >= 0).length;
  }

  async getTabLabels(): Promise<string[]> {
    const tabs = await this.getTabs();
    return Promise.all(tabs.map((t) => t.text()));
  }

  async getSelectedTabIndices(): Promise<number[]> {
    const tabs = await this.getTabs();
    const selected = await Promise.all(
      tabs.map((tab) => tab.getAttribute('aria-selected')),
    );
    return selected.flatMap((value, index) =>
      value === 'true' ? [index] : [],
    );
  }

  async selectTab(index: number): Promise<void> {
    const tabs = await this.getTabs();
    if (index < tabs.length) {
      await tabs[index].click();
      await waitForHarnessCondition(
        async () =>
          (await tabs[index].getAttribute('aria-selected')) === 'true',
        {description: `tab ${index} selection`},
      );
    }
  }
}

export class ZardTabGroupHarness extends ZardTabListHarness {
  static override hostSelector = 'z-tab-group';
  protected override readonly getList = this.locatorFor('[role="tablist"]');

  readonly getPanels = this.locatorForAll('[role="tabpanel"]');

  async getVisiblePanelTexts(): Promise<string[]> {
    const visible = await this.locatorForAll(
      '[role="tabpanel"]:not([hidden])',
    )();
    return Promise.all(visible.map((panel) => panel.text()));
  }
}
