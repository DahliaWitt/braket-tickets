import {DatePipe} from '@angular/common';
import {
  Component,
  DestroyRef,
  effect,
  inject,
  input,
  signal,
  computed,
  ChangeDetectionStrategy,
} from '@angular/core';
import {ApplicationsService} from '@/features/vetting/services/applications.service';
import {injectPaginatedQuery, injectQuery, skipToken} from 'convex-angular';
import {type Application} from '@/features/vetting/models/application.model';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardInputDirective} from '@ui/components/primitives/input/input.directive';
import {EmptyStateComponent} from '@ui/components/primitives/empty-state/empty-state.component';
import {ZardSkeletonComponent} from '@ui/components/primitives/skeleton/skeleton.component';
import {BraStatusBadgeComponent} from '@ui/components/primitives/status-badge/status-badge.component';
import {type BraStatusBadgeVariants} from '@ui/components/primitives/status-badge/status-badge.variants';
import {BraDialogService} from '@ui/components/composites/dialog/dialog.service';
import {ReasonDialogComponent} from '@/features/admin/components/reason-dialog/reason-dialog.component';
import {toast} from 'ngx-sonner';
import {logger} from '@/utils/logger';
import {api} from '@convex/_generated/api';
import {type Id} from '@convex/_generated/dataModel';
import {ADMIN_DATETIME} from '@/features/admin/utils/date-formats';
import {nameInitial} from '@ui/utils/name-initial';

interface VettingAnswer {
  label: string;
  value: unknown;
}

type ApplicationRowAction = 'approved' | 'rejected' | 'reinstate';

type StatusBadgeVariant = NonNullable<BraStatusBadgeVariants['status']>;

const STATUS_BADGE_VARIANTS: Record<string, StatusBadgeVariant> = {
  pending: 'warning',
  approved: 'success',
  rejected: 'destructive',
  revoked: 'muted',
};

@Component({
  selector: 'app-admin-applications-table',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DatePipe,
    ZardButtonComponent,
    ZardInputDirective,
    ZardSkeletonComponent,
    EmptyStateComponent,
    BraStatusBadgeComponent,
  ],
  templateUrl: './applications-table.component.html',
})
export class AdminApplicationsTableComponent {
  private appsService = inject(ApplicationsService);
  private dialog = inject(BraDialogService);
  private readonly destroyRef = inject(DestroyRef);

  // Inputs
  readonly tableType = input<'pending' | 'history'>('pending');
  readonly organizerId = input<Id<'organizers'> | undefined>(undefined);

  private readonly pageSize = 25;
  private searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  readonly searchQuery = signal('');
  private readonly debouncedSearch = signal<string | undefined>(undefined);
  readonly isSearching = computed(() => this.debouncedSearch() !== undefined);

  // State
  private readonly applicationsQuery = injectPaginatedQuery(
    api.communities.applications.list,
    () => {
      if (this.isSearching()) return skipToken;
      const base =
        this.tableType() === 'pending'
          ? {status: 'pending' as const}
          : {excludeStatus: 'pending' as const};
      const orgId = this.organizerId();
      return orgId ? {...base, organizerId: orgId} : base;
    },
    {
      initialNumItems: this.pageSize,
      onError: (error) => {
        logger.error('Operation failed', error);
        toast.error('failed to load applications');
      },
    },
  );

  private readonly applicationsSearchQuery = injectQuery(
    api.communities.applications.search,
    () => {
      const searchTerm = this.debouncedSearch();
      if (!searchTerm) return skipToken;
      const base =
        this.tableType() === 'pending'
          ? {status: 'pending' as const}
          : {excludeStatus: 'pending' as const};
      const orgId = this.organizerId();
      return orgId
        ? {...base, organizerId: orgId, searchTerm}
        : {...base, searchTerm};
    },
  );

  readonly allApplications = computed<Application[]>(() => {
    const docs = this.isSearching()
      ? (this.applicationsSearchQuery.data()?.results ?? [])
      : this.applicationsQuery.results();
    return this.tableType() === 'pending'
      ? docs
      : docs.filter((app) => app.status !== 'pending');
  });

  readonly searchCapped = computed(
    () =>
      this.isSearching() &&
      this.applicationsSearchQuery.data()?.searchCapped === true,
  );

  /** Shared admin datetime format for both desktop and mobile timestamps. */
  protected readonly ADMIN_DATETIME = ADMIN_DATETIME;
  protected readonly nameInitial = nameInitial;

