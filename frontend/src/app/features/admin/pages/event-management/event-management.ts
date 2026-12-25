import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import {DatePipe} from '@angular/common';
import {ActivatedRoute, RouterLink} from '@angular/router';
import {toSignal} from '@angular/core/rxjs-interop';
import {ConvexError} from 'convex/values';
import {injectQueries, injectQuery, skipToken} from 'convex-angular';
import {api} from '@convex/_generated/api';
import {type Id} from '@convex/_generated/dataModel';
import {PAYOUT_DELAY_DAYS} from '@shared/constants';
import {eventEndInstantMs} from '@shared/event-time';
import {
  AdminEventsService,
  type ResaleSettingsUpdate,
  type TicketSalesStatus,
} from '@/features/admin/services/admin-events.service';
import {SettlementExportService} from '@/features/admin/services/settlement-export.service';
import {
  getManagementAccessDeniedMessage,
  getManagementDataTooLargeMessage,
} from '@/features/admin/utils/management-data-errors';
import {type SettlementExportInput} from '../../models/event-management.model';
import {ZardAlertComponent} from '@ui/components/primitives/alert/alert.component';
import {
  ZardTabListDirective,
  ZardTabTriggerDirective,
} from '@ui/components/primitives/tabs/tabs.component';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardCardComponent} from '@ui/components/primitives/card/card.component';
import {ZardProgressBarComponent} from '@ui/components/primitives/progress-bar/progress-bar.component';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {ZardSkeletonComponent} from '@ui/components/primitives/skeleton/skeleton.component';
import {EmptyStateComponent} from '@ui/components/primitives/empty-state/empty-state.component';
import {BraInventoryMeterComponent} from '@ui/components/composites/inventory-meter/inventory-meter.component';
import {EventAnalyticsTabComponent} from '@/features/admin/components/event-analytics-tab/event-analytics-tab.component';
import {BroadcastEmailTabComponent} from '@/features/admin/components/broadcast-email-tab/broadcast-email-tab.component';
import {MarketingAnnouncementCardComponent} from '@/features/admin/components/marketing-announcement-card/marketing-announcement-card.component';
import {EventManagementBuyersTabComponent} from './components/event-management-buyers-tab/event-management-buyers-tab.component';
import {EventManagementGuestsTabComponent} from './components/event-management-guests-tab/event-management-guests-tab.component';
import {EventManagementResaleTabComponent} from './components/event-management-resale-tab/event-management-resale-tab.component';
import {logger} from '@/utils/logger';
import {toast} from 'ngx-sonner';
import {EventDatePipe} from '@/utils/event-date.pipe';
import {EVENT_VISIBILITY} from '@shared/domain/event-visibility';
import {
  areAllTicketTierSalesStopped,
  hasVettedOnlyTier,
} from '@shared/domain/ticket-tier';

const TIER_PRICING_STATS_ERROR_MESSAGE =
  'Pricing cards are temporarily unavailable. Try refreshing the page.';

export type PayoutStatusResult =
  | {state: 'pre-event'}
  | {state: 'pending'; payoutDate: Date}
  | {state: 'processing'}
  | {state: 'paid'; date: Date}
  | {state: 'error'};

/**
 * Pure function that computes the payout status for an event.
 * Extracted for testability — the component's `payoutStatus` computed signal calls this.
 *
 * Returns `null` when the event is cancelled (no payout applies). Returns
 * `{state: 'error'}` when the event's date/endDate cannot be parsed, so
 * corrupt payout data surfaces to the admin instead of silently reading as
 * "nothing to pay out."
 */
