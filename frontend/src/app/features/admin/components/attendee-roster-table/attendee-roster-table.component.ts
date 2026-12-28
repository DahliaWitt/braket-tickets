import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import {DatePipe} from '@angular/common';
import {injectAction, injectPaginatedQuery, skipToken} from 'convex-angular';
import {getConvexErrorData} from '@/core/utils/error-message.utils';
import {injectConvexAuthSettled} from '@/core/utils/convex-auth-ready';
import {injectPinnedPaginatedQuery} from '@/core/utils/pinned-paginated-query';
import {api} from '@convex/_generated/api';
import {type Id} from '@convex/_generated/dataModel';
import {type FunctionReturnType} from 'convex/server';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardInputDirective} from '@ui/components/primitives/input/input.directive';
import {logger} from '@/utils/logger';
import {toast} from 'ngx-sonner';
import {BrowserPlatformService} from '@/core/services/browser-platform.service';
import {formatEventDate} from '@/utils/event-date-format';
import {ADMIN_DATE} from '@/features/admin/utils/date-formats';

type RosterRow = FunctionReturnType<
  typeof api.events.analytics.getEventAttendeeRosterPage
>['page'][number];

function formatTimestampFull(ms: number): string {
  return formatEventDate(ms, 'HH:mm') ?? '';
}

