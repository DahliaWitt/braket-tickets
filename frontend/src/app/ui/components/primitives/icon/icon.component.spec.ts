import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {ZardIconComponent} from './icon.component';
import {ChangeDetectionStrategy, Component, signal} from '@angular/core';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {ZardIconComponentHarness} from './icon.component.harness';
import {ZARD_ICONS, type LucideIconData, type ZardIcon} from './icons';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <z-icon
      class="custom-icon"
      [zType]="iconType()"
      [zStrokeWidth]="strokeWidth()"
    />
  `,
  imports: [ZardIconComponent],
})
class TestHostComponent {
  readonly iconType = signal<ZardIcon>('loader-circle');
  readonly strokeWidth = signal(2);
}

describe('ZardIconComponent', () => {
  let fixture: ComponentFixture<TestHostComponent>;
  let hostComponent: TestHostComponent;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TestHostComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(TestHostComponent);
    hostComponent = fixture.componentInstance;
    await fixture.whenStable();
  });

  const harness = () =>
    TestbedHarnessEnvironment.loader(fixture).getHarness(
      ZardIconComponentHarness,
    );

  const getIconComponent = (): ZardIconComponent =>
    fixture.debugElement.children[0].componentInstance as ZardIconComponent;

  it('should have aria-hidden="true" attribute', () => {
    const iconElement = (
      fixture.nativeElement as HTMLElement
    ).querySelector<HTMLElement>('z-icon')!;
    expect(iconElement.getAttribute('aria-hidden')).toBe('true');
  });

  it('should resolve icon names through the internal icon map', () => {
    const iconComponent = getIconComponent();
    const iconSignal = (
      iconComponent as unknown as {icon: () => LucideIconData}
    ).icon;

    expect(iconSignal()).toBe(ZARD_ICONS['loader-circle']);
  });

  it('has an arrow-down that mirrors arrow-up, for paired up/down controls', () => {
    const paths = (icon: LucideIconData): string[] =>
      icon.map(([, attrs]) => String(attrs['d'])).sort();
    expect(paths(ZARD_ICONS['arrow-down'])).toEqual([
      'M12 5v14',
      'm19 12-7 7-7-7',
    ]);
    expect(paths(ZARD_ICONS['arrow-up'])).toEqual([
      'M12 19V5',
      'm5 12 7-7 7 7',
    ]);
  });

  it('should return custom icon data directly when zType receives a LucideIconData object', async () => {
    const customIcon: LucideIconData = [['path', {d: 'M0 0'}]];
    hostComponent.iconType.set(customIcon);
    await fixture.whenStable();

    const iconComponent = getIconComponent();
    const iconSignal = (
      iconComponent as unknown as {icon: () => LucideIconData}
    ).icon;

    expect(iconSignal()).toBe(customIcon);
  });

  it('should render inline svg markup for the selected icon', () => {
    const svgElement = (fixture.nativeElement as HTMLElement).querySelector(
      'svg',
    );

    expect(svgElement).toBeTruthy();
    expect(svgElement?.innerHTML).toContain('path');
    expect(svgElement?.getAttribute('stroke-width')).toBe('2');
  });

  it('applies a static consumer class to the host only, not the svg as well', async () => {
    const icon = await harness();

    expect(await icon.hasClass('custom-icon')).toBe(true);
    expect(await icon.getSvgClassName()).toBeFalsy();
  });

  it('forwards zStrokeWidth to the svg stroke-width attribute', async () => {
    const icon = await harness();
    expect(await icon.getSvgStrokeWidth()).toBe('2');

    hostComponent.strokeWidth.set(0);
    await fixture.whenStable();

    expect(await icon.getSvgStrokeWidth()).toBe('0');
  });
});
