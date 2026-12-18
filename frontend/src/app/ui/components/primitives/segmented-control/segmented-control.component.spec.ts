import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {ChangeDetectionStrategy, Component, signal} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {form, FormField} from '@angular/forms/signals';

import {
  BraSegmentedControlComponent,
  type BraSegmentedOption,
} from './segmented-control.component';
import {BraSegmentedControlHarness} from './segmented-control.component.harness';

type PriceMode = 'fixed' | 'range';

const PRICE_OPTIONS: readonly BraSegmentedOption<PriceMode>[] = [
  {value: 'fixed', label: 'one price'},
  {value: 'range', label: 'buyer picks the amount'},
];

@Component({
  template: `
    <bra-segmented-control
      ariaLabel="pricing"
      fullWidth
      [options]="options()"
      [disabled]="disabled()"
      [(value)]="mode"
    />
  `,
  imports: [BraSegmentedControlComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class TwoWayHostComponent {
  readonly mode = signal<PriceMode | null>('fixed');
  readonly disabled = signal(false);
  readonly options =
    signal<readonly BraSegmentedOption<PriceMode>[]>(PRICE_OPTIONS);
}

@Component({
  template: `
    <bra-segmented-control
      ariaLabel="size"
      [options]="options"
      [value]="size()"
      (valueChange)="changes.push($event); size.set($event)"
    />
  `,
  imports: [BraSegmentedControlComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class OneWayHostComponent {
  readonly options: readonly BraSegmentedOption[] = [
    {value: 's', label: 'small', testId: 'size-s'},
    {value: 'm', label: 'medium', disabled: true},
    {value: 'l', label: 'large'},
  ];
  readonly size = signal<string | null>(null);
  readonly changes: (string | null)[] = [];
}

@Component({
  template: `
    <bra-segmented-control
      ariaLabel="pricing"
      [options]="options"
      [formField]="f.mode"
    />
  `,
  imports: [BraSegmentedControlComponent, FormField],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class SignalFormHostComponent {
  readonly options = PRICE_OPTIONS;
  readonly model = signal<{mode: PriceMode | null}>({mode: 'range'});
  readonly f = form(this.model);
}

async function setup<T>(host: new () => T) {
  TestBed.configureTestingModule({imports: [host]});
  const fixture = TestBed.createComponent(host);
  await fixture.whenStable();
  const loader = TestbedHarnessEnvironment.loader(fixture);
  const control = await loader.getHarness(BraSegmentedControlHarness);
  return {fixture, host: fixture.componentInstance, control};
}

describe('BraSegmentedControlComponent', () => {
  it('exposes radio-group semantics', async () => {
    const {control} = await setup(TwoWayHostComponent);

    expect(await control.getRole()).toBe('radiogroup');
    expect(await control.getLabels()).toEqual([
      'one price',
      'buyer picks the amount',
    ]);
    expect(await control.getSelectedLabel()).toBe('one price');
  });

  it('writes clicks back through [(value)]', async () => {
    const {control, host} = await setup(TwoWayHostComponent);

    await control.select('buyer picks the amount');

    expect(host.mode()).toBe('range');
    expect(await control.isOptionChecked('one price')).toBe(false);
  });

  it('reflects value changes from the parent', async () => {
    const {control, host, fixture} = await setup(TwoWayHostComponent);

    host.mode.set('range');
    await fixture.whenStable();

    expect(await control.getSelectedValue()).toBe('range');
  });

  it('keeps one tab stop on the checked option', async () => {
    const {control} = await setup(TwoWayHostComponent);
    expect(await control.getTabStopLabels()).toEqual(['one price']);
  });

  it('moves selection and focus with arrow keys, wrapping at the ends', async () => {
    const {control, host} = await setup(TwoWayHostComponent);

    await control.pressKeyOn('one price', 'ArrowRight');
    expect(host.mode()).toBe('range');
    expect(await control.getFocusedLabel()).toBe('buyer picks the amount');

    await control.pressKeyOn('buyer picks the amount', 'ArrowDown');
    expect(host.mode()).toBe('fixed');

    await control.pressKeyOn('one price', 'ArrowLeft');
    expect(host.mode()).toBe('range');
  });

  it('ignores clicks when the whole control is disabled', async () => {
    const {control, host, fixture} = await setup(TwoWayHostComponent);
    host.disabled.set(true);
    await fixture.whenStable();

    expect(await control.isOptionDisabled('buyer picks the amount')).toBe(true);
    await control.select('buyer picks the amount');
    expect(host.mode()).toBe('fixed');
  });

  it('emits valueChange for one-way bindings', async () => {
    const {control, host} = await setup(OneWayHostComponent);

    await control.select('large');

    expect(host.changes).toEqual(['l']);
    expect(await control.getSelectedLabel()).toBe('large');
  });

  it('puts the first enabled option in the tab order when nothing is selected', async () => {
    const {control} = await setup(OneWayHostComponent);

    expect(await control.getSelectedLabel()).toBeNull();
    expect(await control.getTabStopLabels()).toEqual(['small']);
  });

  it('skips disabled options during keyboard navigation and supports Home/End', async () => {
    const {control, host} = await setup(OneWayHostComponent);

    await control.pressKeyOn('small', 'ArrowRight');
    expect(host.size()).toBe('l');

    await control.pressKeyOn('large', 'Home');
    expect(host.size()).toBe('s');

    await control.pressKeyOn('small', 'End');
    expect(host.size()).toBe('l');
  });

  it('works as a Signal Forms control', async () => {
    const {control, host, fixture} = await setup(SignalFormHostComponent);

    expect(await control.getSelectedValue()).toBe('range');
    expect(host.f.mode().touched()).toBe(false);

    host.f.mode().focusBoundControl();
    await fixture.whenStable();
    expect(await control.getFocusedLabel()).toBe('buyer picks the amount');

    // Moving focus between segments inside the group must not mark touched.
    await control.pressKeyOn('buyer picks the amount', 'ArrowLeft');
    expect(host.model().mode).toBe('fixed');
    expect(await control.getFocusedLabel()).toBe('one price');
    expect(host.f.mode().touched()).toBe(false);

    // Leaving the group marks the bound Signal Form field touched.
    const radiogroup = (fixture.nativeElement as HTMLElement).querySelector(
      '[role="radiogroup"]',
    );
    radiogroup?.dispatchEvent(
      new FocusEvent('focusout', {bubbles: true, relatedTarget: null}),
    );
    await fixture.whenStable();
    expect(host.f.mode().touched()).toBe(true);
  });
});
