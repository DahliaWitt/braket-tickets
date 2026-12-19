import {
  Component,
  inject,
  computed,
  signal,
  ChangeDetectionStrategy,
} from '@angular/core';
import {NgOptimizedImage} from '@angular/common';
import {AuthService} from '@/core/services/auth.service';
import {DashboardDataService} from '@/features/dashboard/services/dashboard-data.service';
import {DashboardPageDataService} from '@/features/dashboard/services/dashboard-page-data.service';
import {RouterLink} from '@angular/router';
import {ZardSkeletonComponent} from '@ui/components/primitives/skeleton/skeleton.component';
import {BraCommunityAvatarComponent} from '@ui/components/primitives/community-avatar/community-avatar.component';
import {BraStatusBadgeComponent} from '@ui/components/primitives/status-badge/status-badge.component';
import {ContentLayoutComponent} from '@/layout/content-layout/content-layout.component';
import {
  EVENT_VISIBILITY,
  type EventVisibility,
} from '@shared/domain/event-visibility';
import type {EventTicketTier} from '@shared/domain/ticket-tier';
import {BrowserPlatformService} from '@/core/services/browser-platform.service';
import {
  getBuyerPricingSummary,
  getVettedOnlyTicketTierIds,
  type BuyerPricingInput,
  type BuyerPricingKind,
} from '@shared/pricing/pricing-summary';
import {EventDatePipe} from '@/utils/event-date.pipe';
import {EventEndTimePipe} from '@/utils/event-end-time.pipe';
import {outlineMonoCta} from '@/features/shared/outline-cta';

/** Price summaries that mean this viewer has no tier to buy. */
const NOTHING_TO_BUY_KINDS: ReadonlySet<BuyerPricingKind> = new Set([
  'vetted_only',
  'none_on_sale',
]);

@Component({
  selector: 'app-dashboard',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    EventDatePipe,
    EventEndTimePipe,
    RouterLink,
    NgOptimizedImage,
    ContentLayoutComponent,
    ZardSkeletonComponent,
    BraCommunityAvatarComponent,
    BraStatusBadgeComponent,
  ],
  templateUrl: './dashboard.component.html',
  providers: [DashboardPageDataService],
})
export class DashboardComponent {
  auth = inject(AuthService);

  // Outline-mono CTA treatments (shared helper — see features/shared/outline-cta).
  // Layout classes are composed here so each `[class]` binding is self-contained.
  /** Community "apply" chip in the discover grid (group-hover fill). */
  protected readonly applyChipClass = `flex-shrink-0 ${outlineMonoCta({trigger: 'group', size: 'sm'})}`;
  /** Compact community "apply" chip in the sidebar list (group-hover fill). */
  protected readonly compactApplyChipClass = `flex-shrink-0 ${outlineMonoCta({trigger: 'group', size: 'xs'})}`;
  /** Vetting "revise answers" resubmit link. */
  protected readonly resubmitCtaClass = `inline-flex w-fit items-center ${outlineMonoCta({trigger: 'hover', size: 'md'})}`;
  /** Featured-event "get tickets" button. */
  protected readonly getTicketsCtaClass = `inline-block ${outlineMonoCta({trigger: 'hover', size: 'lg'})}`;

  private dashboardData = inject(DashboardDataService);
  private dashboardPageData = inject(DashboardPageDataService);
  private readonly browser = inject(BrowserPlatformService);

  // Consume resource-based signals from service
  applicationStatus = this.dashboardData.applicationStatus;
  applicationReason = this.dashboardData.applicationReason;
  rawEvents = this.dashboardData.events;
  communities = this.dashboardData.communities;
  eventAvailability = this.dashboardData.eventAvailability;
  isLoading = this.dashboardData.isLoading;
  hasLoadError = this.dashboardData.hasLoadError;
  readonly approvals = this.dashboardPageData.approvals;
  approvalsLoading = this.dashboardPageData.approvalsLoading;
  readonly myApplications = this.dashboardPageData.myApplications;
  myApplicationsLoading = this.dashboardPageData.myApplicationsLoading;
  readonly publicCommunities = this.dashboardPageData.publicCommunities;