  /**
   * Rows with a mutation in flight, keyed by application id. Guards the
   * approve/reject/reinstate buttons against double-fire in zoneless mode.
   */
  private readonly pendingActions = signal<
    ReadonlyMap<string, ApplicationRowAction>
  >(new Map());

  readonly emptyStateMessage = computed(() => {
    const activeError = this.isSearching()
      ? this.applicationsSearchQuery.error()
      : this.applicationsQuery.error();
    if (activeError) {
      return "couldn't load applications. refresh to try again";
    }
    const query = this.searchQuery().trim();
    return query
      ? `no results for “${query}”`
      : this.tableType() === 'history'
        ? 'no application history yet'
        : 'no pending applications right now';
  });

  readonly filteredApplications = this.allApplications;

  readonly isLoading = computed(() =>
    this.isSearching()
      ? this.applicationsSearchQuery.isLoading()
      : this.applicationsQuery.isLoadingFirstPage(),
  );
  readonly canLoadMore = computed(
    () => !this.isSearching() && this.applicationsQuery.canLoadMore(),
  );
  readonly isLoadingMore = computed(
    () => !this.isSearching() && this.applicationsQuery.isLoadingMore(),
  );
  readonly isDone = computed(
    () => this.isSearching() || this.applicationsQuery.isExhausted(),
  );

  constructor() {
    effect(() => {
      const searchError = this.applicationsSearchQuery.error();
      if (searchError) {
        logger.error('Application search failed', searchError);
        toast.error('failed to search applications');
      }
    });
    this.destroyRef.onDestroy(() => {
      if (this.searchDebounceTimer) clearTimeout(this.searchDebounceTimer);
    });
  }

  loadMore(): void {
    if (this.isLoadingMore() || this.isDone()) return;
    this.applicationsQuery.loadMore(this.pageSize);
  }

  readonly vettingAnswersMap = computed<Map<string, VettingAnswer[]>>(() => {
    const apps = this.allApplications();
    const result = new Map<string, VettingAnswer[]>();

    for (const app of apps) {
      result.set(app._id, this.computeVettingAnswers(app));
    }

    return result;
  });

  /**
   * Get pre-computed vetting answers for an application.
   * O(1) lookup from the memoized map.
   */
  getVettingAnswers(app: Application): VettingAnswer[] {
    return this.vettingAnswersMap().get(app._id) ?? [];
  }

  /**
   * Compute vetting answers for a single application.
   * Called once per application when the signal updates.
   */
  private computeVettingAnswers(app: Application): VettingAnswer[] {
    const answers = (app.answers as Record<string, unknown>) || {};
    const visibleEntries: VettingAnswer[] = [];

    // 1. Determine questions (from organizer's vetting configuration)
    const questions = app.organizer?.vettingQuestions ?? [];

    // 2. Build a Set of known question IDs for O(1) lookup
    const knownQuestionIds = new Set(questions.map((q) => q.id));

    // 3. Map answers using known questions
    for (const q of questions) {
      const value = answers[q.id];
      if (value != null && value !== '') {
        visibleEntries.push({
          label:
            (q as {question?: string; label?: string}).question ||
            (q as {question?: string; label?: string}).label ||
            q.id,
          value,
        });
      }
    }

    // 4. Catch-all for any other keys not in known questions (except 'source')
    for (const [key, value] of Object.entries(answers)) {
      if (key === 'source') continue;
      if (
        !knownQuestionIds.has(key) &&
        value !== undefined &&
        value !== null &&
        value !== ''
      ) {
        visibleEntries.push({label: key, value});
      }
    }

    return visibleEntries;
  }

  isBoolean(val: unknown): boolean {
    return typeof val === 'boolean';
  }

  isArray(val: unknown): boolean {
    return Array.isArray(val);
  }

  asArray(val: unknown): unknown[] {
    return Array.isArray(val) ? val : [];
  }

  onSearchInput(event: Event): void {
    const target = event.target as HTMLInputElement;
    this.searchQuery.set(target.value);

    if (this.searchDebounceTimer) clearTimeout(this.searchDebounceTimer);
    const trimmed = target.value.trim();
    if (!trimmed) {
      this.debouncedSearch.set(undefined);
      return;
    }
    this.searchDebounceTimer = setTimeout(() => {
      this.debouncedSearch.set(trimmed);
    }, 300);
  }

  statusBadgeVariant(status: string): StatusBadgeVariant {
    return STATUS_BADGE_VARIANTS[status] ?? 'muted';
  }

  /** True when any action for this row is in flight. */
  isRowPending(app: Application): boolean {
    return this.pendingActions().has(app._id);
  }

