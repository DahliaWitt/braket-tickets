import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {ChangeDetectionStrategy, Component, signal} from '@angular/core';
import {TestBed} from '@angular/core/testing';

import {
  BraRuleHeadingComponent,
  type BraRuleHeadingLevel,
} from './rule-heading.component';
import {BraRuleHeadingHarness} from './rule-heading.component.harness';

@Component({
  template: `
    <bra-rule-heading>price</bra-rule-heading>
    <bra-rule-heading [level]="level()">sales</bra-rule-heading>
    <bra-rule-heading level="4">at checkout</bra-rule-heading>
  `,
  imports: [BraRuleHeadingComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class HostComponent {
  readonly level = signal<BraRuleHeadingLevel>(2);
}

async function setup() {
  TestBed.configureTestingModule({imports: [HostComponent]});
  const fixture = TestBed.createComponent(HostComponent);
  await fixture.whenStable();
  const loader = TestbedHarnessEnvironment.loader(fixture);
  return {fixture, host: fixture.componentInstance, loader};
}

describe('BraRuleHeadingComponent', () => {
  it('renders an h3 by default with a decorative rule', async () => {
    const {loader} = await setup();
    const heading = await loader.getHarness(
      BraRuleHeadingHarness.with({text: 'price'}),
    );

    expect(await heading.getLevel()).toBe(3);
    expect(await heading.hasDecorativeRule()).toBe(true);
  });

  it('accepts a numeric or string level', async () => {
    const {loader} = await setup();

    expect(
      await (
        await loader.getHarness(BraRuleHeadingHarness.with({text: 'sales'}))
      ).getLevel(),
    ).toBe(2);
    expect(
      await (
        await loader.getHarness(
          BraRuleHeadingHarness.with({text: 'at checkout'}),
        )
      ).getLevel(),
    ).toBe(4);
  });

  it('keeps the projected text when the level changes', async () => {
    const {loader, host, fixture} = await setup();
    host.level.set(5);
    await fixture.whenStable();

    const heading = await loader.getHarness(
      BraRuleHeadingHarness.with({text: 'sales'}),
    );
    expect(await heading.getLevel()).toBe(5);
  });
});