@Component({
  selector: 'app-attendee-roster-table',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, ZardButtonComponent, ZardInputDirective],
  template: `
    <div class="space-y-4">
      <!-- Header row: search, toggle, export -->
      <div class="flex flex-wrap items-center gap-3">
        <!-- Inline search -->
        <div class="relative max-w-sm min-w-48 flex-1">
          <input
            zInput
            type="search"
            placeholder="Search attendees..."
            [value]="searchQuery()"
            (input.debounce.200)="onSearchInput($event)"
            class="w-full text-sm"
            aria-label="Search attendees by name or email"
            data-testid="roster-search"
          />
        </div>

        <!-- Show refunded toggle -->
        <label
          class="flex cursor-pointer items-center gap-2 select-none"
          data-testid="show-refunded-label"
        >
          <input
            type="checkbox"
            [checked]="showRefunded()"
            (change)="onToggleRefunded($event)"
            class="h-4 w-4 rounded border-border accent-primary"
            aria-label="Show refunded tickets"
            data-testid="show-refunded-toggle"
          />
          <span
            class="font-mono text-xs tracking-wider text-muted-foreground lowercase"
          >
            Show refunded
          </span>
        </label>

        <!-- Ghost export button — only visible when canExport is true -->
        @if (canExport()) {
          <button
            type="button"
            z-button
            zType="ghost"
            [zDisabled]="isExporting()"
            (click)="exportCsv()"
            class="ml-auto border border-border/50 font-mono text-xs tracking-widest lowercase"
            data-testid="export-csv-button"
            aria-label="Export roster as CSV"
          >
            @if (isExporting()) {
              Exporting...
            } @else {
              EXPORT.CSV
            }
          </button>
        }
      </div>

      <!-- Table -->
      <div
        class="overflow-x-auto rounded-lg border border-border/60"
        role="region"
        aria-label="Event attendee roster"
        tabindex="0"
        data-testid="roster-scroll-region"
      >
        <table
          class="w-full font-sans text-sm"
          aria-label="Event attendee roster"
          data-testid="roster-table"
        >
          <thead>
            <tr class="border-b border-border/60 bg-muted/30">
              <th
                class="px-4 py-3 text-left font-mono text-xs font-medium tracking-wider text-muted-foreground lowercase"
              >
                Name
              </th>
              @if (showEmailColumn()) {
                <th
                  class="hidden px-4 py-3 text-left font-mono text-xs font-medium tracking-wider text-muted-foreground lowercase sm:table-cell"
                >
                  Email
                </th>
              }
              <th
                class="px-4 py-3 text-left font-mono text-xs font-medium tracking-wider text-muted-foreground lowercase"
              >
                Tier
              </th>
              <th
                class="hidden px-4 py-3 text-left font-mono text-xs font-medium tracking-wider text-muted-foreground lowercase sm:table-cell"
              >
                Purchased
              </th>
              <th
                class="px-4 py-3 text-left font-mono text-xs font-medium tracking-wider text-muted-foreground lowercase"
              >
                Status
              </th>
              <th
                class="px-4 py-3 text-left font-mono text-xs font-medium tracking-wider text-muted-foreground lowercase"
              >
                Checked in
              </th>
              <th
                class="hidden px-4 py-3 text-left font-mono text-xs font-medium tracking-wider text-muted-foreground lowercase md:table-cell"
              >
                By
              </th>
            </tr>
          </thead>
          <tbody class="divide-y divide-border/40">
            @if (isLoadingFirstPage()) {
              @for (i of skeletonRows; track i) {
                <tr>
                  <td
                    [attr.colspan]="showEmailColumn() ? 7 : 6"
                    class="px-4 py-3"
                  >
                    <div
                      class="h-4 w-full animate-pulse rounded bg-muted/60"
                    ></div>
                  </td>
                </tr>
              }
            } @else if (rows().length === 0) {
              <tr>
                <td
                  [attr.colspan]="showEmailColumn() ? 7 : 6"
                  class="px-4 py-8 text-center font-mono text-xs tracking-widest text-muted-foreground lowercase"
                  data-testid="roster-empty"
                >
                  @if (searchQuery()) {
                    NO RESULTS FOR &ldquo;{{ searchQuery() }}&rdquo;
                  } @else {
                    NO ATTENDEES YET
                  }
                </td>
              </tr>
            } @else {
              @for (row of rows(); track row.ticketId) {
                <tr
                  class="transition-colors hover:bg-muted/20"
                  data-testid="roster-row"
                  [attr.data-ticket-id]="row.ticketId"
                  [attr.data-email]="row.email ?? ''"
                >
                  <td class="px-4 py-3 text-foreground">
                    {{ row.attendeeName }}
                    @if (showEmailColumn() && row.email) {
                      <span
                        class="block font-mono text-xs break-all text-muted-foreground sm:hidden"
                        data-testid="roster-row-email-mobile"
                      >
                        {{ row.email }}
                      </span>
                    }
                  </td>
                  @if (showEmailColumn()) {
                    <td
                      class="hidden max-w-[220px] truncate px-4 py-3 font-mono text-xs text-muted-foreground sm:table-cell"
                      [title]="row.email"
                    >
                      {{ row.email }}
                    </td>
                  }
                  <td class="px-4 py-3">
                    <span
                      class="font-mono text-xs tracking-wider text-primary lowercase"
                    >
                      {{ row.tierName }}
                    </span>
                  </td>
                  <td
                    class="hidden px-4 py-3 font-mono text-xs text-muted-foreground lowercase sm:table-cell"
                  >
                    {{ row.purchaseDate | date: ADMIN_DATE }}
                  </td>
                  <td class="px-4 py-3">
                    @if (
                      row.status === 'valid' || row.status === 'checked_in'
                    ) {
                      <span
                        class="font-mono text-xs tracking-wider text-foreground lowercase"
                        data-testid="row-status"
                        >ACTIVE</span
                      >
                    } @else if (row.status === 'refunded') {
                      <span
                        class="font-mono text-xs tracking-wider text-muted-foreground lowercase"
                        data-testid="row-status"
                        >REFUNDED</span
                      >
                    } @else {
                      <span
                        class="font-mono text-xs tracking-wider text-muted-foreground lowercase"
                        data-testid="row-status"
                        >CANCELLED</span
                      >
                    }
                  </td>
                  <td class="px-4 py-3">
                    @if (row.checkedInAt) {
                      <span
                        class="font-mono text-xs text-foreground tabular-nums"
                        data-testid="row-checkin-time"
                        >{{ formatTimestamp(row.checkedInAt) }}</span
                      >
                    } @else {
                      <span
                        class="font-mono text-xs text-muted-foreground"
                        data-testid="row-checkin-time"
                        >—</span
                      >
                    }
                  </td>
                  <td
                    class="hidden px-4 py-3 text-xs text-muted-foreground md:table-cell"
                  >
                    {{ row.checkedInByName ?? '—' }}
                  </td>
                </tr>
              }
            }
          </tbody>
        </table>
      </div>

      <!-- Load more -->
      @if (canLoadMore() || isLoadingMore()) {
        <div class="flex justify-center pt-2">
          <button
            type="button"
            z-button
            zType="outline"
            [zDisabled]="isLoadingMore()"
            (click)="loadMore()"
            data-testid="load-more-button"
            aria-label="Load more attendees"
          >
            @if (isLoadingMore()) {
              Loading...
            } @else {
              Load more
            }
          </button>
        </div>
      }
    </div>
  `,
})
export class AttendeeRosterTableComponent {
  protected readonly ADMIN_DATE = ADMIN_DATE;

