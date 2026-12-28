import {Component, computed, input, signal} from '@angular/core';
import {DatePipe} from '@angular/common';
import {RouterLink} from '@angular/router';
import {injectPaginatedQuery, skipToken} from 'convex-angular';
import {type FunctionReturnType} from 'convex/server';
import {injectConvexAuthSettled} from '@/core/utils/convex-auth-ready';
import {ADMIN_DATETIME} from '@/features/admin/utils/date-formats';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardSkeletonComponent} from '@ui/components/primitives/skeleton/skeleton.component';
import {EmptyStateComponent} from '@ui/components/primitives/empty-state/empty-state.component';
import {api} from '@convex/_generated/api';
import {type Id} from '@convex/_generated/dataModel';

export type AuditLogEntry = FunctionReturnType<
  typeof api.communities.management.audit.listAuditLogs
>['page'][number];

const PAGE_SIZE = 25;
const DAY_MS = 24 * 60 * 60 * 1000;

/** What a community's admins did, newest first. */
@Component({
  selector: 'app-audit-log-table',
  imports: [
    DatePipe,
    RouterLink,
    ZardButtonComponent,
    ZardSkeletonComponent,
    EmptyStateComponent,
  ],
  templateUrl: './audit-log-table.component.html',
})
export class AuditLogTableComponent {
  readonly organizerId = input<Id<'organizers'> | undefined>(undefined);

  protected readonly ADMIN_DATETIME = ADMIN_DATETIME;
  protected readonly skeletonRows = [1, 2, 3, 4, 5];
  protected readonly timeWindowOptions = [
    {days: 0, label: 'All time'},
    {days: 7, label: 'Last 7 days'},
    {days: 30, label: 'Last 30 days'},
    {days: 90, label: 'Last 90 days'},
  ];

  protected readonly timeWindowDays = signal(0);
  private readonly sinceTimestamp = computed(() => {
    const days = this.timeWindowDays();
    return days ? Date.now() - days * DAY_MS : undefined;
  });

  private readonly convexAuthSettled = injectConvexAuthSettled();

  protected readonly auditQuery = injectPaginatedQuery(
    api.communities.management.audit.listAuditLogs,
    () => {
      const organizerId = this.organizerId();
      return organizerId && this.convexAuthSettled()
        ? {organizerId, sinceTimestamp: this.sinceTimestamp()}
        : skipToken;
    },
    {initialNumItems: PAGE_SIZE},
  );

  /** The query is skipped until sign-in settles and a community is selected. */
  protected readonly isLoading = computed(
    () => this.auditQuery.isSkipped() || this.auditQuery.isLoadingFirstPage(),
  );

  /** A failed query also yields no entries, so don't call that no activity. */
  protected readonly emptyState = computed(() => {
    if (this.auditQuery.error()) {
      return {title: "couldn't load the audit log. refresh to try again"};
    }
    return {
      title: this.timeWindowDays()
        ? 'no activity in this period'
        : 'no activity recorded',
      description:
        'when an admin edits an event, reviews an application or changes who has access, it shows up here',
    };
  });

  protected onTimeWindowChange(event: Event): void {
    this.timeWindowDays.set(Number((event.target as HTMLSelectElement).value));
  }

  protected loadMore(): void {
    this.auditQuery.loadMore(PAGE_SIZE);
  }
}
