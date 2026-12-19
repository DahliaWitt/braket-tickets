import {provideZonelessChangeDetection} from '@angular/core';
import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {beforeEach, describe, expect, it} from 'vitest';
import {TicketTierVisibilityWarningsComponent} from './ticket-tier-visibility-warnings.component';
import {TicketTierVisibilityWarningsHarness} from './ticket-tier-visibility-warnings.component.harness';
import {
  ALL_TIERS_HIDDEN_WARNING,
  NO_TIER_BUYABLE_WARNING,
} from './ticket-tier-visibility';

describe('TicketTierVisibilityWarningsComponent', () => {
  let fixture: ComponentFixture<TicketTierVisibilityWarningsComponent>;
  let harness: TicketTierVisibilityWarningsHarness;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TicketTierVisibilityWarningsComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
    fixture = TestBed.createComponent(TicketTierVisibilityWarningsComponent);
    fixture.componentRef.setInput('eventVisibility', 'public');
    fixture.componentRef.setInput('tiers', [
      {visibility: 'public', salesStopped: false},
    ]);
    harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      TicketTierVisibilityWarningsHarness,
    );
    await fixture.whenStable();
  });

  it('renders nothing while nothing is wrong', async () => {
    expect(await harness.getWarnings()).toEqual([]);
    expect(await harness.getAccessLinkLabels()).toEqual([]);
  });

  it('shows each warning in words as the inputs change', async () => {
    fixture.componentRef.setInput('tiers', [
      {visibility: 'public_viewable', salesStopped: false},
    ]);
    await fixture.whenStable();
    expect(await harness.getWarnings()).toEqual([
      {id: 'none-buyable', text: NO_TIER_BUYABLE_WARNING},
    ]);

    fixture.componentRef.setInput('tiers', [
      {visibility: 'private', salesStopped: false},
    ]);
    await fixture.whenStable();
    expect(await harness.getWarnings()).toEqual([
      {id: 'all-hidden', text: ALL_TIERS_HIDDEN_WARNING},
    ]);

    fixture.componentRef.setInput('eventVisibility', 'private');
    await fixture.whenStable();
    expect(await harness.getWarnings()).toEqual([]);
  });

  it('announces itself as a warning, politely', async () => {
    fixture.componentRef.setInput('tiers', [
      {visibility: 'private', salesStopped: false},
    ]);
    await fixture.whenStable();
    expect(await harness.getRole()).toBe('status');
    expect(await harness.getSpokenWarnings()).toEqual([
      `warning: ${ALL_TIERS_HIDDEN_WARNING}`,
    ]);
  });

  it('offers no way to the visibility options unless asked to', async () => {
    fixture.componentRef.setInput('tiers', [
      {visibility: 'public_viewable', salesStopped: false},
    ]);
    await fixture.whenStable();
    expect(await harness.getAccessLinkLabels()).toEqual([]);
  });

  it('offers "go to who can buy" when asked, and emits on click', async () => {
    let requests = 0;
    fixture.componentInstance.goToAccess.subscribe(() => requests++);
    fixture.componentRef.setInput('offerAccessLink', true);
    fixture.componentRef.setInput('tiers', [
      {visibility: 'public_viewable', salesStopped: false},
    ]);
    await fixture.whenStable();
    expect(await harness.getAccessLinkLabels()).toEqual([
      '[ go to who can buy ]',
    ]);
    await harness.goToAccess();
    expect(requests).toBe(1);
  });
});
