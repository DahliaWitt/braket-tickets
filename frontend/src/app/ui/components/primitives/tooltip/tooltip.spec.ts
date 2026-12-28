import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {ChangeDetectionStrategy, Component} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {vi} from 'vitest';

import {ZardTooltipDirective} from './tooltip';
import {ZardTooltipTriggerHarness} from './tooltip.harness';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ZardTooltipDirective],
  template: `<button type="button" zTooltip="Helpful details">Trigger</button>`,
})
class TestHostComponent {}

describe('ZardTooltipDirective', () => {
  it('describes its trigger with the tooltip while hovered', async () => {
    const fixture = TestBed.createComponent(TestHostComponent);
    const trigger = await TestbedHarnessEnvironment.loader(fixture).getHarness(
      ZardTooltipTriggerHarness,
    );
    expect(await trigger.getTooltipText()).toBeNull();

    await trigger.hover();
    await vi.waitFor(async () =>
      expect(await trigger.getTooltipText()).toBe('Helpful details'),
    );
    expect(await trigger.isDescribedByTooltip()).toBe(true);

    await trigger.mouseAway();
    await vi.waitFor(async () =>
      expect(await trigger.getTooltipText()).toBeNull(),
    );
  });
});
