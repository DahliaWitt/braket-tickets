import '../../../../../test-setup';
import {
  type ComponentFixture,
  TestBed,
  DeferBlockBehavior,
} from '@angular/core/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {expect, describe, it, vi, afterEach} from 'vitest';
import {patchChartHostDimensions} from '@/features/admin/pages/event-management/components/testing/chart-options.fixture';
import {CONVEX} from 'convex-angular';
import {AuthService} from '@/core/services/auth.service';
import {BrowserPlatformService} from '@/core/services/browser-platform.service';
import {EDarkModes, BraDarkMode} from '@ui/services/dark-mode';
import {type EventManagementSummary} from '@/features/admin/models/event-management.model';
import {createMockConvexClient} from '@/testing/mock-types';
import {EventAnalyticsTabComponent} from './event-analytics-tab.component';
import {EventAnalyticsTabHarness} from './event-analytics-tab.component.harness';

describe('EventAnalyticsTabComponent', () => {
  let fixture: ComponentFixture<EventAnalyticsTabComponent>;

  const eventId = 'event1' as EventManagementSummary['event']['_id'];
  const organizerId = 'org1' as EventManagementSummary['event']['organizerId'];

  function buildSummary(
    eventOverrides: Partial<EventManagementSummary['event']> = {},
  ): EventManagementSummary {
    return {
      event: {
        _id: eventId,
        _creationTime: 123,
        id: eventId,
        organizerId,
        title: 'Neon Night',
        date: '2026-01-14',
        location: 'Underground',
        ticketTiers: [
          {
            id: 'general',
            name: 'General',
            pricing: {kind: 'fixed', priceCents: 2500},
          },
        ],
        totalTickets: 10,
        status: 'published',
        ticketSalesStatus: 'active',
        visibility: 'public',
        resaleEnabled: false,
        resaleFeePct: 4.2,
        ...eventOverrides,
      },
      soldCount: 0,
      heldCount: 0,
      remainingCount: 10,
      isSoldOut: false,
      totalTickets: 10,
      imported: {total: 0, checkedIn: 0, bySource: []},
      tierBreakdown: [
        {
          tierId: 'general',
          name: 'General',
          ticketCount: 0,
          grossCents: 0,
          netCents: 0,
          quantity: 0,
        },
      ],
      salesByDay: [],
      revenue: {
        grossCents: 0,
        processingFeeCents: 0,
        platformFeeCents: 0,
        refundedCents: 0,
        lostProcessingFeeCents: 0,
        netCents: 0,
      },
      checkInStats: {
        checkedIn: 0,
        checkInRate: 0,
        buckets: [],
      },
    };
  }

  async function setup(
    summary: EventManagementSummary,
    deferBlockBehavior = DeferBlockBehavior.Manual,
  ): Promise<EventAnalyticsTabHarness> {
    TestBed.configureTestingModule({
      imports: [EventAnalyticsTabComponent],
      deferBlockBehavior,
      providers: [
        {
          provide: AuthService,
          useValue: {userRole: () => 'community_admin'},
        },
        {
          provide: BrowserPlatformService,
          useValue: {getRootComputedStyleProperty: () => ''},
        },
        {
          provide: BraDarkMode,
          useValue: {themeMode: () => EDarkModes.LIGHT},
        },
        {provide: CONVEX, useValue: createMockConvexClient()},
      ],
    });

    fixture = TestBed.createComponent(EventAnalyticsTabComponent);
    fixture.componentRef.setInput('summary', summary);
    fixture.componentRef.setInput('purchasesCount', 0);
    await fixture.whenStable();
    return TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      EventAnalyticsTabHarness,
    );
  }

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  describe('revenue by ticket type', () => {
    function tierRow(
      tierId: string,
      name: string,
      overrides: Partial<EventManagementSummary['tierBreakdown'][number]> = {},
    ): EventManagementSummary['tierBreakdown'][number] {
      return {
        tierId,
        name,
        ticketCount: 0,
        grossCents: 0,
        netCents: 0,
        quantity: 0,
        ...overrides,
      };
    }

    it('renders one row for a single tier', async () => {
      const harness = await setup({
        ...buildSummary(),
        tierBreakdown: [
          tierRow('solo', 'Solo', {
            quantity: 2,
            grossCents: 5000,
            netCents: 4500,
          }),
        ],
      });

      expect(await harness.getRevenueTierNames()).toEqual(['Solo']);
      const text = await harness.getRevenueTierText('Solo');
      expect(text).toContain('Qty 2');
      expect(text).toContain('Gross $50.00');
      expect(text).toContain('Net $45.00');
    });

    it('shows long names and names with markup characters as plain text', async () => {
      const longName = 'A'.repeat(40);
      const odd = 'Early "bird", <b>VIP</b>';
      const harness = await setup({
        ...buildSummary(),
        tierBreakdown: [tierRow('a', longName), tierRow('b', odd)],
      });

      expect(await harness.getRevenueTierNames()).toEqual([longName, odd]);
    });
  });

  describe('pricing distribution by tier', () => {
    const stat = (tier: string, tierName: string) => ({
      tier,
      tierName,
      count: 3,
      min: 500,
      max: 3000,
      mean: 1500,
      median: 1000,
      mode: [1000],
    });

    it('renders one card per stats row labelled with the tier name', async () => {
      const harness = await setup(buildSummary());
      fixture.componentRef.setInput('tierPricingStats', [
        stat('a', 'Pay what you can'),
        stat('b', 'Patron'),
      ]);
      await fixture.whenStable();

      expect(await harness.getTierPricingCardCount()).toBe(2);
      expect(await harness.getTierPricingNames()).toEqual([
        'Pay what you can',
        'Patron',
      ]);
    });

    it('renders nothing when there are no stats rows', async () => {
      const harness = await setup(buildSummary());

      expect(await harness.getTierPricingCardCount()).toBe(0);
    });
  });

  it('formats check-in chart timestamps in the platform timezone', async () => {
    const rawUtcMidnightPdt = Date.UTC(2025, 5, 2, 7, 0, 0);

    await setup({
      ...buildSummary(),
      checkInStats: {
        checkedIn: 3,
        checkInRate: 1,
        buckets: [{time: rawUtcMidnightPdt, count: 3}],
      },
    });

    const options = fixture.componentInstance.checkInChartOptions();
    const firstPoint = options?.series[0]?.data[0] as
      {x: number; y: number} | undefined;
    const labelFormatter = options?.xaxis.labels?.formatter;
    const tooltipFormatter = options?.tooltip.x?.formatter;

    expect(options?.xaxis.type).toBe('numeric');
    expect(firstPoint).toEqual({x: rawUtcMidnightPdt, y: 3});
    expect(labelFormatter?.(rawUtcMidnightPdt)).toBe('12:00 AM');
    expect(tooltipFormatter?.(rawUtcMidnightPdt)).toBe('12:00 AM');
  });

  it('shows pause and end sales actions for a published active event', async () => {
    const harness = await setup(buildSummary());

    expect(await harness.hasPauseSalesButton()).toBe(true);
    expect(await harness.hasEndSalesButton()).toBe(true);
    expect(await harness.getTicketSalesUnavailableMessageText()).toBeNull();
  });

  it('renders both charts concurrently through their immediate defer blocks', async () => {
    // Regression for the ApexCharts registration race: both charts load
    // through concurrent @defer blocks, and each must register its own chart
    // types — CheckInChart used to crash with `chart type "line" is not
    // registered` whenever its chunk beat SalesChart's.
    const restoreDimensions = patchChartHostDimensions();
    try {
      const harness = await setup(
        {
          ...buildSummary(),
          salesByDay: [
            {date: '2026-01-10', quantity: 2},
            {date: '2026-01-11', quantity: 5},
          ],
          checkInStats: {
            checkedIn: 3,
            checkInRate: 1,
            buckets: [
              {time: Date.UTC(2026, 0, 14, 20, 0, 0), count: 1},
              {time: Date.UTC(2026, 0, 14, 21, 0, 0), count: 2},
            ],
          },
        },
        DeferBlockBehavior.Playthrough,
      );

      await vi.waitFor(
        async () => {
          const salesChart = await harness.getSalesChart();
          const checkInChart = await harness.getCheckInChart();
          expect(salesChart).not.toBeNull();
          expect(checkInChart).not.toBeNull();
          expect(await salesChart!.hasRenderedSeries()).toBe(true);
          expect(await checkInChart!.hasRenderedSeries()).toBe(true);
        },
        {timeout: 5000},
      );
    } finally {
      restoreDimensions();
    }
  });

  it('shows empty states and no charts when there is no sales or check-in data', async () => {
    const harness = await setup(buildSummary(), DeferBlockBehavior.Playthrough);

    expect(await harness.getSalesChart()).toBeNull();
    expect(await harness.getCheckInChart()).toBeNull();
    expect(await harness.isCheckInChartCardPresent()).toBe(false);
    expect(await harness.getSalesEmptyStateText()).toBe(
      'no sales yet — spread the word',
    );
  });

  describe('resume sales note', () => {
    async function setupPaused(inputs: {
      isSoldOut: boolean;
      allTiersSalesStopped: boolean;
    }): Promise<EventAnalyticsTabHarness> {
      const harness = await setup(buildSummary({ticketSalesStatus: 'paused'}));
      fixture.componentRef.setInput('ticketSalesStatus', 'paused');
      fixture.componentRef.setInput('isSoldOut', inputs.isSoldOut);
      fixture.componentRef.setInput(
        'allTiersSalesStopped',
        inputs.allTiersSalesStopped,
      );
      await fixture.whenStable();
      return harness;
    }

    it('says every tier is stopped, not sold out, when all tiers are stopped', async () => {
      const harness = await setupPaused({
        isSoldOut: true,
        allTiersSalesStopped: true,
      });

      const note = await harness.getResumeSalesNoteText();
      expect(note).toContain('Every ticket tier has sales stopped');
      expect(note).not.toContain('sold out');
    });

    it('says the event is sold out when tickets really ran out', async () => {
      const harness = await setupPaused({
        isSoldOut: true,
        allTiersSalesStopped: false,
      });

      expect(await harness.getResumeSalesNoteText()).toContain(
        'Event is sold out',
      );
    });

    it('shows no note when tickets remain', async () => {
      const harness = await setupPaused({
        isSoldOut: false,
        allTiersSalesStopped: false,
      });

      expect(await harness.getResumeSalesNoteText()).toBeNull();
    });
  });

  it('hides pause and end sales actions for a draft event', async () => {
    const harness = await setup(
      buildSummary({
        status: 'draft',
        ticketSalesStatus: 'active',
      }),
    );

    expect(await harness.hasPauseSalesButton()).toBe(false);
    expect(await harness.hasEndSalesButton()).toBe(false);
    expect(await harness.getTicketSalesUnavailableMessageText()).toBe(
      'Publish this event before changing ticket sales.',
    );
  });
});
