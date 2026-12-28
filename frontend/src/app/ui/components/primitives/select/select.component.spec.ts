import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {Component, signal} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {disabled, form, FormField, required} from '@angular/forms/signals';

import {ZardSelectComponent} from './select.component';
import {ZardSelectComponentHarness} from './select.component.harness';

@Component({
  imports: [ZardSelectComponent, FormField],
  template: `
    <z-select
      zAriaLabel="Tier"
      zPlaceholder="Pick a tier"
      [zOptions]="options"
      [formField]="form.tier"
    />
  `,
})
class FormHost {
  readonly options = [
    {value: 'regular', label: 'Regular'},
    {value: 'supporter', label: 'Supporter', disabled: true},
    {value: 'community', label: 'Community'},
  ];
  readonly locked = signal(false);
  readonly model = signal({tier: ''});
  readonly form = form(this.model, (path) => {
    required(path.tier);
    disabled(path.tier, {when: () => this.locked()});
  });
}

async function setup() {
  const fixture = TestBed.createComponent(FormHost);
  const select = await TestbedHarnessEnvironment.loader(fixture).getHarness(
    ZardSelectComponentHarness,
  );
  return {host: fixture.componentInstance, select};
}

describe('ZardSelectComponent with Signal Forms', () => {
  it('writes the picked option to the form and keeps it when picked again', async () => {
    const {host, select} = await setup();
    expect(await select.getSelectedText()).toBe('Pick a tier');

    await select.selectOption('Supporter');
    expect(host.model().tier).toBe('');

    await select.selectOption('Community');
    expect(host.model().tier).toBe('community');
    expect(await select.isOpen()).toBe(false);

    await select.selectOption('Community');
    expect(host.model().tier).toBe('community');
    expect(await select.isOpen()).toBe(false);

    host.model.set({tier: 'regular'});
    expect(await select.getSelectedText()).toBe('Regular');
  });

  it('reflects required, touched, error and disabled state', async () => {
    const {host, select} = await setup();
    expect(await select.getTriggerAttribute('aria-required')).toBe('true');
    expect(await select.getTriggerAttribute('aria-invalid')).toBeNull();

    await select.open();
    expect(host.form.tier().touched()).toBe(false);
    await select.blur();
    expect(host.form.tier().touched()).toBe(true);
    expect(await select.getTriggerAttribute('aria-invalid')).toBe('true');

    await select.selectOption('Regular');
    expect(await select.getTriggerAttribute('aria-invalid')).toBeNull();

    await select.open();
    host.locked.set(true);
    expect(await select.isDisabled()).toBe(true);
    expect(await select.isOpen()).toBe(false);
    host.locked.set(false);
    expect(await select.isDisabled()).toBe(false);
    expect(await select.isOpen()).toBe(false);
  });
});
