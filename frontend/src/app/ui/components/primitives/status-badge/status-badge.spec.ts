import {TestBed} from '@angular/core/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {ChangeDetectionStrategy, Component, input} from '@angular/core';
import {BraStatusBadgeComponent} from './status-badge.component';
import {BraStatusBadgeHarness} from './status-badge.harness';
import {
  statusBadgeVariants,
  type BraStatusBadgeVariants,
} from './status-badge.variants';

type StatusBadgeStatus = NonNullable<BraStatusBadgeVariants['status']>;

@Component({
  template: `<bra-status-badge [status]="status()" [live]="live()">{{
    text()
  }}</bra-status-badge>`,
  imports: [BraStatusBadgeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class TestHostComponent {
  readonly status = input<StatusBadgeStatus>('muted');
  readonly live = input(false);
  readonly text = input('Draft');
}

describe('BraStatusBadgeComponent', () => {
  async function setup(
    overrides: {status?: StatusBadgeStatus; live?: boolean; text?: string} = {},
  ) {
    TestBed.configureTestingModule({imports: [TestHostComponent]});
    TestBed.overrideComponent(TestHostComponent, {
      set: {
        template: `<bra-status-badge [status]="'${overrides.status ?? 'muted'}'" [live]="${overrides.live ?? false}">${overrides.text ?? 'Draft'}</bra-status-badge>`,
      },
    });
    const fixture = TestBed.createComponent(TestHostComponent);
    await fixture.whenStable();
    const loader = TestbedHarnessEnvironment.loader(fixture);
    const harness = await loader.getHarness(BraStatusBadgeHarness);
    return {fixture, harness};
  }

  it('should render the given status and text', async () => {
    const {harness} = await setup({status: 'success', text: 'Active'});
    expect(await harness.getStatus()).toBe('success');
    expect(await harness.getText()).toBe('Active');
  });

  it('should not have role when live is false', async () => {
    const {harness} = await setup({live: false});
    expect(await harness.getRole()).toBeNull();
  });

  it('should have role="status" when live is true', async () => {
    const {harness} = await setup({live: true});
    expect(await harness.getRole()).toBe('status');
  });
});

describe('statusBadgeVariants self-tinted text tokens', () => {
  const tokens = (classes: string): string[] => classes.split(/\s+/);

  it('uses the AA-calibrated secondary text token on the secondary tint', () => {
    const list = tokens(statusBadgeVariants({status: 'secondary'}));
    expect(list).toContain('text-secondary-text');
    // bare text-secondary fails AA on the bg-secondary/10 underlay
    expect(list).not.toContain('text-secondary');
  });

  it('uses the AA-calibrated accent text token on the accent tint', () => {
    const list = tokens(statusBadgeVariants({status: 'accent'}));
    expect(list).toContain('text-accent-text');
    // bare text-accent fails AA on the bg-accent/10 underlay
    expect(list).not.toContain('text-accent');
  });

  it('uses the AA-calibrated destructive text token on the destructive tint', () => {
    const list = tokens(statusBadgeVariants({status: 'destructive'}));
    expect(list).toContain('text-destructive-text');
    // bare text-destructive fails AA on the bg-destructive/10 underlay
    expect(list).not.toContain('text-destructive');
  });
});
