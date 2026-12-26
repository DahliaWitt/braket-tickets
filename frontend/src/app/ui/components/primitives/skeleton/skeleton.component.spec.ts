import {ChangeDetectionStrategy, Component, signal} from '@angular/core';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {type ComponentFixture, TestBed} from '@angular/core/testing';

import {ZardSkeletonComponent} from './skeleton.component';
import {ZardSkeletonComponentHarness} from './skeleton.component.harness';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ZardSkeletonComponent],
  template: ` <z-skeleton [width]="width()" [height]="height()" /> `,
})
class SkeletonHostComponent {
  readonly width = signal<string | undefined>(undefined);
  readonly height = signal<string | undefined>(undefined);
}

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

  it('renders as a single decorative host element with no inner wrapper', async () => {
    // An inner wrapper duplicates consumer classes like fractional widths or opacity.
    expect(await harness.hasInnerElement()).toBe(false);
    expect(await harness.getRole()).toBe('presentation');
    expect(await harness.getAriaHidden()).toBe('true');
  });

  it('binds width and height styles', async () => {
    fixture.componentInstance.width.set('10rem');
    fixture.componentInstance.height.set('2.5rem');
    await fixture.whenStable();

    // jsdom >=30 resolves CSSOM length units to px in getComputedStyle (16px root).
    expect(await harness.getWidthStyle()).toBe('160px');
    expect(await harness.getHeightStyle()).toBe('40px');
  });
});
