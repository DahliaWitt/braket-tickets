import {ChangeDetectionStrategy, Component, signal} from '@angular/core';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {type ComponentFixture, TestBed} from '@angular/core/testing';

import {ZardSkeletonComponent} from './skeleton.component';
import {ZardSkeletonComponentHarness} from './skeleton.component.harness';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ZardSkeletonComponent],
  template: `
    <z-skeleton
      [class]="customClass()"
      [width]="width()"
      [height]="height()"
      [zAnimation]="animation()"
    />
  `,
})
class SkeletonHostComponent {
  readonly customClass = signal('');
  readonly width = signal<string | undefined>(undefined);
  readonly height = signal<string | undefined>(undefined);
  readonly animation = signal<'pulse' | 'shimmer'>('pulse');
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ZardSkeletonComponent],
  template: `<z-skeleton
    class="hidden h-9 w-2/3 bg-primary/10 opacity-50 md:block"
  />`,
})
class StaticClassSkeletonHostComponent {}

describe('ZardSkeletonComponent', () => {
  let fixture: ComponentFixture<SkeletonHostComponent>;
  let harness: ZardSkeletonComponentHarness;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SkeletonHostComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(SkeletonHostComponent);
    await fixture.whenStable();

    const loader = TestbedHarnessEnvironment.loader(fixture);
    harness = await loader.getHarness(ZardSkeletonComponentHarness);
  });

  it('renders accessible skeleton defaults', async () => {
    expect(await harness.getRole()).toBe('presentation');
    expect(await harness.getAriaHidden()).toBe('true');
  });

  it('applies caller-provided classes to the rendered skeleton', async () => {
    fixture.componentInstance.customClass.set('h-10 w-40 rounded-lg');
    await fixture.whenStable();

    expect(await harness.hasClass('h-10')).toBe(true);
    expect(await harness.hasClass('w-40')).toBe(true);
    expect(await harness.hasClass('rounded-lg')).toBe(true);
  });

  it('binds width and height styles', async () => {
    fixture.componentInstance.width.set('10rem');
    fixture.componentInstance.height.set('2.5rem');
    await fixture.whenStable();

    // jsdom >=30 resolves CSSOM length units to px in getComputedStyle (16px root).
    expect(await harness.getWidthStyle()).toBe('160px');
    expect(await harness.getHeightStyle()).toBe('40px');
  });

  it('defaults to pulse animation', async () => {
    const animation = await harness.getAnimation();
    expect(animation).toBe('pulse');
  });

  it('reports shimmer via harness getAnimation()', async () => {
    fixture.componentInstance.animation.set('shimmer');
    await fixture.whenStable();
    const animation = await harness.getAnimation();
    expect(animation).toBe('shimmer');
  });

  async function staticSkeleton(): Promise<ZardSkeletonComponentHarness> {
    const staticFixture = TestBed.createComponent(
      StaticClassSkeletonHostComponent,
    );
    await staticFixture.whenStable();
    return TestbedHarnessEnvironment.loader(staticFixture).getHarness(
      ZardSkeletonComponentHarness,
    );
  }

  it('applies a static consumer class to one element only', async () => {
    const skeleton = await staticSkeleton();

    // Before the fix an inner div repeated these, so w-2/3 rendered at 4/9
    // of the parent and opacity-50 at 25%.
    expect(await skeleton.hasInnerElement()).toBe(false);
    expect(await skeleton.hasClass('w-2/3')).toBe(true);
    expect(await skeleton.hasClass('opacity-50')).toBe(true);
    expect(await skeleton.getRole()).toBe('presentation');
  });

  it('lets consumer display and background classes replace the defaults', async () => {
    const skeleton = await staticSkeleton();

    expect(await skeleton.hasClass('hidden')).toBe(true);
    expect(await skeleton.hasClass('md:block')).toBe(true);
    expect(await skeleton.hasClass('block')).toBe(false);
    expect(await skeleton.hasClass('bg-muted/50')).toBe(false);
  });
});