export function computePayoutStatus(
  event: {
    status?: string;
    paidOutAt?: number;
    date: string;
    endDate?: string;
  },
  now = new Date(),
): PayoutStatusResult | null {
  if (event.status === 'cancelled') return null;

  if (event.paidOutAt) {
    return {state: 'paid', date: new Date(event.paidOutAt)};
  }

  // The payout window opens PAYOUT_DELAY_DAYS after the event is OVER — its
  // endDate when set — matching the backend eligibility, so a running
  // multi-day event still reads as pre-payout.
  const eventEndMs = eventEndInstantMs(event.date, event.endDate);
  if (eventEndMs === null) return {state: 'error'};
  const eventEnd = new Date(eventEndMs);

  if (now < eventEnd) {
    return {state: 'pre-event'};
  }

  const payoutDate = new Date(
    eventEnd.getTime() + PAYOUT_DELAY_DAYS * 86400000,
  );
  if (now < payoutDate) {
    return {state: 'pending', payoutDate};
  }

  return {state: 'processing'};
}

function getManagementLoadErrorMessage(error: unknown): string | null {
  if (!(error instanceof ConvexError)) {
    return null;
  }

  return (
    getManagementDataTooLargeMessage(error) ??
    getManagementAccessDeniedMessage(error)
  );
}

@Component({
  selector: 'app-event-management',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ZardTabListDirective,
    ZardTabTriggerDirective,
    RouterLink,
    EventDatePipe,
    ZardAlertComponent,
    ZardButtonComponent,
    ZardCardComponent,
    ZardProgressBarComponent,
    ZardIconComponent,
    ZardSkeletonComponent,
    EmptyStateComponent,
    BraInventoryMeterComponent,
    EventAnalyticsTabComponent,
    BroadcastEmailTabComponent,
    MarketingAnnouncementCardComponent,
    EventManagementBuyersTabComponent,
    EventManagementGuestsTabComponent,
    EventManagementResaleTabComponent,
  ],
  providers: [DatePipe],
  templateUrl: './event-management.html',
  styleUrl: './event-management.css',
})
export class EventManagement {
  private adminEventsService = inject(AdminEventsService);
  private settlementExportService = inject(SettlementExportService);
  private route = inject(ActivatedRoute);
  private datePipe = inject(DatePipe);
  private readonly queryParamMap = toSignal(this.route.queryParamMap, {
    requireSync: true,
  });

  readonly id = input<string | undefined>();
  private readonly eventId = computed(() => this.id() ?? null);

  /**
   * EventManagement is used under both `/admin` and `/community-admin`.
   * Community admins must never navigate into `/admin/*` routes (adminGuard → /).
   *
   * Route tree (for `/admin/events/:id/manage`):
   *   MainLayout('')  →  'admin' (lazy)  →  '' (guard wrapper)  →  'events/:id/manage'
   *
   * `this.route.parent` is the guard wrapper (`path === ''`), NOT 'admin'.
   * Scan `pathFromRoot` so the match works regardless of how deep the
   * wrapper chain is.
   */
  readonly section = computed<'admin' | 'community-admin'>(() => {
    for (const segment of this.route.pathFromRoot) {
      const path = segment.routeConfig?.path;
      if (path === 'admin') return 'admin';
      if (path === 'community-admin') return 'community-admin';
    }
    return 'community-admin';
  });

  readonly editEventLink = computed(() => {
    const eventId = this.eventId();
    const base = this.section() === 'admin' ? '/admin' : '/community-admin';
    if (!eventId) {
      return this.section() === 'admin'
        ? (['/admin', 'communities'] as const)
        : (['/community-admin', 'events'] as const);
    }
    return [base, 'events', eventId, 'edit'] as const;
  });

  /**
   * Back-link target for error/header navigation. Root-admin users reach
   * this page via `/admin/events/:id/manage` and expect to return to the
   * admin communities list; community admins return to the events list.
   */
  readonly backLink = computed(() =>
    this.section() === 'admin'
      ? (['/admin', 'communities'] as const)
      : (['/community-admin', 'events'] as const),
  );

  readonly routeQueryParams = computed(() => {
    if (this.section() !== 'community-admin') {
      return null;
    }

    const community = this.queryParamMap().get('community');
    return community ? {community} : null;
  });

