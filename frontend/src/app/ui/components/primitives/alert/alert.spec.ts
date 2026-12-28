import {TestBed} from '@angular/core/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {ChangeDetectionStrategy, Component} from '@angular/core';
import {ZardAlertComponent} from './alert.component';
import {ZardAlertHarness} from './alert.harness';

@Component({
  template: `<z-alert
    zType="default"
    zTitle="Test Title"
    zDescription="Test Description"
  />`,
  imports: [ZardAlertComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class TestHostComponent {}

describe('ZardAlertComponent', () => {
  async function setup(template: string) {
    TestBed.configureTestingModule({imports: [TestHostComponent]});
    TestBed.overrideComponent(TestHostComponent, {set: {template}});
    const fixture = TestBed.createComponent(TestHostComponent);
    await fixture.whenStable();
    const loader = TestbedHarnessEnvironment.loader(fixture);
    return loader.getHarness(ZardAlertHarness);
  }

  it('should render with default type and alert role', async () => {
    const harness = await setup(
      `<z-alert zTitle="Hello" zDescription="World" />`,
    );
    expect(await harness.getType()).toBe('default');
    expect(await harness.getAppearance()).toBe('outline');
    expect(await harness.getRole()).toBe('alert');
    expect(await harness.getTitle()).toBe('Hello');
    expect(await harness.getDescription()).toBe('World');
    expect(await harness.hasIcon()).toBe(true);
  });

  it('should reflect zType and zAppearance attributes on the host', async () => {
    const harness = await setup(
      `<z-alert zType="warning" zAppearance="fill" zTitle="Heads up" zDescription="Check this" />`,
    );
    expect(await harness.getType()).toBe('warning');
    expect(await harness.getAppearance()).toBe('fill');
  });

  it('should omit empty title and description slots and project content', async () => {
    const harness = await setup(`<z-alert>Projected message</z-alert>`);
    expect(await harness.getTitle()).toBeNull();
    expect(await harness.getDescription()).toBeNull();
    expect(await harness.getContentText()).toContain('Projected message');
  });

  it('should hide the icon when hideIcon is true', async () => {
    const harness = await setup(
      `<z-alert zType="error" [hideIcon]="true" zTitle="Failed" />`,
    );
    expect(await harness.hasIcon()).toBe(false);
  });
});
