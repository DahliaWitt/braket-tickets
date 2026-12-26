import {DatePipe, UpperCasePipe} from '@angular/common';
import {
  Component,
  DestroyRef,
  inject,
  input,
  signal,
  effect,
  computed,
  ChangeDetectionStrategy,
} from '@angular/core';
import {
  MembersService,
  type MemberWithApplication,
} from '@/features/admin/services/members.service';
import {ApplicationsService} from '@/features/vetting/services/applications.service';
import {AuthService} from '@/core/services/auth.service';
import {injectPaginatedQuery, skipToken} from 'convex-angular';
import {ConvexError} from 'convex/values';
import {injectConvexAuthSettled} from '@/core/utils/convex-auth-ready';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardCardComponent} from '@ui/components/primitives/card/card.component';
import {BraDialogService} from '@ui/components/composites/dialog/dialog.service';
import {ReasonDialogComponent} from '../reason-dialog/reason-dialog.component';
import {ZardInputDirective} from '@ui/components/primitives/input/input.directive';
import {ZardSkeletonComponent} from '@ui/components/primitives/skeleton/skeleton.component';
import {BraStatusBadgeComponent} from '@ui/components/primitives/status-badge/status-badge.component';
import {EmptyStateComponent} from '@ui/components/primitives/empty-state/empty-state.component';
import {toast} from 'ngx-sonner';
import {logger} from '@/utils/logger';
import {api} from '@convex/_generated/api';
import {type Id} from '@convex/_generated/dataModel';
import {ADMIN_DATE} from '@/features/admin/utils/date-formats';
import {nameInitial} from '@ui/utils/name-initial';

type MemberFilter = 'all' | 'ours' | 'shared';

type MemberRowAction = 'approved' | 'rejected' | 'revoke';

@Component({
  selector: 'app-admin-members-table',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DatePipe,
    UpperCasePipe,
    ZardButtonComponent,
    ZardCardComponent,
    ZardInputDirective,
    ZardSkeletonComponent,
    BraStatusBadgeComponent,
    EmptyStateComponent,
  ],
  templateUrl: './members-table.component.html',
})
// NOTE: Template uses bracket notation for optional user fields. Dot notation works equally
// well since Doc<'users'> includes these fields. Bracket notation is used consistently across
// the template for all optional user fields (name, email).
export class AdminMembersTableComponent {
  private membersService = inject(MembersService);
  private appsService = inject(ApplicationsService);
  private auth = inject(AuthService);
  private dialog = inject(BraDialogService);

  readonly organizerId = input<Id<'organizers'> | undefined>(undefined);

  private readonly destroyRef = inject(DestroyRef);
  private readonly pageSize = 20;
  private readonly showLoadMoreErrorToast = signal(false);
  private searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  readonly memberFilter = signal<MemberFilter>('all');
  /** Immediate signal for binding to the input value. */
  readonly searchQuery = signal('');

  /** Shared admin date format for the joined column (desktop + mobile). */
  protected readonly ADMIN_DATE = ADMIN_DATE;
  protected readonly nameInitial = nameInitial;

  /**
   * Rows with a mutation in flight, keyed by member user id. Guards the
   * approve/reject/revoke buttons against double-fire in zoneless mode.
   */
  private readonly pendingActions = signal<
    ReadonlyMap<string, MemberRowAction>
  >(new Map());

  /** One empty-state string for both the desktop table and the mobile cards. */
  readonly emptyStateMessage = computed(() => {
    const query = this.searchQuery();
    return query ? `no results for “${query}”` : 'no members found';
  });
  /** Debounced signal sent to the Convex query. */
  private readonly debouncedSearch = signal<string | undefined>(undefined);

  private readonly convexAuthSettled = injectConvexAuthSettled();

  // NOTE: injectPaginatedQuery always sends paginationOpts even when searching.
  // The backend ignores them when a search term is present and returns a single
  // non-paginated page (isDone: true). This is inherent to the paginated query
  // API — no clean workaround without a separate non-paginated query.
  private readonly membersQuery = injectPaginatedQuery(
    api.users.profile.listWithApplications,
    () => {
      const orgId = this.organizerId();
      const search = this.debouncedSearch();
      return orgId && this.convexAuthSettled()
        ? {organizerId: orgId, search}
        : skipToken;
    },
    {
      initialNumItems: this.pageSize,
      onError: (error) => {
        logger.error('Operation failed', error);
        toast.error(
          this.showLoadMoreErrorToast()
            ? 'failed to load more members'
            : 'failed to load members',
        );
        this.showLoadMoreErrorToast.set(false);
      },
    },
  );