  /**
   * Merged community grid entries: approvals (access) + applications (pending/rejected).
   * Approvals take precedence — if a community has both an approval and an application,
   * the approval wins (it has richer data: trust source, via attribution).
   * Rejected apps only show if not also approved (edge case: re-applied and approved).
   */
  readonly communityGridEntries = computed(() => {
    const approvalsByOrg = new Map(
      this.approvals().map((a) => [a.organizerId, a]),
    );
    const entries: {
      organizerId: string;
      organizerName: string;
      organizerLogoUrl?: string;
      status: 'access' | 'pending' | 'rejected';
      source?: 'direct' | 'shared';
      viaOrganizerName?: string;
      reason?: string;
      routeParam?: string;
      canResubmit?: boolean;
    }[] = [];

    // Add all approvals as "access" entries
    for (const a of this.approvals()) {
      entries.push({
        organizerId: a.organizerId,
        organizerName: a.organizerName,
        organizerLogoUrl: a.organizerLogoUrl,
        status: 'access',
        source: a.source,
        viaOrganizerName: a.viaOrganizerName,
      });
    }

    // Add pending/rejected applications that don't overlap with approvals.
    // getMyApplications returns newest-first (desc), so the first application seen
    // per organizer is the most recent — skip older duplicate entries.
    const seenApplicationOrgIds = new Set<string>();
    for (const app of this.myApplications()) {
      if (!app.organizerId) continue; // skip platform-level apps
      if (approvalsByOrg.has(app.organizerId)) continue; // already covered by approval
      if (app.status === 'approved') continue; // covered by getUserApprovals
      if (app.status === 'revoked') continue; // don't show revoked
      if (seenApplicationOrgIds.has(app.organizerId)) continue; // deduplicate: keep latest per organizer

      seenApplicationOrgIds.add(app.organizerId);
      entries.push({
        organizerId: app.organizerId,
        organizerName: app.organizerName,
        organizerLogoUrl: app.organizerLogoUrl,
        status: app.status === 'pending' ? 'pending' : 'rejected',
        reason: app.denyReason ?? app.reason,
        routeParam: app.organizerSlug ?? app.organizerId,
        canResubmit: app.organizerStatus === 'published',
      });
    }

    return entries;
  });

  readonly rejectedResubmitEntries = computed(() =>
    this.communityGridEntries().filter((entry) => entry.status === 'rejected'),
  );

  // Is this a new user with no community relationships?
  readonly isNewUser = computed(
    () =>
      this.communityGridEntries().length === 0 &&
      !this.approvalsLoading() &&
      !this.myApplicationsLoading(),
  );

  // Show all communities toggle (for 6+ communities)
  readonly showAllCommunities = signal(false);

  /**
   * Measured poster aspect ratios by event id. The backend stores only a
   * storage id (no dimensions), so each poster frame starts at the 4:5
   * flyer default and settles to the true ratio once the image loads.
   */
  private readonly posterRatios = signal<ReadonlyMap<string, number>>(
    new Map(),
  );

  /** Default flyer ratio (4:5) used until the poster image has loaded. */
  private static readonly DEFAULT_POSTER_RATIO = 4 / 5;

  /**
   * Supported poster ratio range: 9:16 story format through 2.5:1 banner.
   * Poster dimensions are user-uploaded content — without a clamp, a hostile
   * or malformed image (e.g. 1x10000) would collapse the frame to a sliver
   * or stretch it to thousands of pixels. Outside the range the frame stays
   * clamped and object-contain + the ambient-glow backdrop absorb the gap.
   */
  private static readonly MIN_POSTER_RATIO = 9 / 16;
  private static readonly MAX_POSTER_RATIO = 5 / 2;

  posterAspectRatio(eventId: string): number {
    return (
      this.posterRatios().get(eventId) ??
      DashboardComponent.DEFAULT_POSTER_RATIO
    );
  }

  onPosterLoad(eventId: string, event: Event): void {
    const img = event.target as HTMLImageElement;
    if (!img.naturalWidth || !img.naturalHeight) return;
    const ratio = Math.min(
      DashboardComponent.MAX_POSTER_RATIO,
      Math.max(
        DashboardComponent.MIN_POSTER_RATIO,
        img.naturalWidth / img.naturalHeight,
      ),
    );
    if (this.posterRatios().get(eventId) === ratio) return;
    const next = new Map(this.posterRatios());
    next.set(eventId, ratio);
    this.posterRatios.set(next);
  }

  // Visible communities (capped unless expanded)
  readonly visibleCommunities = computed(() => {
    const all = this.communityGridEntries();
    if (this.showAllCommunities() || all.length <= 6) return all;
    return all.slice(0, 6);
  });
  readonly hasMoreCommunities = computed(
    () => this.communityGridEntries().length > 6,
  );

  /**
   * Communities the user hasn't applied to or been approved for.
   * Shown in the "Discover More" teaser for vetted users. Capped at 3.
   */
  readonly undiscoveredCommunities = computed(() => {
    const knownOrgIds = new Set(
      this.communityGridEntries().map((e) => e.organizerId),
    );
    return this.publicCommunities()
      .filter((c) => c.status === 'published' && !knownOrgIds.has(c._id))
      .slice(0, 3);
  });

  readonly showDiscoverSection = computed(
    () =>
      !this.isNewUser() &&
      this.communityGridEntries().length > 0 &&
      this.undiscoveredCommunities().length > 0,
  );