  /**
   * Live Convex subscriptions for all five gated event-management surfaces.
   * Keeping every surface on reactive queries lets Convex update the entire
   * page to the same database snapshot simultaneously (matching the live
   * check-in strip, activity feed, roster, and email tabs).
   */
  private readonly managementQueries = injectQueries(
    () => {
      const rawId = this.eventId();
      if (!rawId) {
        return {
          summary: skipToken,
          purchases: skipToken,
          resale: skipToken,
          guests: skipToken,
          importedTickets: skipToken,
        };
      }
      const args = {eventId: rawId as Id<'events'>};
      return {
        summary: {query: api.events.management.getManagementSummary, args},
        purchases: {query: api.events.management.getManagementPurchases, args},
        resale: {query: api.events.management.getManagementResale, args},
        guests: {query: api.events.guests.listByEvent, args},
        importedTickets: {
          query: api.events.imported_tickets.listByEvent,
          args,
        },
      };
    },
    {
      onError: (key, error) => {
        logger.error(`Failed to load event management ${key}`, error);
      },
    },
  );

  // Subscribed once the summary resolves, whatever the tiers' current pricing:
  // a tier switched from range to fixed still has buyer-chosen sales, and the
  // backend decides per order. Kept outside `managementQueries` so a failure
  // degrades to a non-blocking warning banner instead of hiding the page.
  private readonly tierPricingStatsQuery = injectQuery(
    api.events.pricing.getEventTierPricingStats,
    () => {
      const eventId = this.summary()?.event._id;
      return eventId ? {eventId} : skipToken;
    },
    {
      onError: (error) => {
        logger.error('Failed to load tier pricing stats', error);
      },
    },
  );

  readonly tierPricingStatsError = computed(() =>
    this.tierPricingStatsQuery.error()
      ? TIER_PRICING_STATS_ERROR_MESSAGE
      : null,
  );

  readonly tierPricingStats = computed(() => {
    if (!this.tierPricingStatsQuery.isSuccess()) return [];
    return this.tierPricingStatsQuery.data()?.tiers ?? [];
  });

  /**
   * Error state — true when any management surface is in an error state. Every
   * surface is a gated admin read; a failure on any one of them must surface as
   * an error instead of silently rendering empty tabs (the imported-tickets
   * subscription included, so a failed load doesn't silently hide external
   * buyers).
   */
  readonly hasLoadError = computed(() => {
    const errors = this.managementQueries.errors();
    return (
      errors.summary != null ||
      errors.purchases != null ||
      errors.resale != null ||
      errors.guests != null ||
      errors.importedTickets != null
    );
  });

  /**
   * Summary accessor — gates the whole page. Guards against stale results
   * preserved by `injectQueries` while transitioning between events.
   */
  readonly summary = computed(() => {
    const eventId = this.eventId();
    if (!eventId || this.managementQueries.statuses().summary !== 'success') {
      return null;
    }
    const result = this.managementQueries.results().summary;
    return result && result.event._id === eventId ? result : null;
  });

  private readonly purchasesPayload = computed(() => {
    const eventId = this.eventId();
    if (!eventId || this.managementQueries.statuses().purchases !== 'success') {
      return null;
    }
    const result = this.managementQueries.results().purchases;
    return result && result.event._id === eventId ? result : null;
  });

  private readonly resalePayload = computed(() => {
    const eventId = this.eventId();
    if (!eventId || this.managementQueries.statuses().resale !== 'success') {
      return null;
    }
    const result = this.managementQueries.results().resale;
    return result && result.event._id === eventId ? result : null;
  });

  /** Purchases accessor (defaults to empty purchases payload) */
  readonly purchases = computed(() => this.purchasesPayload()?.purchases ?? []);

  /** Resale listings accessor */
  readonly resaleListings = computed(
    () => this.resalePayload()?.resaleListings ?? [],
  );

  /** Resale metrics accessor */
  readonly resaleMetrics = computed(
    () => this.resalePayload()?.resaleMetrics ?? null,
  );

  /** Guests accessor */
  readonly guests = computed(() => {
    const eventId = this.eventId();
    if (!eventId || this.managementQueries.statuses().guests !== 'success') {
      return [];
    }
    const rows = this.managementQueries.results().guests ?? [];
    return rows.every((guest) => guest.eventId === eventId) ? rows : [];
  });

