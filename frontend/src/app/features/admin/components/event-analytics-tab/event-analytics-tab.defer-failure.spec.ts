import '../../../../../test-setup';
import {DeferBlockBehavior, TestBed} from '@angular/core/testing';
import {ErrorHandler, provideZonelessChangeDetection} from '@angular/core';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {describe, expect, it, vi} from 'vitest';
import {CONVEX} from 'convex-angular';
import {AuthService} from '@/core/services/auth.service';
import {BrowserPlatformService} from '@/core/services/browser-platform.service';
import {EDarkModes, BraDarkMode} from '@ui/services/dark-mode';
import {createMockConvexClient} from '@/testing/mock-types';
import {provideFailingDeferBlockLoads} from '@/testing/defer-load-failure';
import {DEFER_LOAD_FAILURE_MESSAGE} from '@/core/error-handling/defer-load-failure';
import {EventAnalyticsTabComponent} from './event-analytics-tab.component';
import {EventAnalyticsTabHarness} from './event-analytics-tab.component.harness';
import {buildSummary} from './event-analytics-tab.fixture';

const {captureSentryMessage} = vi.hoisted(() => ({
  captureSentryMessage: vi.fn().mockResolvedValue(true),
}));
vi.mock('@/core/services/sentry-loader', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  captureSentryMessage,
}));

// Lives apart from the main spec: Angular caches @defer load state per
// component type, so a failed chart load would leak into the chart tests.

describe('EventAnalyticsTabComponent when chart chunks fail to load', () => {
  it('shows a refresh hint in place of each chart, reports it to Sentry, and raises no NG0750', async () => {
    const handleError = vi.fn();
    TestBed.configureTestingModule({
      imports: [EventAnalyticsTabComponent],
      deferBlockBehavior: DeferBlockBehavior.Playthrough,
      providers: [
        provideZonelessChangeDetection(),
        provideFailingDeferBlockLoads(),
        {provide: ErrorHandler, useValue: {handleError}},
        {provide: AuthService, useValue: {userRole: () => 'community_admin'}},
        {
          provide: BrowserPlatformService,
          useValue: {getRootComputedStyleProperty: () => ''},
        },
        {provide: BraDarkMode, useValue: {themeMode: () => EDarkModes.LIGHT}},
        {provide: CONVEX, useValue: createMockConvexClient()},
      ],
    });

    const fixture = TestBed.createComponent(EventAnalyticsTabComponent);
    fixture.componentRef.setInput('summary', {
      ...buildSummary(),
      salesByDay: [{date: '2026-01-10', quantity: 2}],
      checkInStats: {
        checkedIn: 1,
        checkInRate: 0.1,
        buckets: [{time: Date.UTC(2026, 0, 14, 20, 0, 0), count: 1}],
      },
    });
    fixture.componentRef.setInput('purchasesCount', 0);
    await fixture.whenStable();
    const harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      EventAnalyticsTabHarness,
    );

    const hint = 'chart failed to load — refresh to try again';
    expect(await harness.getSalesChartLoadErrorText()).toBe(hint);
    expect(await harness.getCheckInChartLoadErrorText()).toBe(hint);
    expect(await harness.getSalesChart()).toBeNull();
    expect(await harness.getCheckInChart()).toBeNull();
    expect(handleError).not.toHaveBeenCalled();
    expect(captureSentryMessage).toHaveBeenCalledWith(
      DEFER_LOAD_FAILURE_MESSAGE,
      {level: 'warning', tags: {defer_block: 'sales-chart'}},
      expect.anything(),
    );
    expect(captureSentryMessage).toHaveBeenCalledWith(
      DEFER_LOAD_FAILURE_MESSAGE,
      {level: 'warning', tags: {defer_block: 'check-in-chart'}},
      expect.anything(),
    );
  });
});