  readonly eventId = input.required<Id<'events'>>();
  /** Whether to show the export button. False for door staff. */
  readonly canExport = input<boolean>(false);

  private readonly exportCsvAction = injectAction(
    api.events.analytics_export.exportEventRosterCsv,
  );
  private readonly convexAuthSettled = injectConvexAuthSettled();
  private readonly browser = inject(BrowserPlatformService);

  readonly searchQuery = signal('');
  private readonly trimmedSearchQuery = computed(() =>
    this.searchQuery().trim(),
  );
  readonly showRefunded = signal(false);
  readonly isExporting = this.exportCsvAction.isLoading;

  readonly skeletonRows = [1, 2, 3];

  private readonly rosterQuery = injectPaginatedQuery(
    api.events.analytics.getEventAttendeeRosterPage,
    () => {
      if (!this.convexAuthSettled() || this.trimmedSearchQuery())
        return skipToken;
      return {
        eventId: this.eventId(),
        includeRefunded: this.showRefunded(),
      };
    },
    {
      initialNumItems: 50,
      onError: (err) => {
        logger.error('[AttendeeRosterTable] Failed to load roster', err);
      },
    },
  );

  private readonly searchResultsQuery = injectPinnedPaginatedQuery(
    api.events.analytics.searchEventAttendeesPage,
    () => {
      const q = this.trimmedSearchQuery();
      if (!this.convexAuthSettled() || !q) return skipToken;
      return {
        eventId: this.eventId(),
        query: q,
        includeRefunded: this.showRefunded(),
      };
    },
    {
      pageSize: 50,
      onError: (err) => {
        logger.error('[AttendeeRosterTable] Failed to search roster', err);
      },
    },
  );

  private readonly activeQuery = computed(() =>
    this.trimmedSearchQuery() ? this.searchResultsQuery : this.rosterQuery,
  );

  readonly rows = computed(
    (): RosterRow[] => this.activeQuery().results() ?? [],
  );

  readonly isDone = computed(() => this.activeQuery().isExhausted());
  readonly canLoadMore = computed(() => this.activeQuery().canLoadMore());
  readonly isLoadingFirstPage = computed(
    () => !this.convexAuthSettled() || this.activeQuery().isLoadingFirstPage(),
  );
  readonly isLoadingMore = computed(() => this.activeQuery().isLoadingMore());

  /**
   * Show the email column only when at least one row has a non-null email.
   * Door staff callers get all-null emails from the backend — that hides the column.
   */
  readonly showEmailColumn = computed(() => {
    const r = this.rows();
    if (r.length === 0) return false;
    return r.some((row) => row.email !== null);
  });

  readonly formatTimestamp = formatTimestampFull;

  onSearchInput(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.searchQuery.set(value);
  }

  onToggleRefunded(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.showRefunded.set(checked);
  }

  loadMore(): void {
    const q = this.activeQuery();
    if (q.isLoadingMore() || q.isExhausted()) return;
    q.loadMore(50);
  }

  async exportCsv(): Promise<void> {
    if (this.isExporting()) return;

    try {
      const result = await this.exportCsvAction.run({
        eventId: this.eventId(),
        includeRefunded: this.showRefunded(),
      });

      const blob = new Blob([result.csv], {type: 'text/csv;charset=utf-8;'});
      this.browser.downloadBlob(blob, result.filename);
    } catch (err: unknown) {
      const data = getConvexErrorData(err);
      if (data) {
        if (data['code'] === 'EXPORT_TOO_LARGE') {
          toast.error(
            'this roster is too big to export. contact support for help',
          );
        } else if (data['code'] === 'RATE_LIMITED') {
          toast.error("you've hit the export limit. try again in an hour");
        } else if (data['code'] === 'FORBIDDEN') {
          toast.error("you don't have permission to export this roster");
        } else {
          toast.error("couldn't export the roster. try again");
        }
      } else {
        toast.error("couldn't export the roster. try again");
      }
      logger.error('[AttendeeRosterTable] Export failed', err);
    }
  }
}