  /** True when this specific action for this row is in flight. */
  isActionPending(app: Application, action: ApplicationRowAction): boolean {
    return this.pendingActions().get(app._id) === action;
  }

  private setRowPending(
    app: Application,
    action: ApplicationRowAction | null,
  ): void {
    this.pendingActions.update((current) => {
      const next = new Map(current);
      if (action === null) {
        next.delete(app._id);
      } else {
        next.set(app._id, action);
      }
      return next;
    });
  }

  updateStatus(app: Application, status: 'approved' | 'rejected') {
    if (this.isRowPending(app)) return;
    if (status === 'rejected') {
      this.dialog.create<
        ReasonDialogComponent,
        {visibilityLabel: string; reasonLabel?: string; placeholder?: string}
      >({
        zTitle: 'Reject Application',
        zDescription: `Are you sure you want to reject ${app.user?.name || 'this user'}?`,
        zOkText: 'Yes, Reject',
        zOkDestructive: true,
        zCancelText: 'Cancel',
        zContent: ReasonDialogComponent,
        zData: {
          visibilityLabel: 'VISIBLE TO THE APPLICANT (IN-APP + EMAIL)',
          reasonLabel: 'Deny reason',
          placeholder: 'Optional: tell the applicant why they were denied',
        },
        zOnOk: (instance) => {
          const denyReason = instance?.reason() || undefined;
          void this.performStatusUpdate(app, status, denyReason);
        },
      });
    } else {
      this.dialog.create({
        zTitle: 'Approve Application',
        zDescription: `Are you sure you want to approve ${app.user?.name || 'this user'}?`,
        zOkText: 'Yes, Approve',
        zOkDestructive: false,
        zCancelText: 'Cancel',
        zOnOk: () => {
          void this.performStatusUpdate(app, status);
        },
      });
    }
  }

  private async performStatusUpdate(
    app: Application,
    status: 'approved' | 'rejected',
    denyReason?: string,
  ) {
    if (this.isRowPending(app)) return;
    this.setRowPending(app, status);
    try {
      if (status === 'approved') {
        await this.appsService.approve(app._id);
      } else {
        await this.appsService.reject(app._id, denyReason);
      }

      toast.success(`application ${status}`);
    } catch (e) {
      logger.error('Operation failed', e);
      toast.error(
        `failed to ${status === 'approved' ? 'approve' : 'reject'} application`,
      );
    } finally {
      this.setRowPending(app, null);
    }
  }

  reinstateApplication(app: Application): void {
    if (this.isRowPending(app)) return;
    this.dialog.create({
      zTitle: 'Reinstate Membership',
      zDescription: `Are you sure you want to reinstate ${app.user?.name || 'this user'}? This will restore their community access.`,
      zOkText: 'Yes, Reinstate',
      zOkDestructive: false,
      zCancelText: 'Cancel',
      zOnOk: () => {
        void this.performReinstate(app, false);
      },
    });
  }

  private async performReinstate(app: Application, force: boolean) {
    if (this.isRowPending(app)) return;
    this.setRowPending(app, 'reinstate');
    let clearedForConflictDialog = false;
    try {
      const result = await this.appsService.reinstate(
        app._id,
        force || undefined,
      );

      if (result?.conflict === 'newer_application') {
        // The conflict dialog re-enters this method with force=true; release
        // the row guard first so that retry is not swallowed by it.
        this.setRowPending(app, null);
        clearedForConflictDialog = true;
        const status = result.newerStatus;
        const description =
          status === 'pending'
            ? `${app.user?.name || 'This user'} has a new application that is currently pending. Reinstating will restore access from their previous application. Proceed anyway?`
            : `${app.user?.name || 'This user'} has a newer application that was ${status}. Reinstating this older application will restore access despite the more recent decision. Proceed anyway?`;
        this.dialog.create({
          zTitle: 'Newer Application Exists',
          zDescription: description,
          zOkText: 'Yes, Reinstate Anyway',
          zOkDestructive: false,
          zCancelText: 'Cancel',
          zOnOk: () => {
            void this.performReinstate(app, true);
          },
        });
        return;
      }

      toast.success('membership reinstated');
    } catch (e) {
      logger.error('Operation failed', e);
      toast.error('failed to reinstate membership');
    } finally {
      // When the conflict dialog re-entered synchronously, the retry owns the
      // row guard now — do not clear it out from under that in-flight call.
      if (!clearedForConflictDialog) {
        this.setRowPending(app, null);
      }
    }
  }
}