  members = this.membersQuery.results;
  isDone = this.membersQuery.isExhausted;
  canLoadMore = this.membersQuery.canLoadMore;
  isLoadingMore = this.membersQuery.isLoadingMore;

  readonly isLoading = computed(
    () => !this.convexAuthSettled() || this.membersQuery.isLoadingFirstPage(),
  );

  readonly activeMembers = computed(() =>
    this.members().filter((member) => this.hasCommunityAccess(member)),
  );

  readonly filteredMembers = computed(() => {
    const activeMembers = this.activeMembers();
    const filter = this.memberFilter();
    if (filter === 'all') {
      return activeMembers;
    } else if (filter === 'ours') {
      return activeMembers.filter((m) => m.communityAccessSource !== 'shared');
    } else {
      return activeMembers.filter((m) => m.communityAccessSource === 'shared');
    }
  });

  setMemberFilter(filter: MemberFilter): void {
    this.memberFilter.set(filter);
  }

  onSearchInput(event: Event): void {
    const target = event.target as HTMLInputElement;
    this.searchQuery.set(target.value);

    if (this.searchDebounceTimer) clearTimeout(this.searchDebounceTimer);
    const trimmed = target.value.trim();
    this.searchDebounceTimer = setTimeout(() => {
      this.debouncedSearch.set(trimmed || undefined);
    }, 300);
  }

  constructor() {
    effect(() => {
      const isLoadingMore = this.membersQuery.isLoadingMore();
      const error = this.membersQuery.error();
      if (!isLoadingMore && !error) {
        this.showLoadMoreErrorToast.set(false);
      }
    });
    this.destroyRef.onDestroy(() => {
      if (this.searchDebounceTimer) clearTimeout(this.searchDebounceTimer);
    });
  }

  /** Refresh data (resets pagination to first page) */
  private refreshData() {
    this.showLoadMoreErrorToast.set(false);
    this.membersQuery.reset();
  }

  loadMore() {
    if (this.isLoadingMore() || this.isDone()) return;

    this.showLoadMoreErrorToast.set(true);
    const started = this.membersQuery.loadMore(this.pageSize);
    if (!started) {
      this.showLoadMoreErrorToast.set(false);
    }
  }

  isCurrentUser(member: MemberWithApplication): boolean {
    return member.user._id === this.auth.currentUser()?._id;
  }

  hasCommunityAccess(member: MemberWithApplication): boolean {
    return member.communityAccessSource !== undefined;
  }

  getMemberStatusLabel(member: MemberWithApplication): string {
    switch (member.communityAccessSource) {
      case 'approved_application':
        return 'APPROVED';
      case 'magic_link':
        return 'MAGIC LINK';
      case 'direct_member':
        return 'DIRECT MEMBER';
      case 'shared':
        return 'SHARED';
      case undefined:
        return member.application?.status.toUpperCase() ?? 'NO APPLICATION';
      default:
        return 'UNKNOWN';
    }
  }

  memberActionLabel(member: MemberWithApplication): string {
    const name = member.user['name'] || member.user['email'] || 'member';
    const email =
      member.user['email'] && member.user['email'] !== name
        ? `, ${member.user['email']}`
        : '';
    return `${name}${email}, id ${this.idSuffix(member.user._id)}`;
  }

  shouldShowTrustSource(member: MemberWithApplication): boolean {
    return (
      member.communityAccessSource === 'shared' &&
      member.trustedViaOrganizerName !== undefined
    );
  }

  isSharedAccess(member: MemberWithApplication): boolean {
    return member.communityAccessSource === 'shared';
  }

  canRevokeMembership(member: MemberWithApplication): boolean {
    return (
      this.hasCommunityAccess(member) &&
      !this.isCurrentUser(member) &&
      !this.isSharedAccess(member)
    );
  }

  private shouldRevokeViaApplication(member: MemberWithApplication): boolean {
    return (
      member.communityAccessSource === 'approved_application' &&
      member.application?.status === 'approved'
    );
  }

  canReviewApplication(member: MemberWithApplication): boolean {
    return member.application?.status === 'pending';
  }

  /** True when any action for this row is in flight. */
  isRowPending(member: MemberWithApplication): boolean {
    return this.pendingActions().has(member.user._id);
  }

