import {DatePipe} from '@angular/common';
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
import {injectQuery, skipToken} from 'convex-angular';
import {getConvexErrorData} from '@/core/utils/error-message.utils';
import {injectConvexAuthSettled} from '@/core/utils/convex-auth-ready';
import {injectPinnedPaginatedQuery} from '@/core/utils/pinned-paginated-query';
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

type MemberFilter = 'ours' | 'shared';

type MemberRowAction = 'approved' | 'rejected' | 'revoke';

@Component({
  selector: 'app-admin-members-table',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DatePipe,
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

  readonly memberFilter = signal<MemberFilter>('ours');
  readonly selectedTrustedOrganizerId = signal<Id<'organizers'> | null>(null);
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

  /** Debounced signal sent to the Convex search query. */
  private readonly debouncedSearch = signal<string | undefined>(undefined);

  private readonly convexAuthSettled = injectConvexAuthSettled();

  private readonly outgoingTrustLinksQuery = injectQuery(
    api.communities.trust_links.list,
    () => {
      const orgId = this.organizerId();
      return orgId &&
        this.convexAuthSettled() &&
        this.memberFilter() === 'shared'
        ? {organizerId: orgId, direction: 'outgoing' as const}
        : skipToken;
    },
  );

  readonly outgoingTrustLinks = computed(
    () => this.outgoingTrustLinksQuery.data() ?? [],
  );

  readonly activeTrustedOrganizerId = computed<Id<'organizers'> | null>(() => {
    const links = this.outgoingTrustLinks();
    if (links.length === 0) return null;
    const selected = this.selectedTrustedOrganizerId();
    if (
      selected &&
      links.some((link) => link.trustedOrganizerId === selected)
    ) {
      return selected;
    }
    return links[0].trustedOrganizerId;
  });

  readonly isSearching = computed(() => this.debouncedSearch() !== undefined);

  readonly hasNoSharedCommunities = computed(
    () =>
      this.memberFilter() === 'shared' &&
      !this.outgoingTrustLinksQuery.isLoading() &&
      this.outgoingTrustLinks().length === 0,
  );

  /** One empty-state string for both the desktop table and the mobile cards. */
  readonly emptyStateMessage = computed(() => {
    if (this.hasNoSharedCommunities()) {
      return 'no trusted communities configured';
    }
    const query = this.searchQuery().trim();
    return query ? `no results for “${query}”` : 'no members found';
  });

  private readonly membersQuery = injectPinnedPaginatedQuery(
    api.users.profile.listWithApplications,
    () => {
      const orgId = this.organizerId();
      if (!orgId || !this.convexAuthSettled() || this.isSearching()) {
        return skipToken;
      }
      const source = this.memberFilter();
      if (source === 'shared') {
        const trustedOrganizerId = this.activeTrustedOrganizerId();
        if (!trustedOrganizerId) return skipToken;
        return {organizerId: orgId, source, trustedOrganizerId};
      }
      return {organizerId: orgId, source};
    },
    {
      pageSize: this.pageSize,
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

  private readonly membersSearchQuery = injectQuery(
    api.users.profile.searchMembers,
    () => {
      const orgId = this.organizerId();
      const search = this.debouncedSearch();
      if (!orgId || !this.convexAuthSettled() || !search) {
        return skipToken;
      }
      const source = this.memberFilter();
      if (source === 'shared') {
        const trustedOrganizerId = this.activeTrustedOrganizerId();
        if (!trustedOrganizerId) return skipToken;
        return {organizerId: orgId, search, source, trustedOrganizerId};
      }
      return {organizerId: orgId, search, source};
    },
  );

  readonly members = computed(() => {
    if (this.hasNoSharedCommunities()) return [];
    return this.isSearching()
      ? (this.membersSearchQuery.data()?.results ?? [])
      : this.membersQuery.results();
  });

  readonly searchCapped = computed(
    () =>
      this.isSearching() &&
      !this.hasNoSharedCommunities() &&
      this.membersSearchQuery.data()?.searchCapped === true,
  );

  readonly isDone = computed(
    () =>
      this.isSearching() ||
      this.hasNoSharedCommunities() ||
      this.membersQuery.isExhausted(),
  );

  readonly canLoadMore = computed(
    () =>
      !this.isSearching() &&
      !this.hasNoSharedCommunities() &&
      this.membersQuery.canLoadMore(),
  );

  readonly isLoadingMore = computed(
    () => !this.isSearching() && this.membersQuery.isLoadingMore(),
  );

  readonly isLoading = computed(() => {
    if (!this.convexAuthSettled()) return true;
    if (
      this.memberFilter() === 'shared' &&
      this.outgoingTrustLinksQuery.isLoading()
    ) {
      return true;
    }
    if (this.hasNoSharedCommunities()) return false;
    return this.isSearching()
      ? this.membersSearchQuery.isLoading()
      : this.membersQuery.isLoadingFirstPage();
  });

  readonly activeMembers = computed(() =>
    this.members().filter((member) => this.hasCommunityAccess(member)),
  );

  readonly filteredMembers = this.activeMembers;

  setMemberFilter(filter: MemberFilter): void {
    this.memberFilter.set(filter);
  }

  onTrustedOrganizerChange(event: Event): void {
    const target = event.target as HTMLSelectElement;
    if (!target.value) return;
    this.selectedTrustedOrganizerId.set(target.value as Id<'organizers'>);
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
    effect(() => {
      const searchError = this.membersSearchQuery.error();
      if (searchError) {
        logger.error('Member search failed', searchError);
        toast.error('failed to search members');
      }
    });
    this.destroyRef.onDestroy(() => {
      if (this.searchDebounceTimer) clearTimeout(this.searchDebounceTimer);
    });
  }

  /** Refresh data (resets pagination to first page in browse mode) */
  private refreshData() {
    this.showLoadMoreErrorToast.set(false);
    if (!this.isSearching()) {
      this.membersQuery.reset();
    }
  }

  loadMore() {
    if (this.isLoadingMore() || this.isDone()) return;

    this.showLoadMoreErrorToast.set(true);
    const started = this.membersQuery.loadMore();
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
        await this.appsService.revoke(member.application._id, reason);
      } else {
        // Direct and magic-link access are revoked with an organizer-scoped record.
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
      if (getConvexErrorData(e)?.['code'] === 'LAST_ADMIN') {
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
      if (status === 'approved') {
        await this.appsService.approve(member.application._id);
      } else {
        await this.appsService.reject(member.application._id, denyReason);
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
