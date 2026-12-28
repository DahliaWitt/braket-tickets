import '../../../../../test-setup';
import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {parallel} from '@angular/cdk/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {By} from '@angular/platform-browser';
import {
  ActivatedRoute,
  convertToParamMap,
  provideRouter,
  Router,
  withComponentInputBinding,
} from '@angular/router';
import {RouterTestingHarness} from '@angular/router/testing';
import type {RichTextEditorComponent} from '@/features/admin/components/rich-text-editor/rich-text-editor.component';
import {ConvexError} from 'convex/values';
import {of} from 'rxjs';
import {vi, describe, it, expect, beforeEach, type Mock} from 'vitest';
import {EventManagement, computePayoutStatus} from './event-management';
import {EventManagementHarness} from './event-management.harness';
import {BrowserPlatformService} from '@/core/services/browser-platform.service';
import {AdminEventsService} from '@/features/admin/services/admin-events.service';
import {SettlementExportService} from '@/features/admin/services/settlement-export.service';
import {BraAlertDialogService} from '@ui/components/composites/alert-dialog/alert-dialog.service';
import {ResaleService} from '@/features/tickets/services/resale.service';
import {CONVEX} from 'convex-angular';
import {type Id} from '@convex/_generated/dataModel';
import {api} from '@convex/_generated/api';
import {type FunctionReturnType} from 'convex/server';
import {toast} from 'ngx-sonner';
import {
  createMockConvexClient,
  type MockConvexClient,
} from '../../../../testing/mock-types';
import {createDeferred} from '@/testing/deferred';
import {
  type EventManagementPurchases,
  type EventManagementResale,
  type EventManagementSummary,
} from '../../models/event-management.model';

/**
 * Fills a rich-text email editor rendered inside the given tab host. TipTap only
 * mutates its document through its command API (synthetic DOM key events do not
 * drive it under happy-dom), so we reach the component instance and insert
 * content, which emits the same jsonChange/textChange the UI relies on.
 */
async function fillRichTextBody(
  fixture: ComponentFixture<EventManagement>,
  hostSelector: string,
  text: string,
): Promise<void> {
  const debugEl = fixture.debugElement.query(
    By.css(`${hostSelector} app-rich-text-editor`),
  );
  if (!debugEl) {
    throw new Error(
      `fillRichTextBody: no <app-rich-text-editor> found under "${hostSelector}"`,
    );
  }
  const editor = debugEl.componentInstance as RichTextEditorComponent;
  editor.getEditor()?.commands.insertContent(text);
  await fixture.whenStable();
}

interface AdminEventsServiceMock {
  refundPayment: Mock;
  forceRefundAll: Mock;
  refundTicket: Mock;
  getTicketPdf: Mock;
  sendTicketPurchaseReminder: Mock;
  updateResaleSettings: Mock;
}

/**
 * Combined test fixture — retains the old single-shape mock DTO for test
 * ergonomics, but splits into the three per-surface payloads at mock setup.
 */
interface FullMockData {
  event: EventManagementSummary['event'];
  soldCount: number;
  heldCount: number;
  remainingCount: number;
  isSoldOut: boolean;
  totalTickets: number;
  tierBreakdown: EventManagementSummary['tierBreakdown'];
  tierPricingStats: EventManagementSummary['tierPricingStats'];
  purchases: EventManagementPurchases['purchases'];
  salesByDay: EventManagementSummary['salesByDay'];
  revenue: EventManagementSummary['revenue'];
  checkInStats: EventManagementSummary['checkInStats'];
  resaleMetrics: EventManagementResale['resaleMetrics'];
  resaleListings: EventManagementResale['resaleListings'];
}

function summaryOf(data: FullMockData): EventManagementSummary {
  return {
    event: data.event,
    soldCount: data.soldCount,
    heldCount: data.heldCount,
    remainingCount: data.remainingCount,
    isSoldOut: data.isSoldOut,
    totalTickets: data.totalTickets,
    imported: {total: 0, checkedIn: 0, bySource: []},
    tierBreakdown: data.tierBreakdown,
    tierPricingStats: data.tierPricingStats,
    salesByDay: data.salesByDay,
    revenue: data.revenue,
    checkInStats: data.checkInStats,
  };
}

function purchasesOf(data: FullMockData): EventManagementPurchases {
  return {event: data.event, purchases: data.purchases};
}

function resaleOf(data: FullMockData): EventManagementResale {
  return {
    event: data.event,
    resaleMetrics: data.resaleMetrics,
    resaleListings: data.resaleListings,
  };
}

interface AlertDialogServiceMock {
  confirm: Mock;
}

interface ResaleServiceMock {
  cancelResaleListing: Mock;
}

interface SettlementExportServiceMock {
  export: Mock;
}

import {functionReferenceMatches} from '@/testing/convex-reference-matchers';

