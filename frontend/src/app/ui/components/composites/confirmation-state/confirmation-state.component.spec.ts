import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {ChangeDetectionStrategy, Component, signal} from '@angular/core';
import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {ConfirmationStateComponent} from './confirmation-state.component';
import {ConfirmationStateHarness} from './confirmation-state.component.harness';
import type {ZardIcon} from '@ui/components/primitives/icon/icons';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-confirmation-state
      [icon]="icon()"
      [title]="title()"
      [description]="description()"
      [variant]="variant()"
      [loading]="loading()"
      [iconId]="iconId()"
      [descriptionId]="descriptionId()"
    >
      @if (showAction()) {
        <button type="button" class="action-btn">Action</button>
      }
    </app-confirmation-state>
  `,
  imports: [ConfirmationStateComponent],
})
class TestHostComponent {
  readonly icon = signal<ZardIcon>('check');
  readonly title = signal('Test Title');
  readonly description = signal<string | undefined>(undefined);
  readonly variant = signal<
    'loading' | 'success' | 'error' | 'warning' | 'info'
  >('info');
  readonly loading = signal(false);
  readonly iconId = signal<string | undefined>(undefined);
  readonly descriptionId = signal<string | undefined>(undefined);
  readonly showAction = signal(false);
}

describe('ConfirmationStateComponent', () => {
  let fixture: ComponentFixture<TestHostComponent>;
  let host: TestHostComponent;
  let harness: ConfirmationStateHarness;

  beforeEach(async () => {
    TestBed.configureTestingModule({});
    fixture = TestBed.createComponent(TestHostComponent);
    await fixture.whenStable();
    const loader = TestbedHarnessEnvironment.loader(fixture);
    harness = await loader.getHarness(ConfirmationStateHarness);
  });

  it('should render title', async () => {
    expect(await harness.getHeadingText()).toBe('Test Title');
  });

  it('should not render description when not provided', async () => {
    expect(await harness.getDescriptionText()).toBeNull();
  });

  it('should render description when provided', async () => {
    host = fixture.componentInstance;
    host.description.set('A test description');
    await fixture.whenStable();
    expect(await harness.getDescriptionText()).toBe('A test description');
  });

  it('should swap the icon for a loading spinner and set aria-busy while loading', async () => {
    expect(await harness.hasIcon()).toBe(true);
    expect(await harness.hasSpinner()).toBe(false);
    expect(await harness.isBusy()).toBe(false);

    host = fixture.componentInstance;
    host.loading.set(true);
    host.variant.set('loading');
    await fixture.whenStable();

    expect(await harness.hasIcon()).toBe(false);
    expect(await harness.hasSpinner()).toBe(true);
    expect(await harness.isBusy()).toBe(true);
  });

  it('should apply iconId to the circle element', async () => {
    host = fixture.componentInstance;
    host.iconId.set('success-icon');
    await fixture.whenStable();
    expect(await harness.getIconCircleId()).toBe('success-icon');
  });

  it('should not set id when iconId is not provided', async () => {
    expect(await harness.getIconCircleId()).toBeNull();
  });

  it('should apply descriptionId to description paragraph', async () => {
    host = fixture.componentInstance;
    host.description.set('Error detail');
    host.descriptionId.set('error-message');
    await fixture.whenStable();
    expect(await harness.getDescriptionId()).toBe('error-message');
  });

  it('should project ng-content', async () => {
    host = fixture.componentInstance;
    host.showAction.set(true);
    await fixture.whenStable();
    const actionBtn = await harness.getActionBtn();
    expect(actionBtn).not.toBeNull();
  });
});
