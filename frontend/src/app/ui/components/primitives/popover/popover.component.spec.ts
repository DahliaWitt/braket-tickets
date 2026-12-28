import type {HarnessLoader} from '@angular/cdk/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {ChangeDetectionStrategy, Component} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {BrnPopoverImports} from '@spartan-ng/brain/popover';

import {ZardPopoverComponent} from './popover.component';
import {
  PopoverContentHarness,
  PopoverTriggerHarness,
} from './popover.component.harness';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BrnPopoverImports, ZardPopoverComponent],
  template: `
    <span brnPopover [role]="null">
      <button type="button" brnPopoverTrigger>Open</button>
      <z-popover *brnPopoverContent aria-label="Details">
        Popover content
      </z-popover>
    </span>
  `,
})
class TestHostComponent {}

describe('ZardPopoverComponent', () => {
  let trigger: PopoverTriggerHarness;
  let documentLoader: HarnessLoader;

  beforeEach(async () => {
    const fixture = TestBed.createComponent(TestHostComponent);
    trigger = await TestbedHarnessEnvironment.loader(fixture).getHarness(
      PopoverTriggerHarness,
    );
    documentLoader = TestbedHarnessEnvironment.documentRootLoader(fixture);
  });

  it('opens a named dialog that stays open for clicks inside it and closes on Escape', async () => {
    await trigger.click();
    const panel = await documentLoader.getHarness(PopoverContentHarness);
    expect(await panel.getText()).toBe('Popover content');
    expect(await panel.getAccessibleName()).toBe('Details');

    await panel.click();
    expect(await trigger.isOpen()).toBe(true);

    await trigger.pressEscape();
    expect(await trigger.isOpen()).toBe(false);
    expect(
      await documentLoader.getHarnessOrNull(PopoverContentHarness),
    ).toBeNull();
  });
});