describe('EventManagement', () => {
  let fixture: ComponentFixture<EventManagement>;
  let harness: EventManagementHarness;
  let adminEventsServiceMock: AdminEventsServiceMock;
  let alertDialogServiceMock: AlertDialogServiceMock;
  let resaleServiceMock: ResaleServiceMock;
  let settlementExportServiceMock: SettlementExportServiceMock;
  let convexMock: MockConvexClient;
  let reminderAudienceData: FunctionReturnType<
    typeof api.events.reminders.getTicketReminderAudience
  >;
  let reminderAudienceError: Error | null;
  let guestsData: FunctionReturnType<typeof api.events.guests.listByEvent>;
  let importedTicketsData: FunctionReturnType<
    typeof api.events.imported_tickets.listByEvent
  >;
  let currentManagementData: FullMockData;
  let summaryPending: boolean;
  let activeSubscriptions: {
    queryFn: unknown;
    onData: (value: unknown) => void;
    onError: (error: Error) => void;
  }[];

  const defaultBroadcastAudience = {
    recipientCount: 5,
    exceedsCap: false,
  };
  let marketingAnnouncementStatus: {
    _id: Id<'eventMarketingEmails'>;
    status: 'scheduled' | 'sent' | 'cancelled';
    scheduledFor: number;
    recipientCount?: number;
    sentAt?: number;
  } | null;
  let marketingRecipientCount: {count: number; cappedAt500: boolean};

  const eventId = 'event1' as EventManagementSummary['event']['_id'];
  const purchaseId =
    'order1' as EventManagementPurchases['purchases'][number]['id'];
  const userId =
    'user1' as EventManagementPurchases['purchases'][number]['userId'];

  const mockData: FullMockData = {
    tierPricingStats: [
      {
        tier: 'sliding',
        tierName: 'Pay what you can',
        count: 4,
        min: 500,
        max: 1500,
        mean: 1000,
        median: 1000,
        mode: [1000],
      },
      {
        tier: 'patron',
        tierName: 'Patron',
        count: 2,
        min: 3000,
        max: 5000,
        mean: 4000,
        median: 4000,
        mode: [3000, 5000],
      },
    ],
    event: {
      _id: eventId,
      _creationTime: 123,
      title: 'Neon Night',
      date: '2026-01-14',
      location: 'Underground',
      ticketTiers: [
        {
          id: 'general',
          name: 'General',
          pricing: {kind: 'fixed', priceCents: 2500},
          limit: 50,
        },
        {
          id: 'sliding',
          name: 'Pay what you can',
          pricing: {kind: 'range', minCents: 0, maxCents: 1500},
        },
        {
          id: 'patron',
          name: 'Patron',
          pricing: {kind: 'range', minCents: 3000},
        },
      ],
      totalTickets: 10,
      status: 'published',
      ticketSalesStatus: 'active',
      visibility: 'public',
      organizerId: 'org1' as Id<'organizers'>,
      resaleEnabled: false,
      resaleFeePct: 4.2,
    },
    soldCount: 3,
    heldCount: 0,
    remainingCount: 7,
    isSoldOut: false,
    totalTickets: 10,
    tierBreakdown: [
      {
        tierId: 'general',
        name: 'General',
        limit: 50,
        ticketCount: 37,
        grossCents: 5000,
        netCents: 4725,
        quantity: 2,
      },
      {
        tierId: 'sliding',
        name: 'Pay what you can',
        ticketCount: 1,
        grossCents: 0,
        netCents: 0,
        quantity: 0,
      },
      {
        tierId: 'patron',
        name: 'Patron',
        ticketCount: 1,
        grossCents: 0,
        netCents: 0,
        quantity: 0,
      },
    ],
    purchases: [
      {
        id: purchaseId,
        userId,
        userName: 'Test User',
        userEmail: 'test@example.com',
        quantity: 2,
        amount: 5000,
        tier: 'general',
        tierName: 'General',
        status: 'completed',
        createdAt: 1700000000000,
        tickets: [
          {
            id: 'ticket-1' as Id<'tickets'>,
            status: 'valid',
            tier: 'general',
            tierName: 'General',
          },
          {
            id: 'ticket-2' as Id<'tickets'>,
            status: 'used',
            tier: 'general',
            tierName: 'General',
          },
        ],
      },
    ],
    salesByDay: [
      {date: '2026-01-13', quantity: 1},
      {date: '2026-01-14', quantity: 2},
    ],
    revenue: {
      grossCents: 5000,
      processingFeeCents: 175,
      platformFeeCents: 100,
      refundedCents: 0,
      lostProcessingFeeCents: 0,
      netCents: 4725,
    },
    checkInStats: {
      checkedIn: 1,
      checkInRate: 0.33,
      buckets: [{time: 1748822400000, count: 1}],
    },
    resaleMetrics: {
      totalListings: 0,
      activeListings: 0,
      pendingListings: 0,
      completedResales: 0,
      cancelledListings: 0,
      totalRefundedToSellersCents: 0,
      totalResaleFeesCents: 0,
      totalLostProcessingFeesCents: 0,
      notificationSubscribers: 0,
    },
    resaleListings: [],
  };

  function emitQueryData(queryRef: unknown, value: unknown): void {
    for (const sub of activeSubscriptions) {
      if (functionReferenceMatches(sub.queryFn, queryRef)) {
        sub.onData(value);
      }
    }
  }

  function emitQueryError(queryRef: unknown, error: Error): void {
    for (const sub of activeSubscriptions) {
      if (functionReferenceMatches(sub.queryFn, queryRef)) {
        sub.onError(error);
      }
    }
  }

  async function pushManagementData(data: FullMockData): Promise<void> {
    currentManagementData = data;
    emitQueryData(api.events.management.getManagementSummary, summaryOf(data));
    emitQueryData(
      api.events.management.getManagementPurchases,
      purchasesOf(data),
    );
    emitQueryData(api.events.management.getManagementResale, resaleOf(data));
    await fixture.whenStable();
  }

  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.spyOn(toast, 'success').mockImplementation(() => '');
    vi.spyOn(toast, 'error').mockImplementation(() => '');
    vi.spyOn(toast, 'info').mockImplementation(() => '');

    marketingAnnouncementStatus = null;
    marketingRecipientCount = {
      count: 6,
      cappedAt500: false,
    };
    reminderAudienceData = {
      segment: 'approved_no_ticket',
      recipientCount: 4,
      missingOrganizer: false,
    };
    reminderAudienceError = null;
    guestsData = [];
    importedTicketsData = [];
    currentManagementData = mockData;
    summaryPending = false;
    activeSubscriptions = [];
    adminEventsServiceMock = {
      refundPayment: vi.fn().mockResolvedValue('succeeded'),
      forceRefundAll: vi.fn().mockResolvedValue('succeeded'),
      refundTicket: vi.fn().mockResolvedValue('succeeded'),
      getTicketPdf: vi
        .fn()
        .mockResolvedValue('data:application/pdf;base64,abc123'),
      sendTicketPurchaseReminder: vi.fn().mockResolvedValue({
        segment: 'approved_no_ticket',
        recipientCount: 4,
      }),
      updateResaleSettings: vi.fn().mockResolvedValue(undefined),
    };

    alertDialogServiceMock = {
      confirm: vi.fn(),
    };

    resaleServiceMock = {
      cancelResaleListing: vi.fn().mockResolvedValue(undefined),
    };
    settlementExportServiceMock = {
      export: vi.fn().mockResolvedValue(undefined),
    };

    const query = vi.fn(() => Promise.resolve(null));

    // Emissions are deferred to a microtask because injectQueries registers a
    // subscription in its active-key map only after onUpdate() returns; a
    // synchronous emission is dropped by its staleness guard. The real
    // ConvexReactClient also never emits synchronously, so deferral matches
    // production timing for injectQuery consumers too.
    const onUpdate = vi.fn(
      (
        queryFn: unknown,
        _args: unknown,
        onData: (value: unknown) => void,
        onError: (error: Error) => void,
      ) => {
        const sub = {queryFn, onData, onError};
        activeSubscriptions.push(sub);

        queueMicrotask(() => {
          if (!activeSubscriptions.includes(sub)) return;
          if (
            functionReferenceMatches(
              queryFn,
              api.events.management.getManagementSummary,
            )
          ) {
            if (!summaryPending) {
              onData(summaryOf(currentManagementData));
            }
            return;
          }
          if (
            functionReferenceMatches(
              queryFn,
              api.events.management.getManagementPurchases,
            )
          ) {
            onData(purchasesOf(currentManagementData));
            return;
          }
          if (
            functionReferenceMatches(
              queryFn,
              api.events.management.getManagementResale,
            )
          ) {
            onData(resaleOf(currentManagementData));
            return;
          }
          if (
            functionReferenceMatches(queryFn, api.events.guests.listByEvent)
          ) {
            onData(guestsData);
            return;
          }
          if (
            functionReferenceMatches(
              queryFn,
              api.events.imported_tickets.listByEvent,
            )
          ) {
            onData(importedTicketsData);
            return;
          }
          if (
            functionReferenceMatches(
              queryFn,
              api.events.reminders.getTicketReminderAudience,
            )
          ) {
            if (reminderAudienceError) onError(reminderAudienceError);
            else onData(reminderAudienceData);
            return;
          }
          if (
            functionReferenceMatches(queryFn, api.events.broadcasts.getAudience)
          ) {
            if (reminderAudienceError) onError(reminderAudienceError);
            else onData(defaultBroadcastAudience);
            return;
          }
          if (
            functionReferenceMatches(queryFn, api.events.broadcasts.listHistory)
          ) {
            onData([]);
            return;
          }
          if (
            functionReferenceMatches(
              queryFn,
              api.marketing.emails.getAnnouncementStatus,
            )
          ) {
            onData(marketingAnnouncementStatus);
            return;
          }
          onData(null);
        });

        return () => {
          activeSubscriptions = activeSubscriptions.filter((s) => s !== sub);
        };
      },
    );

    const action = vi.fn((actionFn: unknown) => {
      if (
        functionReferenceMatches(
          actionFn,
          api.marketing.emails.getRecipientCount,
        )
      ) {
        return Promise.resolve({
          ...marketingRecipientCount,
          directCount: marketingRecipientCount.count,
          trustLinkedCount: 0,
          totalCount: marketingRecipientCount.count,
        });
      }
      return Promise.resolve(undefined);
    });

    convexMock = createMockConvexClient();
    convexMock.query = query;
    convexMock.client.query = query;
    convexMock.onUpdate = onUpdate;
    convexMock.client.onUpdate = onUpdate;
    convexMock.mutation.mockResolvedValue({success: true, recipientCount: 3});
    convexMock.action = action;
    convexMock.client.action = action;
    convexMock.connectionState.mockReturnValue({
      hasInflightRequests: false,
      isWebSocketConnected: true,
      timeOfOldestInflightRequest: null,
      hasEverConnected: true,
      connectionCount: 1,
      connectionRetries: 0,
      inflightMutations: 0,
      inflightActions: 0,
    });

    await TestBed.configureTestingModule({
      imports: [EventManagement],
      providers: [
        {provide: AdminEventsService, useValue: adminEventsServiceMock},
        {
          provide: SettlementExportService,
          useValue: settlementExportServiceMock,
        },
        {provide: BraAlertDialogService, useValue: alertDialogServiceMock},
        {provide: ResaleService, useValue: resaleServiceMock},
        {provide: CONVEX, useValue: convexMock},
        provideRouter(
          [{path: 'events/:id/manage', component: EventManagement}],
          withComponentInputBinding(),
        ),
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: of(convertToParamMap({id: 'event1'})),
            queryParamMap: of(convertToParamMap({community: 'lot-45'})),
            // Mirror the real lazy-loaded tree for `/community-admin/events/:id/manage`:
            //   MainLayout('') → 'community-admin' → '' (guard wrapper) → 'events/:id/manage'
            // `section()` walks `pathFromRoot` looking for 'admin' or
            // 'community-admin', so the mock must expose the full chain
            // rather than only the immediate parent.
            pathFromRoot: [
              {routeConfig: null}, // root
              {routeConfig: {path: ''}}, // MainLayout
              {routeConfig: {path: 'community-admin'}}, // lazy segment
              {routeConfig: {path: ''}}, // guard wrapper
              {routeConfig: {path: 'events/:id/manage'}}, // this route
            ],
            parent: {
              routeConfig: {path: ''},
              parent: {
                routeConfig: {path: 'community-admin'},
              },
            },
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(EventManagement);
    fixture.componentRef.setInput('id', 'event1');
    await fixture.whenStable();

    harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      EventManagementHarness,
    );
  });

  it('should keep edit navigation within the community-admin section', () => {
    expect(fixture.componentInstance.editEventLink()).toEqual([
      '/community-admin',
      'events',
      'event1',
      'edit',
    ]);
    expect(fixture.componentInstance.section()).toBe('community-admin');
    expect(fixture.componentInstance.backLink()).toEqual([
      '/community-admin',
      'events',
    ]);
    expect(fixture.componentInstance.routeQueryParams()).toEqual({
      community: 'lot-45',
    });
  });

  it('should resolve to the admin section when mounted under /admin/*', async () => {
    // Independent TestBed instance with an `/admin`-shaped route tree.
    // Regression guard against the earlier `this.route.parent?.routeConfig?.path`
    // bug where the guard-wrapper parent node masked the actual admin segment.
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [EventManagement],
      providers: [
        {provide: AdminEventsService, useValue: adminEventsServiceMock},
        {
          provide: SettlementExportService,
          useValue: settlementExportServiceMock,
        },
        {provide: BraAlertDialogService, useValue: alertDialogServiceMock},
        {provide: ResaleService, useValue: resaleServiceMock},
        {provide: CONVEX, useValue: convexMock},
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: of(convertToParamMap({id: 'event1'})),
            queryParamMap: of(convertToParamMap({community: 'lot-45'})),
            pathFromRoot: [
              {routeConfig: null},
              {routeConfig: {path: ''}},
              {routeConfig: {path: 'admin'}},
              {routeConfig: {path: ''}},
              {routeConfig: {path: 'events/:id/manage'}},
            ],
            parent: {
              routeConfig: {path: ''},
              parent: {routeConfig: {path: 'admin'}},
            },
          },
        },
      ],
    }).compileComponents();

    const adminFixture = TestBed.createComponent(EventManagement);
    adminFixture.componentRef.setInput('id', 'event1');
    await adminFixture.whenStable();

    expect(adminFixture.componentInstance.section()).toBe('admin');
    expect(adminFixture.componentInstance.editEventLink()).toEqual([
      '/admin',
      'events',
      'event1',
      'edit',
    ]);
    expect(adminFixture.componentInstance.backLink()).toEqual([
      '/admin',
      'communities',
    ]);
    expect(adminFixture.componentInstance.routeQueryParams()).toBeNull();
  });

  it('updates sales, purchases, check-ins and pricing when new data arrives', async () => {
    expect(await harness.getTicketsSoldText()).toContain('3 / 10');
    expect(await harness.getPurchaseCountText()).toBe('1');
    expect(await harness.getTierPricingCardCount()).toBe(2);

    const updated = structuredClone(mockData);
    updated.soldCount = 5;
    updated.remainingCount = 5;
    updated.checkInStats = {checkedIn: 2, checkInRate: 0.4, buckets: []};
    updated.purchases = [
      ...updated.purchases,
      {...updated.purchases[0], id: 'order2' as typeof purchaseId},
    ];
    updated.tierPricingStats = updated.tierPricingStats.slice(0, 1);
    await pushManagementData(updated);

    expect(await harness.getTicketsSoldText()).toContain('5 / 10');
    expect(await harness.getPurchaseCountText()).toBe('2');
    expect(await harness.getCheckedInCountText()).toContain('2 / 5');
    expect(await harness.getTierPricingCardCount()).toBe(1);
  });

  describe('ticket tiers summary', () => {
    it('renders one row per tier in the order given, with the limit when set', async () => {
      expect(await harness.getTicketTierNames()).toEqual([
        'General',
        'Pay what you can',
        'Patron',
      ]);
      expect(await harness.getTicketTierSoldText('General')).toBe('37 / 50');
      expect(await harness.getTicketTierSoldText('Patron')).toBe('1');
    });

    it('shows revenue for each tier in the analytics tab', async () => {
      const generalRevenue = await harness.getRevenueTierText('General');
      expect(generalRevenue).toContain('Qty 2');
      expect(generalRevenue).toContain('$50.00');
      expect(await harness.getRevenueTierText('Patron')).toContain('Qty 0');
    });

    it('shows the tier name, not the tier id, on the purchase row', async () => {
      const named = structuredClone(mockData);
      named.purchases[0].tier = 'tier-7f2c';
      named.purchases[0].tierName = 'Early bird';

      await pushManagementData(named);

      await harness.clickTab('buyers');
      expect(await harness.getPurchaseStatusText(purchaseId)).toBe(
        'Early bird',
      );
    });
  });

  describe('sales status banner', () => {
    it('says sales are stopped, not sold out, when every tier is stopped', async () => {
      const stopped = structuredClone(mockData);
      stopped.event.ticketTiers = stopped.event.ticketTiers.map((tier) => ({
        ...tier,
        salesStopped: true,
      }));
      stopped.remainingCount = 0;
      stopped.isSoldOut = true;

      await pushManagementData(stopped);

      expect(await harness.getAllTiersStoppedBannerText()).toMatch(
        /sales stopped/i,
      );
      expect(await harness.getInventoryStatusText()).toContain('7 remaining');
    });

    it('shows no stopped banner while any tier is on sale', async () => {
      const partly = structuredClone(mockData);
      partly.event.ticketTiers = partly.event.ticketTiers.map((tier, i) =>
        i === 0 ? {...tier, salesStopped: true} : tier,
      );

      await pushManagementData(partly);

      expect(await harness.getAllTiersStoppedBannerText()).toBeNull();
    });
  });

  it('should surface explicit large-event limits instead of the generic load error', async () => {
    emitQueryError(
      api.events.management.getManagementSummary,
      new ConvexError({
        code: 'MANAGEMENT_DATA_TOO_LARGE',
        message:
          'Event management tickets exceed the supported limit of 10000 records. Admin metrics would be incomplete, so loading has been blocked.',
      }),
    );
    await fixture.whenStable();

    const errorAlertText = (await harness.getManagementLoadErrorText()) ?? '';
    expect(fixture.componentInstance.management.summary()).toBeNull();
    expect(fixture.componentInstance.management.guests()).toEqual([]);
    expect(fixture.componentInstance.errorMessage()).toBe(
      'Event management tickets exceed the supported limit of 10000 records. Admin metrics would be incomplete, so loading has been blocked.',
    );
    expect(errorAlertText).toContain('10000');
    expect(errorAlertText).not.toContain("couldn't load this event");
    expect(await harness.hasManagementRetryButton()).toBe(false);
  });

  it('should tell a signed-in user without manage access that they lack access', async () => {
    emitQueryError(
      api.events.management.getManagementSummary,
      new ConvexError({code: 'FORBIDDEN', message: 'Unauthorized'}),
    );
    await fixture.whenStable();

    const errorAlertText = (await harness.getManagementLoadErrorText()) ?? '';
    expect(errorAlertText).toMatch(/don.t have access/i);
    expect(errorAlertText).not.toContain('refresh to try again');
    expect(await harness.hasManagementRetryButton()).toBe(false);
  });

  it('offers a retry button on transient subscription failures and recovers on click', async () => {
    emitQueryError(
      api.events.management.getManagementSummary,
      new Error('Transient timeout'),
    );
    await fixture.whenStable();

    expect(await harness.getManagementLoadErrorText()).toContain(
      "couldn't load this event",
    );
    expect(await harness.hasManagementRetryButton()).toBe(true);

    await harness.clickManagementRetryButton();
    await fixture.whenStable();

    expect(await harness.getManagementLoadErrorText()).toBeNull();
    expect(await harness.getTicketsSoldText()).toBe('3 / 10');
  });

  it('links each section to its panel and opens only Analytics by default', async () => {
    for (const tab of [
      'analytics',
      'buyers',
      'guests',
      'resale',
      'email',
    ] as const) {
      const selected = tab === 'analytics';
      expect(await harness.getTabState(tab)).toEqual({
        controls: `panel-${tab}`,
        selected: String(selected),
        tabIndex: selected ? 0 : -1,
        labelledBy: `tab-${tab}`,
        panelIndex: selected ? 0 : -1,
        hidden: !selected,
      });
    }
  });

  it('keeps Analytics mounted when switching sections', async () => {
    await harness.clickTab('guests');
    expect((await harness.getTabState('analytics')).hidden).toBe(true);
    expect(await harness.getAnalyticsTabHarness()).not.toBeNull();
    await harness.clickTab('analytics');
    expect((await harness.getTabState('analytics')).hidden).toBe(false);
  });

  it('keeps the open section in the URL', async () => {
    const page = await RouterTestingHarness.create(
      '/events/event1/manage?community=lot-45&tab=guests',
    );
    const routed = await TestbedHarnessEnvironment.loader(
      page.fixture,
    ).getHarness(EventManagementHarness);
    expect((await routed.getTabState('guests')).selected).toBe('true');

    await routed.clickTab('buyers');
    await page.fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe(
      '/events/event1/manage?community=lot-45&tab=buyers',
    );

    await page.navigateByUrl('/events/event1/manage?tab=unknown');
    expect((await routed.getTabState('analytics')).selected).toBe('true');
  });

  it('should show count badges on buyers and guests tabs', async () => {
    expect(await harness.getTabBadgeText('buyers')).toBe('1');
    expect(await harness.getTabBadgeText('guests')).toBe('0');
  });

  describe('refund actions', () => {
    it('should open a confirmation dialog before refunding a payment', async () => {
      await harness.clickTab('buyers');
      await fixture.whenStable();

      await harness.clickRefundPaymentAction(purchaseId);

      expect(alertDialogServiceMock.confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          zTitle: 'Refund Payment',
          zOkText: 'Refund Payment',
          zOkDestructive: true,
          zMaskClosable: false,
        }),
      );
    });

    it('should refund a payment after confirmation', async () => {
      alertDialogServiceMock.confirm.mockImplementation(
        (config: {zOnOk?: (() => void | Promise<void>) | undefined}) => {
          void config.zOnOk?.();
        },
      );

      await harness.clickTab('buyers');
      await fixture.whenStable();

      await harness.clickRefundPaymentAction(purchaseId);
      await fixture.whenStable();

      expect(adminEventsServiceMock.refundPayment).toHaveBeenCalledWith(
        purchaseId,
      );
    });

    it('should give repeated purchase refund actions row-specific accessible names', async () => {
      await harness.clickTab('buyers');
      await fixture.whenStable();

      expect(await harness.getRefundPaymentActionAriaLabel(purchaseId)).toBe(
        'Refund payment for Test User, test@example.com, order ORDER1',
      );
      expect(await harness.getForceRefundAllActionAriaLabel(purchaseId)).toBe(
        'Force refund all tickets for Test User, test@example.com, order ORDER1',
      );
    });

    it('should open a confirmation dialog before force refunding all tickets', async () => {
      await harness.clickTab('buyers');
      await fixture.whenStable();

      await harness.clickForceRefundAllAction(purchaseId);

      expect(alertDialogServiceMock.confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          zTitle: 'Force Refund All',
          zOkText: 'Force Refund All',
          zOkDestructive: true,
          zMaskClosable: false,
        }),
      );
    });

    it('should force refund all tickets after confirmation', async () => {
      alertDialogServiceMock.confirm.mockImplementation(
        (config: {zOnOk?: (() => void | Promise<void>) | undefined}) => {
          void config.zOnOk?.();
        },
      );

      await harness.clickTab('buyers');
      await fixture.whenStable();

      await harness.clickForceRefundAllAction(purchaseId);
      await fixture.whenStable();

      expect(adminEventsServiceMock.forceRefundAll).toHaveBeenCalledWith(
        purchaseId,
      );
    });

    it('should keep force refund all enabled when a partial refund left used tickets behind', async () => {
      const partiallyRefundedData = structuredClone(mockData);
      const purchase = partiallyRefundedData.purchases[0];
      purchase.status = 'refunded';
      purchase.tickets[0].status = 'refunded';
      purchase.tickets[1].status = 'used';
      purchase.refundedAmountCents = 2500;

      await pushManagementData(partiallyRefundedData);
      await harness.clickTab('buyers');
      await fixture.whenStable();

      expect(await harness.hasForceRefundAllAction(purchaseId)).toBe(true);
      expect(await harness.isForceRefundAllActionDisabled(purchaseId)).toBe(
        false,
      );
    });

    it('should confirm force refund all with the remaining refundable balance', async () => {
      const partiallyRefundedData = structuredClone(mockData);
      const purchase = partiallyRefundedData.purchases[0];
      purchase.tickets[0].status = 'refunded';
      purchase.tickets[1].status = 'used';
      purchase.refundedAmountCents = 2500;

      await pushManagementData(partiallyRefundedData);
      await harness.clickTab('buyers');
      await fixture.whenStable();

      await harness.clickForceRefundAllAction(purchaseId);

      const lastConfirmCall = alertDialogServiceMock.confirm.mock.calls.at(
        -1,
      ) as unknown[] | undefined;
      const confirmOptions = lastConfirmCall?.[0] as
        {zDescription?: string} | undefined;
      expect(confirmOptions?.zDescription).toContain('$25.00');
    });

    it('should show no more than the balance left when refunding the last ticket', async () => {
      const partiallyRefundedData = structuredClone(mockData);
      const purchase = partiallyRefundedData.purchases[0];
      purchase.tickets[0].status = 'refunded';
      purchase.tickets[1].status = 'valid';
      // One $25 ticket, plus $10 sent back from Stripe without a ticket.
      purchase.refundedAmountCents = 3500;

      await pushManagementData(partiallyRefundedData);
      await harness.clickTab('buyers');
      await fixture.whenStable();

      await harness.clickRefundPaymentAction(purchaseId);
      await harness.clickPurchaseTicketsToggle(purchaseId);
      await harness.clickTicketRefund(purchase.tickets[1].id);

      expect(
        alertDialogServiceMock.confirm.mock.calls.map(
          ([options]: {zDescription?: string}[]) => options?.zDescription,
        ),
      ).toEqual([
        expect.stringContaining('Refund $15.00 to'),
        expect.stringContaining('Refund $15.00 for one ticket'),
      ]);
    });
  });

  it('should keep reminder send button disabled until form is valid', async () => {
    await harness.clickTab('buyers');
    await fixture.whenStable();

    expect(await harness.isReminderSendDisabled()).toBe(true);

    await harness.setReminderSubject('Reminder subject');
    await fillRichTextBody(
      fixture,
      'app-ticket-reminder-tab',
      'Reminder message body.',
    );
    await fixture.whenStable();

    expect(await harness.isReminderSendDisabled()).toBe(false);
  });

  it('should show reminder audience error when preview loading fails', async () => {
    // The reminder audience is a live subscription created at mount, so the
    // error must exist before the component subscribes — the old
    // reloadToken-driven refetch path no longer exists. Mount a fresh
    // component instead of mutating the shared fixture.
    reminderAudienceError = new Error('preview failed');

    const errorFixture = TestBed.createComponent(EventManagement);
    errorFixture.componentRef.setInput('id', 'event1');
    await errorFixture.whenStable();
    const errorHarness = await TestbedHarnessEnvironment.harnessForFixture(
      errorFixture,
      EventManagementHarness,
    );

    await errorHarness.clickTab('buyers');
    await errorFixture.whenStable();

    expect(await errorHarness.getReminderAudienceErrorText()).toMatch(
      /couldn.t load the reminder audience/i,
    );
    expect(await errorHarness.isReminderSendDisabled()).toBe(true);
  });

  describe('single ticket refunds', () => {
    it('should expand a multi-ticket purchase to show ticket rows', async () => {
      await harness.clickTab('buyers');
      await fixture.whenStable();

      expect(await harness.isPurchaseTicketsExpanded(purchaseId)).toBe(false);

      await harness.clickPurchaseTicketsToggle(purchaseId);
      await fixture.whenStable();

      expect(await harness.isPurchaseTicketsExpanded(purchaseId)).toBe(true);
    });

    it('should call payments.refundTicket when refunding a valid ticket', async () => {
      alertDialogServiceMock.confirm.mockImplementation(
        (config: {zOnOk?: (() => void | Promise<void>) | undefined}) => {
          void config.zOnOk?.();
        },
      );

      await harness.clickTab('buyers');
      await fixture.whenStable();
      await harness.clickPurchaseTicketsToggle(purchaseId);
      await fixture.whenStable();

      await harness.clickTicketRefund('ticket-1');
      await fixture.whenStable();

      expect(adminEventsServiceMock.refundTicket).toHaveBeenCalledWith(
        'ticket-1',
      );
    });

    it('should show non-refundable ticket status without refund action', async () => {
      await harness.clickTab('buyers');
      await fixture.whenStable();
      await harness.clickPurchaseTicketsToggle(purchaseId);
      await fixture.whenStable();

      expect(await harness.getTicketStatusText('ticket-2')).toContain('used');
      expect(await harness.hasTicketRefundButton('ticket-2')).toBe(false);
    });

    it('should give repeated ticket refund actions row-specific accessible names', async () => {
      await harness.clickTab('buyers');
      await fixture.whenStable();
      await harness.clickPurchaseTicketsToggle(purchaseId);
      await fixture.whenStable();

      expect(await harness.getTicketRefundAriaLabel('ticket-1')).toBe(
        'Refund ticket 1 for Test User, test@example.com, order ORDER1',
      );
    });

    it('should disable same-purchase refund controls while single-ticket refund is in flight', async () => {
      let resolveRefund: ((value: boolean) => void) | undefined;
      const pendingRefund = new Promise<boolean>((resolve) => {
        resolveRefund = resolve;
      });
      adminEventsServiceMock.refundTicket.mockReturnValueOnce(pendingRefund);

      alertDialogServiceMock.confirm.mockImplementation(
        (config: {zOnOk?: (() => void | Promise<void>) | undefined}) => {
          void config.zOnOk?.();
        },
      );

      await harness.clickTab('buyers');
      await fixture.whenStable();
      await harness.clickPurchaseTicketsToggle(purchaseId);
      await fixture.whenStable();

      await harness.clickTicketRefund('ticket-1');
      await Promise.resolve();
      await fixture.whenStable();

      expect(await harness.isTicketRefundDisabled('ticket-1')).toBe(true);
      expect(await harness.isRefundPaymentActionDisabled(purchaseId)).toBe(
        true,
      );
      expect(await harness.isForceRefundAllActionDisabled(purchaseId)).toBe(
        true,
      );

      resolveRefund?.(true);
      await Promise.resolve();
      await fixture.whenStable();
    });
  });

  describe('resale tab', () => {
    it('should not show resale badge when no active listings', async () => {
      expect(await harness.getResaleTabBadgeText()).toBeNull();
    });

    it('should show empty state in queue when no listings', async () => {
      await harness.clickTab('resale');
      await fixture.whenStable();

      expect(await harness.getResaleQueueCountText()).toBe('0 active');
      expect(await harness.getResaleListingRowCount()).toBe(0);
    });

    it('should show metrics with zero values by default', async () => {
      await harness.clickTab('resale');
      await fixture.whenStable();

      expect(await harness.getResaleCompletedCountText()).toBe('0');
      expect(await harness.getResaleNotificationSubsText()).toBe('0');
    });

    it('should not render negative zero for lost processing fees', async () => {
      await harness.clickTab('resale');
      await fixture.whenStable();

      expect(await harness.getResaleLostProcessingFeesText()).toBe('$0.00');
    });

    it('keeps resale off after failure and tracks the retry across tab changes', async () => {
      const update = adminEventsServiceMock.updateResaleSettings;
      const save = createDeferred<void>();
      const retry = createDeferred<void>();
      update
        .mockReturnValueOnce(save.promise)
        .mockReturnValueOnce(retry.promise);
      await harness.clickTab('resale');
      expect(await harness.isResaleToggleChecked()).toBe(false);

      // Both clicks reach the handler before Angular disables the switch.
      await parallel(() => [
        harness.clickResaleToggle(),
        harness.clickResaleToggle(),
      ]);
      expect(update).toHaveBeenCalledTimes(1);
      expect(update).toHaveBeenNthCalledWith(1, 'event1', {
        resaleEnabled: true,
      });
      expect(await harness.isResaleToggleDisabled()).toBe(true);
      expect(await harness.isResaleToggleChecked()).toBe(false);

      save.reject(new Error('Save failed'));
      await fixture.whenStable();
      expect(await harness.isResaleToggleDisabled()).toBe(false);
      expect(await harness.isResaleToggleChecked()).toBe(false);

      await harness.clickResaleToggle();
      expect(update).toHaveBeenNthCalledWith(2, 'event1', {
        resaleEnabled: true,
      });
      await harness.clickTab('analytics');
      await harness.clickTab('resale');
      expect(await harness.isResaleToggleDisabled()).toBe(true);
      expect(await harness.isResaleToggleChecked()).toBe(false);

      retry.resolve();
      await pushManagementData({
        ...mockData,
        event: {...mockData.event, resaleEnabled: true},
      });
      expect(await harness.isResaleToggleChecked()).toBe(true);
      expect(await harness.isResaleToggleDisabled()).toBe(false);
    });
  });

  describe('email tab', () => {
    it('should disable send when form is empty', async () => {
      await harness.clickTab('email');
      await fixture.whenStable();

      expect(await harness.isBroadcastSendDisabled()).toBe(true);
    });

    it('should show empty history', async () => {
      await harness.clickTab('email');
      await fixture.whenStable();

      expect(await harness.isBroadcastHistoryEmpty()).toBe(true);
    });

    it('should enable send when form is filled and recipients exist', async () => {
      await harness.clickTab('email');
      await fixture.whenStable();

      await harness.setBroadcastSubject('Test Subject');
      await fillRichTextBody(
        fixture,
        'app-broadcast-email-tab',
        'Test Message Body',
      );
      await fixture.whenStable();

      expect(await harness.isBroadcastSendDisabled()).toBe(false);
    });
  });

  describe('settlement report', () => {
    it('should show visible feedback after exporting a settlement report', async () => {
      const analyticsHarness = await harness.getAnalyticsTabHarness();
      expect(analyticsHarness).not.toBeNull();

      await analyticsHarness!.clickSettlementReport();
      await fixture.whenStable();

      expect(settlementExportServiceMock.export).toHaveBeenCalledOnce();
      expect(toast.success).toHaveBeenCalledWith(
        expect.stringMatching(/report download started/i),
      );
    });

    it('should show a visible error when settlement export fails', async () => {
      settlementExportServiceMock.export.mockRejectedValueOnce(
        new Error('PDF failed'),
      );
      const analyticsHarness = await harness.getAnalyticsTabHarness();
      expect(analyticsHarness).not.toBeNull();

      await analyticsHarness!.clickSettlementReport();
      await fixture.whenStable();

      expect(toast.error).toHaveBeenCalledWith(
        expect.stringMatching(/failed to export/i),
      );
    });

    it('should not silently no-op when settlement data is not ready', async () => {
      vi.mocked(toast.error).mockClear();
      summaryPending = true;

      const pendingFixture = TestBed.createComponent(EventManagement);
      pendingFixture.componentRef.setInput('id', 'event1');
      pendingFixture.detectChanges();

      await pendingFixture.componentInstance.exportSettlementReport();

      expect(settlementExportServiceMock.export).not.toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringMatching(/still loading/i),
      );

      pendingFixture.destroy();
    });
  });

  describe('resale tab with active listings', () => {
    const listingId =
      'listing1' as EventManagementResale['resaleListings'][number]['_id'];
    const sellerId =
      'seller1' as EventManagementResale['resaleListings'][number]['sellerId'];
    const ticketId =
      'ticket1' as EventManagementResale['resaleListings'][number]['ticketId'];

    const mockDataWithResale: FullMockData = {
      ...mockData,
      event: {
        ...mockData.event,
        resaleEnabled: true,
        resaleFeePct: 4.2,
      },
      resaleMetrics: {
        totalListings: 3,
        activeListings: 1,
        pendingListings: 1,
        completedResales: 2,
        cancelledListings: 0,
        totalRefundedToSellersCents: 4800,
        totalResaleFeesCents: 210,
        totalLostProcessingFeesCents: 145,
        notificationSubscribers: 5,
      },
      resaleListings: [
        {
          _id: listingId,
          _creationTime: 1700000000000,
          ticketId,
          eventId,
          sellerId,
          sellerName: 'Jane Doe',
          sellerEmail: 'jane@example.com',
          status: 'listed',
        },
      ],
    };

    beforeEach(async () => {
      await pushManagementData(mockDataWithResale);
      await fixture.whenStable();
    });

    it('should show resale tab badge with active listing count', async () => {
      // 1 listed + 0 pending in our mock = 1
      expect(await harness.getResaleTabBadgeText()).toBe('1');
    });

    it('should show resale toggle as on', async () => {
      await harness.clickTab('resale');
      await fixture.whenStable();

      expect(await harness.isResaleToggleChecked()).toBe(true);
    });

    it('should show listing rows in queue', async () => {
      await harness.clickTab('resale');
      await fixture.whenStable();

      expect(await harness.getResaleListingRowCount()).toBeGreaterThanOrEqual(
        1,
      );
    });

    it('should show metrics with correct values', async () => {
      await harness.clickTab('resale');
      await fixture.whenStable();

      expect(await harness.getResaleCompletedCountText()).toBe('2');
      expect(await harness.getResaleNotificationSubsText()).toBe('5');
    });

    it('should show queue count as active', async () => {
      await harness.clickTab('resale');
      await fixture.whenStable();

      expect(await harness.getResaleQueueCountText()).toBe('1 active');
    });
  });

  describe('check-in stats card and chart', () => {
    const mockDataWithCheckIn: FullMockData = {
      ...mockData,
      soldCount: 20,
      checkInStats: {
        checkedIn: 5,
        checkInRate: 0.25,
        buckets: [
          {time: 1748822400000, count: 3},
          {time: 1748823300000, count: 2},
        ],
      },
    };

    beforeEach(async () => {
      await pushManagementData(mockDataWithCheckIn);
      await fixture.whenStable();
    });

    it('should render checked-in count as checkedIn / soldCount', async () => {
      expect(await harness.getCheckedInCountText()).toContain('5 / 20');
    });

    it('should show correct percentage in the badge', async () => {
      expect(await harness.getCheckInPercentageText()).toBe('25%');
    });

    it('should show correct remaining count in not-yet-scanned message', async () => {
      expect(await harness.getCheckInNotScannedText()).toContain(
        '15 not yet scanned',
      );
    });
  });

  it('hides the previous event while the next summary is loading', async () => {
    expect(await harness.getTierPricingCardCount()).toBe(2);
    fixture.componentRef.setInput('id', 'event2');
    expect(fixture.componentInstance.isLoading()).toBe(true);
    await fixture.whenStable();
    expect(await harness.getTierPricingCardCount()).toBe(0);

    const next = structuredClone(mockData);
    next.event._id = 'event2' as typeof eventId;
    next.tierPricingStats = next.tierPricingStats.slice(0, 1);
    await pushManagementData(next);
    expect(fixture.componentInstance.isLoading()).toBe(false);
    expect(await harness.getTierPricingCardCount()).toBe(1);
  });

  describe('viewTicket', () => {
    const pdfDataUrl = 'data:application/pdf;base64,abc123';

    it('should open the ticket PDF in a preview popup', async () => {
      await harness.clickTab('buyers');
      await fixture.whenStable();

      const previewSpy = vi
        .spyOn(TestBed.inject(BrowserPlatformService), 'openPdfPreview')
        .mockReturnValue(true);

      await harness.clickViewTicketAction(purchaseId);
      await fixture.whenStable();

      expect(previewSpy).toHaveBeenCalledWith(pdfDataUrl, 'Ticket PDF');
      expect(toast.error).not.toHaveBeenCalled();
    });

    it('should toast an error when popup is blocked without replacing page content', async () => {
      await harness.clickTab('buyers');
      await fixture.whenStable();

      const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);

      await harness.clickViewTicketAction(purchaseId);
      await fixture.whenStable();

      expect(toast.error).toHaveBeenCalledWith(
        expect.stringContaining('popup blocked'),
      );
      // PDF failures must NOT replace the management page content via errorMessage
      expect(fixture.componentInstance.errorMessage()).toBeNull();

      openSpy.mockRestore();
    });

    it('should toast an error when PDF generation fails without replacing page content', async () => {
      await harness.clickTab('buyers');
      await fixture.whenStable();

      adminEventsServiceMock.getTicketPdf.mockRejectedValue(
        new Error('PDF failed'),
      );

      await harness.clickViewTicketAction(purchaseId);
      await fixture.whenStable();

      expect(toast.error).toHaveBeenCalledWith(
        expect.stringMatching(/failed to generate/i),
      );
      expect(fixture.componentInstance.errorMessage()).toBeNull();
    });
  });
});

