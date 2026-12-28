import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  linkedSignal,
  signal,
} from '@angular/core';
import {DatePipe, PercentPipe} from '@angular/common';
import {ActivatedRoute, Router, RouterLink} from '@angular/router';
import {toSignal} from '@angular/core/rxjs-interop';
import {PAYOUT_DELAY_DAYS} from '@shared/constants';
import {eventEndInstantMs} from '@shared/event-time';
import {
  AdminEventsService,
  type ResaleSettingsUpdate,
  type TicketSalesStatus,
} from '@/features/admin/services/admin-events.service';
import {SettlementExportService} from '@/features/admin/services/settlement-export.service';
import {EventManagementDataService} from '@/features/admin/services/event-management-data.service';
import {ZardAlertComponent} from '@ui/components/primitives/alert/alert.component';
import {ZardTabs} from '@ui/components/primitives/tabs/tabs.directive';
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

const EVENT_MANAGEMENT_TABS = [
  'analytics',
  'buyers',
  'guests',
  'resale',
  'email',
] as const;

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

@Component({
  selector: 'app-event-management',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    PercentPipe,
    ...ZardTabs,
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
  providers: [DatePipe, EventManagementDataService],
  templateUrl: './event-management.html',
  styleUrl: './event-management.css',
})
export class EventManagement {
  private adminEventsService = inject(AdminEventsService);
  private settlementExportService = inject(SettlementExportService);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private datePipe = inject(DatePipe);
  private readonly queryParamMap = toSignal(this.route.queryParamMap, {
    requireSync: true,
  });

  readonly id = input<string | undefined>();
  readonly management = inject(EventManagementDataService).forEvent(this.id);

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
    const eventId = this.id();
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

  private readonly actionError = signal<string | null>(null);
  readonly errorMessage = computed(
    () => this.actionError() ?? this.management.loadError(),
  );
  readonly canRetryLoad = computed(
    () => !this.actionError() && this.management.canRetry(),
  );
  readonly isLoading = computed(
    () => !this.actionError() && this.management.isLoading(),
  );

  protected retryLoad(): void {
    this.management.retry();
  }

  /**
   * Active tab, read from `?tab=` so it survives a refresh. Writable because
   * the tab bar needs the new selection before the navigation finishes.
   */
  readonly activeTab = linkedSignal<string | undefined>(() => {
    const requested = this.queryParamMap().get('tab');
    return (
      EVENT_MANAGEMENT_TABS.find((tab) => tab === requested) ?? 'analytics'
    );
  });

  protected selectTab(tab: string | undefined): void {
    this.activeTab.set(tab);
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {tab},
      queryParamsHandling: 'merge',
      replaceUrl: true,
      scroll: 'manual',
    });
  }

  readonly isGeneratingSettlement = signal<boolean>(false);
  /** Current ticket sales status */
  readonly ticketSalesStatus = computed<TicketSalesStatus>(() => {
    const s = this.management.summary();
    return s?.event?.ticketSalesStatus ?? 'active';
  });

  /**
   * Whether tickets are sold out. Sourced from the backend which computes
   * `remaining === 0` where remaining = totalTickets - soldCount - heldCount.
   * Do not recompute here — doing so would ignore heldCount and diverge from
   * public event card / buy-gate derivation.
   */
  readonly isSoldOut = computed(
    () => this.management.summary()?.isSoldOut ?? false,
  );

  /**
   * Every tier has sales stopped. The backend then reports the event sold out,
   * so the banner and the resume note say the tiers are stopped instead.
   */
  readonly allTiersSalesStopped = computed(() =>
    areAllTicketTierSalesStopped(
      this.management.summary()?.event?.ticketTiers ?? [],
    ),
  );

  /**
   * Tickets counted across all tiers. Tier shares use this, not `soldCount`,
   * which still includes refunded resale tickets.
   */
  readonly tierTicketTotal = computed(() =>
    (this.management.summary()?.tierBreakdown ?? []).reduce(
      (total, tier) => total + tier.ticketCount,
      0,
    ),
  );

  /** Loading state for status update */
  readonly isUpdatingStatus = signal(false);

  protected readonly isUpdatingResaleSettings = signal(false);

  protected async updateResaleSettings(
    settings: ResaleSettingsUpdate,
  ): Promise<void> {
    const eventId = this.id();
    if (!eventId || this.isUpdatingResaleSettings()) return;

    this.isUpdatingResaleSettings.set(true);
    try {
      await this.adminEventsService.updateResaleSettings(eventId, settings);
      if (eventId !== this.id()) return;
      if (settings.resaleEnabled !== undefined) {
        toast.success(
          settings.resaleEnabled ? 'resale enabled' : 'resale disabled',
        );
      }
    } catch (error) {
      const field = settings.resaleFeePct !== undefined ? 'fee' : 'settings';
      logger.error(`Failed to update resale ${field}`, error);
      if (eventId === this.id())
        toast.error(`failed to update resale ${field}`);
    } finally {
      this.isUpdatingResaleSettings.set(false);
    }
  }

  async updateTicketSalesStatus(status: TicketSalesStatus): Promise<void> {
    const eventId = this.id();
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
    const input = this.management.settlement();
    if (!input) {
      toast.error('Settlement report data is still loading.');
      return;
    }

    this.isGeneratingSettlement.set(true);
    try {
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
      this.management
        .resaleListings()
        .filter(
          (listing) =>
            listing.status === 'listed' || listing.status === 'pending',
        ).length,
  );

  /** Whether resale is currently enabled for this event */
  readonly resaleEnabled = computed(
    () => this.management.summary()?.event?.resaleEnabled ?? false,
  );

  /**
   * Resale is for vetted members only: the server's rule for a `public` event
   * with a vetted-only tier (`canPurchaseResaleForUser`).
   */
  readonly resaleVettedOnly = computed(() => {
    const event = this.management.summary()?.event;
    return (
      event?.visibility === EVENT_VISIBILITY.PUBLIC &&
      hasVettedOnlyTier(event.ticketTiers)
    );
  });

  /** Current resale fee percentage */
  readonly resaleFeePct = computed(
    () => this.management.summary()?.event?.resaleFeePct ?? null,
  );

  readonly payoutStatus = computed(() => {
    const event = this.management.summary()?.event;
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