  /** Imported external ticket-holders accessor (live subscription). */
  readonly importedTickets = computed(() => {
    const eventId = this.eventId();
    if (
      !eventId ||
      this.managementQueries.statuses().importedTickets !== 'success'
    ) {
      return [];
    }
    const rows = this.managementQueries.results().importedTickets ?? [];
    return rows.every((entry) => entry.eventId === eventId) ? rows : [];
  });

  /** Loading state for the primary dashboard (summary). */
  readonly isLoading = computed(() => {
    if (!this.eventId()) return false;
    const status = this.managementQueries.statuses().summary;
    return status === undefined || status === 'pending';
  });

  /** Loading state for guests specifically. */
  readonly isLoadingGuests = computed(() => {
    if (!this.eventId()) return false;
    const status = this.managementQueries.statuses().guests;
    return status === undefined || status === 'pending';
  });

  /** Writable signal for action-triggered errors (e.g., status update, PDF generation) */
  private readonly actionError = signal<string | null>(null);

  /**
   * Combined error state: action errors + load errors from any of the five
   * management queries. The first structured `MANAGEMENT_DATA_TOO_LARGE`
   * or `FORBIDDEN` message wins because it is more actionable than the
   * generic "refresh to try again" fallback. Load errors are logged once each
   * by the `onError` callback, not here.
   */
  readonly errorMessage = computed(() => {
    // Action errors take priority (more recent/relevant)
    const action = this.actionError();
    if (action) return action;

    const errors = this.managementQueries.errors();
    const queryErrors: unknown[] = [
      errors.summary,
      errors.purchases,
      errors.resale,
      errors.guests,
      errors.importedTickets,
    ];

    for (const error of queryErrors) {
      if (!error) continue;
      const structuredMessage = getManagementLoadErrorMessage(error);
      if (structuredMessage) return structuredMessage;
    }

    if (queryErrors.some((error) => error != null)) {
      return "couldn't load this event. refresh to try again";
    }

    return null;
  });

  /** Active tab in the management view */
  readonly activeTab = signal<
    'analytics' | 'buyers' | 'guests' | 'resale' | 'email'
  >('analytics');

  readonly isGeneratingSettlement = signal<boolean>(false);
  readonly isSettlementExportReady = computed(
    () =>
      !!this.summary() && !!this.purchasesPayload() && !!this.resalePayload(),
  );

  readonly checkInPercentage = computed(() => {
    const s = this.summary();
    if (!s) return 0;
    return Math.round(s.checkInStats.checkInRate * 100);
  });

  readonly notYetScannedCount = computed(() => {
    const s = this.summary();
    if (!s) return 0;
    return Math.max(0, s.soldCount - s.checkInStats.checkedIn);
  });

  /** Total purchase count — used by nav badges and the "Purchases" card. */
  readonly purchaseCount = computed(() => this.purchases().length);

  /** Current ticket sales status */
  readonly ticketSalesStatus = computed<TicketSalesStatus>(() => {
    const s = this.summary();
    return s?.event?.ticketSalesStatus ?? 'active';
  });

  /**
   * Whether tickets are sold out. Sourced from the backend which computes
   * `remaining === 0` where remaining = totalTickets - soldCount - heldCount.
   * Do not recompute here — doing so would ignore heldCount and diverge from
   * public event card / buy-gate derivation.
   */
  readonly isSoldOut = computed(() => this.summary()?.isSoldOut ?? false);

  /**
   * Every tier has sales stopped. The backend then reports the event sold out,
   * so the banner and the resume note say the tiers are stopped instead.
   */
  readonly allTiersSalesStopped = computed(() =>
    areAllTicketTierSalesStopped(this.summary()?.event?.ticketTiers ?? []),
  );

  /** Loading state for status update */
  readonly isUpdatingStatus = signal(false);

  protected readonly isUpdatingResaleSettings = signal(false);