// ── Pure-function tests — no TestBed required ──────────────────────────────

describe('computePayoutStatus', () => {
  const baseEvent = {
    status: 'published' as const,
    date: '2025-01-10',
  };

  it('returns null when event is cancelled', () => {
    expect(computePayoutStatus({...baseEvent, status: 'cancelled'})).toBeNull();
  });

  it('returns {state: "paid"} with a Date when paidOutAt is set', () => {
    const paidOutAt = new Date(2025, 0, 15).getTime(); // Jan 15 2025
    const result = computePayoutStatus({...baseEvent, paidOutAt});
    expect(result).toEqual({state: 'paid', date: new Date(paidOutAt)});
  });

  it('returns {state: "pre-event"} when the current time is before the event date', () => {
    // Event is in the future relative to the injected `now`
    const futureEvent = {...baseEvent, date: '2030-06-15'};
    const now = new Date(2030, 5, 14); // June 14 2030 — one day before the event
    expect(computePayoutStatus(futureEvent, now)).toEqual({state: 'pre-event'});
  });

  it('returns {state: "pending"} when within 3 days after the event', () => {
    // Legacy date-only event date resolves to Jan 10 midnight in the event timezone.
    const now = new Date('2025-01-12T08:00:00.000Z');
    const result = computePayoutStatus({...baseEvent, date: '2025-01-10'}, now);
    expect(result).not.toBeNull();
    expect(result?.state).toBe('pending');
    if (result?.state === 'pending') {
      const expectedPayoutDate = new Date(
        new Date('2025-01-10T08:00:00.000Z').getTime() + 3 * 86400000,
      );
      expect(result.payoutDate).toEqual(expectedPayoutDate);
    }
  });

  it('returns {state: "error"} for invalid event dates', () => {
    expect(
      computePayoutStatus({...baseEvent, date: '2025-02-31'}, new Date()),
    ).toEqual({state: 'error'});
  });

  it('returns {state: "error"} for a corrupt endDate rather than keying off the start', () => {
    // A valid past start with a malformed end must fail closed — surfacing an
    // error state, never a start-based "processing" that would release funds.
    const result = computePayoutStatus(
      {
        status: 'published',
        date: '2025-01-01T20:00:00.000Z',
        endDate: '2025-02-31T20:00:00.000Z',
      },
      new Date('2025-06-01T00:00:00.000Z'),
    );
    expect(result).toEqual({state: 'error'});
  });

  it('returns {state: "pending"} at the boundary (exactly 3 days have not elapsed yet)', () => {
    // Event: Jan 10 midnight; payoutDate: Jan 13 midnight; now: just before Jan 13 midnight
    const eventDate = new Date(2025, 0, 10);
    const justBeforePayoutDate = new Date(
      eventDate.getTime() + 3 * 86400000 - 1,
    );
    const result = computePayoutStatus(
      {...baseEvent, date: eventDate.toISOString()},
      justBeforePayoutDate,
    );
    expect(result?.state).toBe('pending');
  });

  it('returns {state: "processing"} exactly at the payout date boundary', () => {
    // now === payoutDate: the window has closed
    const eventDate = new Date(2025, 0, 10);
    const exactPayoutDate = new Date(eventDate.getTime() + 3 * 86400000);
    const result = computePayoutStatus(
      {...baseEvent, date: eventDate.toISOString()},
      exactPayoutDate,
    );
    expect(result?.state).toBe('processing');
  });

  it('keys the payout window off endDate for a running multi-day event', () => {
    const multiDay = {
      status: 'published' as const,
      date: '2025-01-01T20:00:00.000Z',
      endDate: '2025-01-08T20:00:00.000Z',
    };
    // Three days after the start but before the end: still pre-payout, even
    // though the naive start+delay window would already be "processing".
    expect(
      computePayoutStatus(multiDay, new Date('2025-01-04T20:00:00.000Z')),
    ).toEqual({state: 'pre-event'});
    // Four days after the end: the window has fully elapsed.
    expect(
      computePayoutStatus(multiDay, new Date('2025-01-12T20:00:00.000Z')),
    ).toEqual({state: 'processing'});
  });
});
