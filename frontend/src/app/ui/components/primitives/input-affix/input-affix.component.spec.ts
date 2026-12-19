import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {ChangeDetectionStrategy, Component} from '@angular/core';
import {TestBed} from '@angular/core/testing';

import {ZardInputDirective} from '@ui/components/primitives/input/input.directive';
import {BraInputAffixComponent} from './input-affix.component';
import {BraInputAffixHarness} from './input-affix.component.harness';

@Component({
  template: `
    <bra-input-affix leading="$" class="price">
      <input zInput aria-label="price" />
    </bra-input-affix>
    <bra-input-affix trailingIcon="calendar" class="date">
      <input zInput aria-label="date" />
    </bra-input-affix>
    <bra-input-affix class="plain">
      <input zInput aria-label="plain" />
    </bra-input-affix>
  `,
  imports: [BraInputAffixComponent, ZardInputDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class HostComponent {}

async function setup() {
  TestBed.configureTestingModule({imports: [HostComponent]});
  const fixture = TestBed.createComponent(HostComponent);
  await fixture.whenStable();
  const loader = TestbedHarnessEnvironment.loader(fixture);
  const get = (selector: string) =>
    loader.getHarness(BraInputAffixHarness.with({selector}));
  return {get};
}

describe('BraInputAffixComponent', () => {
  it('shows a leading text affix and reserves input padding for it', async () => {
    const {get} = await setup();
    const price = await get('.price');

    expect(await price.getLeadingText()).toBe('$');
    expect(await price.getTrailingIcon()).toBeNull();
    expect(await price.reservesSpace('leading')).toBe(true);
    expect(await price.reservesSpace('trailing')).toBe(false);
  });

  it('shows a trailing icon affix', async () => {
    const {get} = await setup();
    const date = await get('.date');

    expect(await date.getTrailingIcon()).toBe('calendar');
    expect(await date.getLeadingText()).toBeNull();
    expect(await date.reservesSpace('trailing')).toBe(true);
  });

  it('hides affixes from assistive tech', async () => {
    const {get} = await setup();
    expect(await (await get('.price')).areAffixesDecorative()).toBe(true);
    expect(await (await get('.date')).areAffixesDecorative()).toBe(true);
  });

  it('renders nothing extra without affixes', async () => {
    const {get} = await setup();
    const plain = await get('.plain');

    expect(await plain.getLeadingText()).toBeNull();
    expect(await plain.getTrailingText()).toBeNull();
    expect(await plain.reservesSpace('leading')).toBe(false);
  });
});