  protected async updateResaleSettings(
    settings: ResaleSettingsUpdate,
  ): Promise<void> {
    const eventId = this.eventId();
    if (!eventId || this.isUpdatingResaleSettings()) return;

    this.isUpdatingResaleSettings.set(true);
    try {
      await this.adminEventsService.updateResaleSettings(eventId, settings);
      if (eventId !== this.eventId()) return;
      if (settings.resaleEnabled !== undefined) {
        toast.success(
          settings.resaleEnabled ? 'resale enabled' : 'resale disabled',
        );
      }
    } catch (error) {
      const field = settings.resaleFeePct !== undefined ? 'fee' : 'settings';
      logger.error(`Failed to update resale ${field}`, error);
      if (eventId === this.eventId())
        toast.error(`failed to update resale ${field}`);
    } finally {
      this.isUpdatingResaleSettings.set(false);
    }
  }

  async updateTicketSalesStatus(status: TicketSalesStatus): Promise<void> {
    const eventId = this.eventId();
    if (!eventId || this.isUpdatingStatus()) return;

    this.actionError.set(null);
    this.isUpdatingStatus.set(true);
    try {
      await this.adminEventsService.updateTicketSalesStatus(eventId, status);
    } catch (error) {
      logger.error('Failed to update ticket sales status', error);
      this.actionError.set('Failed to update ticket sales status.');
    } finally {
      this.isUpdatingStatus.set(false);
    }
  }

  async exportSettlementReport(): Promise<void> {
    const summary = this.summary();
    const purchasesPayload = this.purchasesPayload();
    const resalePayload = this.resalePayload();
    if (!summary || !purchasesPayload || !resalePayload) {
      toast.error('Settlement report data is still loading.');
      return;
    }

    this.isGeneratingSettlement.set(true);
    try {
      const input: SettlementExportInput = {
        event: {
          _id: summary.event._id,
          title: summary.event.title,
          date: summary.event.date,
          location: summary.event.location,
        },
        revenue: summary.revenue,
        tierBreakdown: summary.tierBreakdown,
        purchases: purchasesPayload.purchases,
        resaleMetrics: resalePayload.resaleMetrics,
        resaleListings: resalePayload.resaleListings,
      };
      await this.settlementExportService.export(input);
      toast.success('Settlement report download started.');
    } catch (error) {
      logger.error('Failed to export settlement report', error);
      toast.error('Failed to export settlement report.');
    } finally {
      this.isGeneratingSettlement.set(false);
    }
  }

  /** Count of active (listed/pending) resale listings for tab badge */
  readonly resaleListingCount = computed(
    () =>
      this.resaleListings().filter(
        (listing) =>
          listing.status === 'listed' || listing.status === 'pending',
      ).length,
  );

  /** Whether resale is currently enabled for this event */
  readonly resaleEnabled = computed(
    () => this.summary()?.event?.resaleEnabled ?? false,
  );

  /**
   * Resale is for vetted members only: the server's rule for a `public` event
   * with a vetted-only tier (`canPurchaseResaleForUser`).
   */
  readonly resaleVettedOnly = computed(() => {
    const event = this.summary()?.event;
    return (
      event?.visibility === EVENT_VISIBILITY.PUBLIC &&
      hasVettedOnlyTier(event.ticketTiers)
    );
  });

  /** Current resale fee percentage */
  readonly resaleFeePct = computed(
    () => this.summary()?.event?.resaleFeePct ?? null,
  );

  readonly payoutStatus = computed(() => {
    const event = this.summary()?.event;
    if (!event) return null;
    return computePayoutStatus(event);
  });

  readonly payoutStatusDescription = computed(() => {
    const status = this.payoutStatus();
    if (!status) return '';
    switch (status.state) {
      case 'pre-event':
        return 'Revenue will be paid out 3 days after your event ends.';
      case 'pending':
        return `Funds are in the 3-day settlement period. Payout scheduled for ${this.datePipe.transform(status.payoutDate, 'mediumDate')}.`;
      case 'processing':
        return 'Your payout is being processed and should arrive in 1-2 business days.';
      case 'paid':
        return `Revenue was paid out on ${this.datePipe.transform(status.date, 'mediumDate')}.`;
      case 'error':
        return 'This event has an unreadable date, so its payout status cannot be determined. Contact support to repair the event before payout.';
    }
  });
}
