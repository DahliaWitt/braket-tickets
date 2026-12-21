import {TestKey} from '@angular/cdk/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {Component, signal, type Type} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {ZardTabGroupComponent, ZardTabComponent} from './tabs.component';
import {ZardTabGroupHarness} from './tabs.harness';

@Component({
  imports: [ZardTabGroupComponent, ZardTabComponent],
  template: `
    <z-tab-group (focusin)="recordFocus($event)">
      <z-tab label="First">Content 1</z-tab>
      <z-tab label="Second">Content 2</z-tab>
      <z-tab label="Third">Content 3</z-tab>
    </z-tab-group>
  `,
})
class TestHost {
  selectedAtFocus = false;

  // Capture the state before the harness waits for Angular to settle.
  recordFocus(event: FocusEvent): void {
    const tab = event.target;
    this.selectedAtFocus =
      tab instanceof HTMLButtonElement &&
      tab.tabIndex === 0 &&
      tab.getAttribute('aria-selected') === 'true';
  }
}

@Component({
  imports: [ZardTabGroupComponent, ZardTabComponent],
  template: `
    <z-tab-group zStyle="pill" [(activeIndex)]="activeIndex">
      @for (label of labels(); track label) {
        <z-tab [label]="label">{{ label }}</z-tab>
      }
    </z-tab-group>
  `,
})
class DynamicHost {
  readonly activeIndex = signal(1);
  readonly labels = signal(['First', 'Second', 'Third']);
}

async function setup<T>(component: Type<T>) {
  const fixture = TestBed.createComponent(component);
  const harness =
    await TestbedHarnessEnvironment.loader(fixture).getHarness(
      ZardTabGroupHarness,
    );
  return {harness, host: fixture.componentInstance};
}

describe('ZardTabGroupComponent', () => {
  it('links each tab to its panel and shows only the selected one', async () => {
    const {harness} = await setup(TestHost);
    const tabs = await harness.getTabs();
    const panels = await harness.getPanels();
    expect(await harness.getTabLabels()).toEqual(['First', 'Second', 'Third']);
    expect(panels).toHaveLength(3);
    for (const [i, tab] of tabs.entries()) {
      expect(await tab.getAttribute('aria-controls')).toBe(
        await panels[i].getProperty<string>('id'),
      );
      expect(await panels[i].getAttribute('aria-labelledby')).toBe(
        await tab.getProperty<string>('id'),
      );
    }
    expect(await harness.getSelectedTabIndices()).toEqual([0]);
    expect(await harness.getVisiblePanelTexts()).toEqual(['Content 1']);
    await harness.selectTab(2);
    expect(await harness.getVisiblePanelTexts()).toEqual(['Content 3']);
    expect(await harness.getTabStopCount()).toBe(1);
  });

  it('moves focus and selection together and wraps at both ends', async () => {
    const {host, harness} = await setup(TestHost);
    for (const [key, index] of [
      [TestKey.RIGHT_ARROW, 1],
      [TestKey.END, 2],
      [TestKey.RIGHT_ARROW, 0],
      [TestKey.LEFT_ARROW, 2],
      [TestKey.LEFT_ARROW, 1],
      [TestKey.HOME, 0],
    ] as const) {
      await harness.pressKey(key);
      expect(host.selectedAtFocus).toBe(true);
      expect(await harness.getFocusedTabIndex()).toBe(index);
      expect(await harness.getSelectedTabIndices()).toEqual([index]);
    }
  });

  it('activates a tab that already has focus after a canceled click', async () => {
    const {harness} = await setup(TestHost);
    await harness.pressKey(TestKey.END, 2);
    expect(await harness.getVisiblePanelTexts()).toEqual(['Content 3']);
  });

  it('keeps the selected panel and updates the bound index as tabs move', async () => {
    const {harness, host} = await setup(DynamicHost);
    expect(await harness.getVisiblePanelTexts()).toEqual(['Second']);
    const [, second] = await harness.getTabs();
    const panelId = await second.getAttribute('aria-controls');

    host.labels.set(['Third', 'First', 'Second']);
    expect(await harness.getSelectedTabIndices()).toEqual([2]);
    const moved = (await harness.getTabs())[2];
    expect(await moved.getAttribute('aria-controls')).toBe(panelId);
    expect(host.activeIndex()).toBe(2);

    host.labels.set(['First', 'Second']);
    expect(await harness.getVisiblePanelTexts()).toEqual(['Second']);
    expect(host.activeIndex()).toBe(1);
    await harness.selectTab(0);
    expect(host.activeIndex()).toBe(0);
  });
});