  /** True when this specific action for this row is in flight. */
  isActionPending(
    member: MemberWithApplication,
    action: MemberRowAction,
  ): boolean {
    return this.pendingActions().get(member.user._id) === action;
  }

  private setRowPending(
    member: MemberWithApplication,
    action: MemberRowAction | null,
  ): void {
    this.pendingActions.update((current) => {
      const next = new Map(current);
      if (action === null) {
        next.delete(member.user._id);
      } else {
        next.set(member.user._id, action);
      }
      return next;
    });
  }

  revokeMembership(member: MemberWithApplication): void {
    if (!this.canRevokeMembership(member) || this.isRowPending(member)) {
      return;
    }

    this.dialog.create<ReasonDialogComponent, {visibilityLabel: string}>({
      zTitle: 'Revoke Membership',
      zDescription: member.isCommunityAdmin
        ? `Are you sure you want to revoke membership for ${member.user['name']}? this will also revoke their community admin role and remove their ticket access and any door staff role.`
        : `Are you sure you want to revoke membership for ${member.user['name']}? this will remove their ticket access and any door staff role.`,
      zOkText: 'Yes, Revoke',
      zOkDestructive: true,
      zCancelText: 'Cancel',
      zContent: ReasonDialogComponent,
      zData: {visibilityLabel: 'VISIBLE TO THE MEMBER'},
      zOnOk: (instance) => {
        const reason = instance?.reason() || undefined;
        void this.performRevoke(member, reason);
      },
    });
  }

  private async performRevoke(member: MemberWithApplication, reason?: string) {
    if (this.isRowPending(member)) return;
    this.setRowPending(member, 'revoke');
    try {
      if (this.shouldRevokeViaApplication(member) && member.application) {
        // applications.revoke is the canonical direct-approval revocation path.
        const processorId = this.auth.currentUser()?._id;
        if (!processorId) throw new Error('No user');
        await this.appsService.revoke(
          member.application._id,
          processorId,
          reason,
        );
      } else {
        // Shared and magic-link access are revoked with an organizer-scoped record.
        const organizerId = this.organizerId();
        if (!organizerId) throw new Error('Missing organizer ID');
        await this.membersService.revokeMembership(
          member.user._id,
          organizerId,
        );
      }

      toast.success('membership revoked');
      this.refreshData();
    } catch (e: unknown) {
      logger.error('Operation failed', e);
      if (
        e instanceof ConvexError &&
        typeof e.data === 'object' &&
        e.data !== null &&
        (e.data as Record<string, unknown>)['code'] === 'LAST_ADMIN'
      ) {
        toast.error(
          'cannot revoke the last community admin. assign another admin first.',
        );
      } else {
        toast.error('failed to revoke membership');
      }
    } finally {
      this.setRowPending(member, null);
    }
  }

  updateAppStatus(
    member: MemberWithApplication,
    status: 'approved' | 'rejected',
  ): void {
    if (!member.application || this.isRowPending(member)) return;
    if (!this.canReviewApplication(member)) {
      toast.error('only pending applications can be approved or rejected');
      return;
    }

    if (status === 'rejected') {
      this.dialog.create<
        ReasonDialogComponent,
        {visibilityLabel: string; reasonLabel?: string; placeholder?: string}
      >({
        zTitle: 'Reject Application',
        zDescription: `Are you sure you want to reject ${member.user['name']}?`,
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
          void this.performAppStatusUpdate(member, status, denyReason);
        },
      });
    } else {
      void this.performAppStatusUpdate(member, status);
    }
  }

  private async performAppStatusUpdate(
    member: MemberWithApplication,
    status: 'approved' | 'rejected',
    denyReason?: string,
  ) {
    if (!member.application || this.isRowPending(member)) return;
    this.setRowPending(member, status);

    try {
      const processorId = this.auth.currentUser()?._id;
      if (!processorId) throw new Error('No user');
      if (status === 'approved') {
        await this.appsService.approve(
          member.application._id,
          member.user._id,
          processorId,
        );
      } else {
        await this.appsService.reject(
          member.application._id,
          processorId,
          denyReason,
        );
      }
      toast.success(`membership application ${status}`);
      this.refreshData();
    } catch (e) {
      logger.error('Operation failed', e);
      toast.error(`failed to ${status === 'approved' ? 'approve' : 'reject'}`);
    } finally {
      this.setRowPending(member, null);
    }
  }

  private idSuffix(id: string): string {
    return (id.length <= 8 ? id : id.slice(-6)).toUpperCase();
  }
}