  // Memoize sorted events to avoid O(N log N) sorting across multiple computed properties
  readonly sortedRawEvents = computed(() => {
    return this.rawEvents().toSorted((a, b) => a.date.localeCompare(b.date));
  });

  // events.upcoming applies backend view-access policy; availability carries
  // the canonical purchase-access decision from backend/convex/lib/access.ts.
  // Sorted: approved-community events first (direct/shared), then open-access, by date within each group.
  readonly accessibleEvents = computed(() => {
    const availabilityMap = this.eventAvailability();
    return this.sortedRawEvents()
      .filter((event) => {
        const availability = availabilityMap[event._id];
        return availability?.purchaseAccess.allowed === true;
      })
      .toSorted((a, b) => {
        const aSource = availabilityMap[a._id]?.purchaseAccess.source;
        const bSource = availabilityMap[b._id]?.purchaseAccess.source;
        const aApproved = aSource === 'direct' || aSource === 'shared' ? 0 : 1;
        const bApproved = bSource === 'direct' || bSource === 'shared' ? 0 : 1;
        if (aApproved !== bApproved) return aApproved - bApproved;
        return a.date.localeCompare(b.date);
      });
  });

  readonly publicEvents = computed(() => {
    return this.sortedRawEvents().filter(
      (e) => e.visibility === EVENT_VISIBILITY.PUBLIC,
    );
  });

  readonly viewableEvents = computed(() => {
    const availabilityMap = this.eventAvailability();
    return this.sortedRawEvents().filter(
      (e) =>
        e.visibility === EVENT_VISIBILITY.PUBLIC_VIEWABLE &&
        availabilityMap[e._id]?.purchaseAccess.allowed === false,
    );
  });

  readonly visibleEvents = computed(() => this.accessibleEvents().slice(0, 4));
  readonly showBrowseAll = computed(() => this.accessibleEvents().length > 4);

  // Organizer name lookup from approvals + communities list
  readonly organizerNameById = computed(() => {
    const map = new Map<string, string>();
    // From communities list (covers public events from any community)
    for (const c of this.communities()) {
      map.set(c._id, c.name);
    }
    // From approvals (overwrite with potentially more accurate names)
    for (const a of this.approvals()) {
      map.set(a.organizerId, a.organizerName);
    }
    return map;
  });

  // Next event per community
  readonly nextEventByOrganizer = computed(() => {
    const map = new Map<
      string,
      {title: string; date: string; endDate?: string}
    >();
    for (const event of this.sortedRawEvents()) {
      if (event.organizerId && !map.has(event.organizerId)) {
        map.set(event.organizerId, {
          title: event.title,
          date: event.date,
          endDate: event.endDate,
        });
      }
    }
    return map;
  });

  canPurchaseEvent(eventId: string): boolean {
    const match = this.dashboardEvents().find((e) => e._id === eventId);
    return match?.canPurchase ?? false;
  }

  /**
   * View Model for Dashboard Events.
   * Pre-calculates whether each event is purchasable: backend purchase access
   * granted, not sold out, sales active, per-user ticket limit not hit, and
   * some tier this viewer can buy (not every one vetted-only or hidden).
   */
  readonly dashboardEvents = computed(() => {
    const events = this.rawEvents();
    const availabilityMap = this.eventAvailability();

    return events.map((event) => {
      const availability = availabilityMap[event._id];
      const isLimitReached =
        (availability?.userTicketCount ?? 0) >= (event.maxTicketsPerUser ?? 4);
      const canPurchase =
        availability != null &&
        availability.purchaseAccess.allowed &&
        !availability.isSoldOut &&
        availability.ticketSalesStatus !== 'paused' &&
        availability.ticketSalesStatus !== 'ended' &&
        !isLimitReached &&
        !NOTHING_TO_BUY_KINDS.has(this.priceSummary(event).kind);

      return {...event, canPurchase};
    });
  });

  reload() {
    this.browser.reload();
  }

  logout() {
    void this.auth.logout();
  }

  /**
   * Price headline, skipping tiers the batch availability says are sold out
   * or locked to this viewer. Until availability arrives, every tier narrower
   * than its event counts as locked, so no card advertises a price the
   * viewer might not be able to pay.
   */
  priceSummary(
    event: BuyerPricingInput & {
      _id: string;
      visibility: EventVisibility;
      ticketTiers: readonly Pick<EventTicketTier, 'id' | 'visibility'>[];
    },
  ) {
    const availability = this.eventAvailability()[event._id];
    return getBuyerPricingSummary({
      ...event,
      soldOutTierIds: availability?.soldOutTierIds,
      lockedTierIds:
        availability?.lockedTierIds ??
        getVettedOnlyTicketTierIds(event.visibility, event.ticketTiers),
    });
  }
}
