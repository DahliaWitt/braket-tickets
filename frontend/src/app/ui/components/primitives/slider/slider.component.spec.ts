import {TestKey} from '@angular/cdk/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {type ComponentFixture, TestBed} from '@angular/core/testing';

import {ZardSliderComponent} from './slider.component';
import {ZardSliderHarness} from './slider.component.harness';

describe('ZardSliderComponent', () => {
  let fixture: ComponentFixture<ZardSliderComponent>;
  let slider: ZardSliderHarness;
  let emitted: number[];

  beforeEach(async () => {
    fixture = TestBed.createComponent(ZardSliderComponent);
    fixture.componentRef.setInput('zMin', 5);
    fixture.componentRef.setInput('zMax', 50);
    fixture.componentRef.setInput('zValue', 48);
    emitted = [];
    fixture.componentInstance.zSlideIndexChange.subscribe((value) =>
      emitted.push(value),
    );
    slider = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      ZardSliderHarness,
    );
  });

  it('emits each picked value, stops at the bounds and announces it', async () => {
    fixture.componentRef.setInput('zValueText', (value: number) => `$${value}`);

    await slider.pressKey(TestKey.RIGHT_ARROW);
    await slider.pressKey(TestKey.RIGHT_ARROW);
    await slider.pressKey(TestKey.RIGHT_ARROW);
    expect(emitted).toEqual([49, 50]);
    expect(await slider.getValueText()).toBe('$50');

    await slider.pressKey(TestKey.HOME);
    expect(emitted).toEqual([49, 50, 5]);
  });

  it('follows a new value from the parent', async () => {
    fixture.componentRef.setInput('zValue', 20);

    expect(await slider.getValue()).toBe(20);
    expect(emitted).toEqual([]);
  });

  it('ignores input while disabled', async () => {
    fixture.componentRef.setInput('zDisabled', true);

    await slider.pressKey(TestKey.RIGHT_ARROW);

    expect(await slider.isDisabled()).toBe(true);
    expect(emitted).toEqual([]);
  });
});
