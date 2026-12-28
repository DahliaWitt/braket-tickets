import {
  afterNextRender,
  Component,
  ChangeDetectionStrategy,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  linkedSignal,
  signal,
  type TemplateRef,
  untracked,
  viewChild,
} from '@angular/core';
import {toSignal} from '@angular/core/rxjs-interop';
import {DatePipe} from '@angular/common';
import {ActivatedRoute, Router} from '@angular/router';
import {toast} from 'ngx-sonner';
import {api} from '@convex/_generated/api';
import type {Id} from '@convex/_generated/dataModel';
import {AuthService} from '@/core/services/auth.service';
import {isConvexId} from '@/core/utils/convex-id';
import {injectConvexAuthReady} from '@/core/utils/convex-auth-ready';
import {
  injectMutation,
  injectQueries,
  injectQuery,
  skipToken,
} from 'convex-angular';
import {
  DashboardShellComponent,
  type DashboardTab,
} from '@ui/components/composites/dashboard-shell/dashboard-shell.component';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {BraCommunityAvatarComponent} from '@ui/components/primitives/community-avatar/community-avatar.component';
import type {BraDialogRef} from '@ui/components/composites/dialog/dialog-ref';
import {BraDialogService} from '@ui/components/composites/dialog/dialog.service';
import {BraAlertDialogService} from '@ui/components/composites/alert-dialog/alert-dialog.service';
import {
  confirmDiscardUnsavedChanges,
  type HasUnsavedChanges,
} from '../../guards/unsaved-changes.guard';
import {
  isCommunityAdminTab,
  type CommunityAdminTab,
} from '@/features/admin/admin-route-guards';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {ZardInputDirective} from '@ui/components/primitives/input/input.directive';
import {ZardSkeletonComponent} from '@ui/components/primitives/skeleton/skeleton.component';
import {CommunityContextService} from '@/features/admin/services/community-context.service';
import {CardListSkeletonComponent} from '@/features/admin/components/card-list-skeleton/card-list-skeleton.component';
import {CommunitySelectorComponent} from '@/features/admin/components/community-selector/community-selector.component';
import {AdminApplicationsTableComponent} from '@/features/admin/components/applications-table/applications-table.component';
import {AdminMembersTableComponent} from '@/features/admin/components/members-table/members-table.component';
import {AdminEventsTableComponent} from '@/features/admin/components/events-table/events-table.component';
import {CommunityAdminSettingsComponent} from '../community-admin-settings/community-admin-settings.component';
import {parseStripeOnboardingQuery} from '../community-admin-settings/community-admin-settings.helpers';
import {AdminOverrideBannerComponent} from '../../components/admin-override-banner/admin-override-banner.component';
import {AuditLogTableComponent} from '@/features/admin/components/audit-log-table/audit-log-table.component';
import {SharedVettingTableComponent} from '../../components/shared-vetting-table/shared-vetting-table.component';
import {ZardAlertComponent} from '@ui/components/primitives/alert/alert.component';
import {ZardTooltipDirective} from '@ui/components/primitives/tooltip/tooltip';
import {BraStatusBadgeComponent} from '@ui/components/primitives/status-badge/status-badge.component';
import {logger} from '@/utils/logger';
import {extractErrorMessage} from '@/core/utils/error-message.utils';
import {BrowserPlatformService} from '@/core/services/browser-platform.service';
import {copyWithToast} from '@/utils/clipboard';
import {COMMUNITY_ADMIN_TABS} from './community-admin-tabs';
import {ADMIN_DATE} from '@/features/admin/utils/date-formats';

@Component({
  selector: 'app-community-admin',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DatePipe,
    DashboardShellComponent,
    BraCommunityAvatarComponent,
    ZardButtonComponent,
    ZardIconComponent,
    ZardInputDirective,
    ZardSkeletonComponent,
    CardListSkeletonComponent,
    CommunitySelectorComponent,
    AdminApplicationsTableComponent,
    AdminMembersTableComponent,
    AdminEventsTableComponent,
    CommunityAdminSettingsComponent,
    AdminOverrideBannerComponent,
    AuditLogTableComponent,
    SharedVettingTableComponent,
    ZardAlertComponent,
    ZardTooltipDirective,
    BraStatusBadgeComponent,
  ],
  templateUrl: './community-admin.component.html',
})
export class CommunityAdminComponent implements HasUnsavedChanges {
  protected readonly ADMIN_DATE = ADMIN_DATE;

  private readonly auth = inject(AuthService);
  private readonly convexAuthReady = injectConvexAuthReady();
  private readonly createLinkMutation = injectMutation(
    api.communities.invite_links.create,
  );
  private readonly updateLinkStatusMutation = injectMutation(
    api.communities.invite_links.updateStatus,
  );
  readonly communityCtx = inject(CommunityContextService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly queryParamMap = toSignal(this.route.queryParamMap, {
    requireSync: true,
  });
  private readonly pinnedCommunityId = computed(() => {
    const params = this.queryParamMap();
    // Stripe embeds the organizer ID in ?community=, even when a slug matches it.
    const community = params.get('community');
    return (
      params.get('communityId') ??
      (parseStripeOnboardingQuery(params) && isConvexId(community)
        ? community
        : null)
    );
  });
  private readonly pinnedCommunity = computed(() => {
    const params = this.queryParamMap();
    return params.get('community') ?? params.get('organizerId');
  });
  private readonly routeParamMap = toSignal(this.route.paramMap, {
    requireSync: true,
  });
  private readonly alertDialog = inject(BraAlertDialogService);
  private readonly browser = inject(BrowserPlatformService);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly settingsComponent = viewChild(
    CommunityAdminSettingsComponent,
  );
  private readonly lastHandledCommunityParam = signal<string | null>(null);
  private readonly activeParamQuerySlug = signal<string | null>(null);
  private readonly activeParamQueryId = signal<Id<'organizers'> | null>(null);
  private readonly invalidCommunityIdParam = signal<string | null>(null);
  private readonly resolvedParamId = signal<Id<'organizers'> | null>(null);
  private readonly resolvedParamSlug = signal<{
    id: Id<'organizers'>;
    slug: string;
  } | null>(null);

  /**
   * Resolves `?community=` once: a match clears `activeParamQuerySlug`, which
   * ends the subscription, so a later rename or edit cannot change the
   * selection. Handle results in `onSuccess`, not in an effect on `data()`,
   * because `data()` still holds the previous slug's result while args change.
   */
  private readonly communityLookupQuery = injectQuery(
    api.communities.profile.getAdminBySlugOrId,
    () => {
      const slugOrId = this.activeParamQuerySlug();
      return slugOrId && this.convexAuthReady() ? {slugOrId} : skipToken;
    },
    {
      onSuccess: (community) => {
        if (!community) return;
        this.resolvedParamId.set(community._id);
        this.resolvedParamSlug.set(
          community.slug ? {id: community._id, slug: community.slug} : null,
        );
        this.communityCtx.selectCommunity(community._id);
        this.activeParamQuerySlug.set(null);
      },
      onError: (error) => {
        logger.error('Failed to resolve ?community slug', error);
      },
    },
  );

  /**
   * Exact-ID lookup for `?communityId=` (used by legacy `/admin/communities/:id/edit`
   * redirects) so another community's slug cannot hijack an organizer ID.
   */
  private readonly communityByIdLookupQuery = injectQuery(
    api.communities.profile.getAdmin,
    () => {
      const id = this.activeParamQueryId();
      return id && this.convexAuthReady() ? {id} : skipToken;
    },
    {
      onSuccess: (community) => {
        if (!community) return;
        this.resolvedParamId.set(community._id);
        this.communityCtx.selectCommunity(community._id);
        this.activeParamQueryId.set(null);
      },
      onError: (error) => {
        logger.error('Failed to resolve ?communityId', error);
      },
    },
  );

  private readonly lookupError = computed(
    () =>
      (this.activeParamQuerySlug() !== null &&
        this.communityLookupQuery.status() === 'error') ||
      (this.activeParamQueryId() !== null &&
        this.communityByIdLookupQuery.status() === 'error'),
  );
  private readonly lookupFailedSlug = computed(() => {
    const invalidId = this.invalidCommunityIdParam();
    if (invalidId !== null) return invalidId;
    const id = this.activeParamQueryId();
    if (id !== null) {
      return this.communityByIdLookupQuery.status() === 'success' &&
        this.communityByIdLookupQuery.data() === null
        ? id
        : null;
    }
    const slug = this.activeParamQuerySlug();
    if (slug === null) return null;
    if (this.communityLookupQuery.status() !== 'success') return null;
    return this.communityLookupQuery.data() === null ? slug : null;
  });
  readonly isResolvingCommunityParam = computed(
    () =>
      (this.activeParamQuerySlug() !== null ||
        this.activeParamQueryId() !== null) &&
      !this.lookupError() &&
      this.lookupFailedSlug() === null,
  );
  readonly hasLoadError = computed(
    () => this.communityCtx.hasError() || this.lookupError(),
  );

  protected readonly showLoading = computed(
    () =>
      !this.hasLoadError() &&
      (this.communityCtx.isLoading() || this.isResolvingCommunityParam()),
  );

  private readonly communityQueries = injectQueries(
    () => {
      const id = this.communityCtx.selectedCommunityId();
      const isBlocked =
        this.isResolvingCommunityParam() ||
        this.hasLoadError() ||
        this.unresolvedCommunitySlug() !== null;
      const isMagicLinks = this.activeTab() === 'magic-links';
      return {
        isMemberOf:
          id && !isBlocked
            ? {
                query: api.communities.admins.isMemberOf,
                args: {organizerId: id},
              }
            : skipToken,
        community: id
          ? {query: api.communities.public.get, args: {id}}
          : skipToken,
        links:
          isMagicLinks && id && !isBlocked
            ? {
                query: api.communities.invite_links.listMyLinks,
                args: {organizerId: id},
              }
            : skipToken,
        linksPast:
          isMagicLinks && id && !isBlocked
            ? {
                query: api.communities.invite_links.listPastMyLinks,
                args: {organizerId: id},
              }
            : skipToken,
      };
    },
    {
      onError: (key, error) => {
        if (key === 'links') {
          logger.error('Failed to load magic links', error);
          toast.error('Failed to load your magic links');
        } else if (key === 'linksPast') {
          logger.error('Failed to load past magic links', error);
          toast.error('Failed to load past magic links');
        }
      },
    },
  );

  readonly isAdminOverride = computed(() => {
    if (
      this.isResolvingCommunityParam() ||
      this.hasLoadError() ||
      this.unresolvedCommunitySlug() !== null
    ) {
      return false;
    }
    return (
      this.auth.userRole() === 'root_admin' &&
      this.communityQueries.results().isMemberOf === false
    );
  });

  /** Full community document for the selected community (logo, status, etc.) */
  readonly communityDoc = computed(() => {
    const selectedId = this.communityCtx.selectedCommunityId();
    const doc = this.communityQueries.results().community ?? null;
    return doc && selectedId && doc._id === selectedId ? doc : null;
  });
  readonly communityName = computed(
    () =>
      this.communityDoc()?.name ?? this.communityCtx.selectedCommunityName(),
  );
  readonly communityLogo = computed(() => this.communityDoc()?.logoUrl ?? null);
  readonly communityStatus = computed(
    () => this.communityDoc()?.status ?? 'draft',
  );
  readonly tabQueryParams = computed(() => {
    // selectedCommunityId() stays null until the admin context loads, so keep
    // the raw URL parameter until then.
    if (
      !this.convexAuthReady() ||
      this.hasLoadError() ||
      !this.communityCtx.isLoaded()
    ) {
      const communityId = this.pinnedCommunityId();
      if (communityId) return {communityId};
      const community = this.pinnedCommunity();
      return community ? {community} : null;
    }
    const unresolved = this.unresolvedCommunitySlug();
    if (unresolved) {
      return this.pinnedCommunityId()
        ? {communityId: unresolved}
        : {community: unresolved};
    }
    if (this.isResolvingCommunityParam()) {
      const pendingId = this.activeParamQueryId();
      if (pendingId) return {communityId: pendingId};
      const pending = this.lastHandledCommunityParam();
      return pending ? {community: pending} : null;
    }
    const selectedId = this.communityCtx.selectedCommunityId();
    if (!selectedId) return null;
    const doc = this.communityDoc();
    const slug =
      (doc && doc._id === selectedId ? doc.slug : null) ??
      this.communityCtx.resolvedSlugFor(selectedId);
    return {community: slug ?? selectedId};
  });

  readonly unresolvedCommunitySlug = computed<string | null>(() => {
    if (this.hasLoadError()) return null;
    const failed = this.lookupFailedSlug();
    if (failed !== null) return failed;

    const param = this.pinnedCommunityId() ?? this.pinnedCommunity();
    const resolvedId = this.resolvedParamId();
    if (
      param !== null &&
      resolvedId !== null &&
      this.communityCtx.isLoaded() &&
      !this.communityCtx.communities().includes(resolvedId)
    ) {
      return param;
    }

    return null;
  });

  constructor() {
    // The overlay can outlive the Magic Links tab or its selected community.
    effect((onCleanup) => {
      if (this.createLinkContent() && this.communityCtx.selectedCommunityId()) {
        onCleanup(() => this.createDialog?.close());
      }
    });
    effect(() => {
      const qp = this.queryParamMap();
      const legacyOrgId = qp.get('organizerId');
      const communityIdParam = this.pinnedCommunityId();
      const communityParam = this.pinnedCommunity();
      const effectiveKey = communityIdParam
        ? `id:${communityIdParam}`
        : communityParam;

      // Invalidate in-flight lookups on auth loss. The next confirmation
      // resolves only the current URL, even if the parameter stayed the same.
      if (!this.convexAuthReady() || !effectiveKey) {
        this.lastHandledCommunityParam.set(null);
        this.activeParamQuerySlug.set(null);
        this.activeParamQueryId.set(null);
        this.invalidCommunityIdParam.set(null);
        this.resolvedParamId.set(null);
        this.resolvedParamSlug.set(null);
        return;
      }
      if (untracked(() => this.lastHandledCommunityParam()) === effectiveKey)
        return;
      this.lastHandledCommunityParam.set(effectiveKey);
      this.resolvedParamId.set(null);
      this.resolvedParamSlug.set(null);
      this.invalidCommunityIdParam.set(null);

      if (communityIdParam) {
        this.activeParamQuerySlug.set(null);
        if (!isConvexId(communityIdParam)) {
          this.activeParamQueryId.set(null);
          this.invalidCommunityIdParam.set(communityIdParam);
          return;
        }
        this.activeParamQueryId.set(communityIdParam as Id<'organizers'>);
        return;
      }

      this.activeParamQueryId.set(null);

      if (legacyOrgId && !qp.get('community')) {
        afterNextRender(
          () => {
            void this.router.navigate([], {
              relativeTo: this.route,
              queryParams: {organizerId: null, community: legacyOrgId},
              queryParamsHandling: 'merge',
              replaceUrl: true,
            });
          },
          {injector: this.injector},
        );
      }

      // Skip redundant lookup + skeleton flash when the URL param already
      // matches the active selection's unique slug (matching backend slug-first
      // resolution). ID params always resolve through the backend so an org
      // whose slug equals another org's ID cannot resolve inconsistently.
      const activeId = untracked(() => this.communityCtx.selectedCommunityId());
      const activeDoc = untracked(() => this.communityDoc());
      const activeSlug =
        activeId !== null
          ? (untracked(() => this.communityCtx.resolvedSlugFor(activeId)) ??
            (activeDoc && activeDoc._id === activeId ? activeDoc.slug : null))
          : null;
      if (
        activeId !== null &&
        activeSlug != null &&
        communityParam === activeSlug
      ) {
        this.activeParamQuerySlug.set(null);
        this.resolvedParamId.set(activeId);
        this.resolvedParamSlug.set({id: activeId, slug: activeSlug});
        this.communityCtx.selectCommunity(activeId);
        return;
      }

      this.activeParamQuerySlug.set(communityParam);
    });

    // After a rename, the old slug in ?community= no longer finds the community.
    let previousDoc: ReturnType<typeof this.communityDoc> = null;
    effect(() => {
      const doc = this.communityDoc();
      const baseline = this.resolvedParamSlug();
      if (!doc) return;
      const previousSlug =
        previousDoc?._id === doc._id ? previousDoc.slug : null;
      const baselineSlug = baseline?.id === doc._id ? baseline.slug : null;
      previousDoc = doc;
      const pinned = untracked(this.pinnedCommunity);
      if (
        doc.slug &&
        pinned &&
        pinned !== doc.slug &&
        (pinned === previousSlug || pinned === baselineSlug)
      ) {
        void this.router.navigate([], {
          relativeTo: this.route,
          queryParams: {community: doc.slug},
          queryParamsHandling: 'merge',
          replaceUrl: true,
          scroll: 'manual',
        });
      }
    });

    // Notify the user when live revocation drops the active community while no
    // explicit ?community= param is pinned, so fallback to another community is
    // visible rather than silent.
    let previousActiveId: Id<'organizers'> | null = null;
    effect(() => {
      const currentId = this.communityCtx.selectedCommunityId();
      const loaded = this.communityCtx.isLoaded();
      const communities = this.communityCtx.communities();
      const hasParam = untracked(
        () => this.lastHandledCommunityParam() !== null,
      );
      if (
        loaded &&
        !hasParam &&
        previousActiveId !== null &&
        currentId !== previousActiveId &&
        !communities.includes(previousActiveId)
      ) {
        const previousName = untracked(() =>
          this.communityCtx.resolvedNameFor(previousActiveId!),
        );
        toast.warning(
          previousName
            ? `Your admin access to ${previousName} was removed.`
            : 'Your admin access to the previous community was removed.',
        );
      }
      if (loaded) {
        previousActiveId = currentId;
      }
    });
  }

  readonly tabs = COMMUNITY_ADMIN_TABS;
  readonly tab = input<string>();
  readonly activeTab = computed<CommunityAdminTab>(() => {
    const t = this.routeParamMap().get('tab') ?? this.tab();
    return t && isCommunityAdminTab(t) ? t : 'pending';
  });

  protected readonly settingsSuspended = computed(
    () =>
      !this.communityCtx.isLoaded() ||
      this.isResolvingCommunityParam() ||
      this.hasLoadError(),
  );

  // The cached session can identify a different account after a cross-tab
  // login. Only the Convex caller and community together can reclaim a draft.
  protected readonly settingsViews = linkedSignal<
    string | null,
    {userId: Id<'users'>; communityId: Id<'organizers'>}[]
  >({
    source: () =>
      this.activeTab() === 'settings' ? this.auth.sessionUserId() : null,
    computation: (sessionUserId, previous) => {
      if (!sessionUserId || this.unresolvedCommunitySlug()) return [];
      const current =
        previous?.source === sessionUserId ? previous.value[0] : undefined;
      const userId = this.communityCtx.adminUserId();
      if (this.settingsSuspended()) {
        if (!current) return [];
        if (!this.communityCtx.isLoaded()) return [current];
        return current.userId === userId &&
          this.communityCtx.communities().includes(current.communityId)
          ? [current]
          : [];
      }
      const communityId = this.communityCtx.selectedCommunityId();
      if (!userId || !communityId) return [];
      return current?.userId === userId && current.communityId === communityId
        ? [current]
        : [{userId, communityId}];
    },
  });

  protected retryCommunityLoad(): void {
    if (!this.convexAuthReady()) {
      this.auth.retryConvexAuth();
      return;
    }
    if (this.communityCtx.hasError()) this.communityCtx.retry();
    if (this.activeParamQuerySlug() !== null && this.lookupError()) {
      this.communityLookupQuery.refetch();
    }
    if (this.activeParamQueryId() !== null && this.lookupError()) {
      this.communityByIdLookupQuery.refetch();
    }
  }

  isDirty(): boolean {
    return (
      this.activeTab() === 'settings' &&
      (this.settingsComponent()?.isDirty() ?? false)
    );
  }

  readonly handleBeforeTabChange = (
    _tab: DashboardTab,
  ): Promise<boolean> | boolean => {
    if (!this.isDirty()) return true;
    return confirmDiscardUnsavedChanges(this.alertDialog);
  };

  protected communityLabel(id: Id<'organizers'>): string {
    const resolved = this.communityCtx.resolvedNameFor(id);
    if (resolved) return resolved;
    const doc = this.communityDoc();
    if (doc && doc._id === id) return doc.name;
    return id;
  }

  pickCommunity(id: Id<'organizers'>): void {
    this.activeParamQuerySlug.set(null);
    this.activeParamQueryId.set(null);
    this.invalidCommunityIdParam.set(null);
    this.resolvedParamId.set(null);
    this.communityCtx.selectCommunity(id);
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {community: null, communityId: null},
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  /** Raw query data or empty array while loading */
  readonly links = computed(() => this.communityQueries.results().links ?? []);
  readonly isLoading = computed(
    () => this.communityQueries.statuses().links === 'pending',
  );

  readonly linksFilter = signal<'active' | 'past'>('active');
  readonly pastLinks = computed(
    () => this.communityQueries.results().linksPast ?? [],
  );
  readonly pastLinksCount = computed(() => this.pastLinks().length);

  /** Summary stats */
  readonly totalLinks = computed(() => this.links().length);
  readonly totalRedemptions = computed(() =>
    this.links().reduce((sum, link) => sum + link.redemptionCount, 0),
  );
  readonly activeLinks = computed(
    () => this.links().filter((link) => link.status === 'active').length,
  );

  /** Create dialog state */
  private readonly dialog = inject(BraDialogService);
  private readonly createLinkContent =
    viewChild<TemplateRef<unknown>>('createLinkContent');
  private readonly createLinkButton = viewChild<
    ZardButtonComponent,
    ElementRef<HTMLButtonElement>
  >('createLinkButton', {read: ElementRef});
  private createDialog?: BraDialogRef;
  readonly isCreating = this.createLinkMutation.isLoading;
  readonly createFormLabel = signal('');
  readonly createFormMaxRedemptions = signal('');
  readonly createFormExpires = signal('');
  readonly clipboardStatus = signal<{message: string; copied: boolean} | null>(
    null,
  );
  readonly createdLinkTokens = signal<Record<string, string>>({});

  openCreateDialog(): void {
    const content = this.createLinkContent();
    if (!content || this.createDialog) return;

    this.createFormLabel.set('');
    this.createFormMaxRedemptions.set('');
    this.createFormExpires.set('');

    this.createDialog = this.dialog.create({
      zTitle: 'Create Link',
      zContent: content,
      zCustomClasses: 'ph-no-capture sm:max-w-md',
      zHideFooter: true,
    });
    this.createDialog.afterClosed$.subscribe(() => {
      this.createDialog = undefined;
      if (this.destroyRef.destroyed) return;
      // The first successful creation replaces the empty-state trigger, which
      // drops the focus the dialog just returned to it.
      afterNextRender(
        () => {
          const button = this.createLinkButton()?.nativeElement;
          if (
            button &&
            button.ownerDocument.activeElement === button.ownerDocument.body
          ) {
            button.focus();
          }
        },
        {injector: this.injector},
      );
    });
  }

  async createLink(dialogRef: BraDialogRef) {
    if (this.isCreating()) return;

    try {
      const organizerId = this.communityCtx.selectedCommunityId();
      if (!organizerId) {
        toast.error('Select a community before creating a magic link');
        return;
      }

      const label = this.createFormLabel().trim() || undefined;
      const maxStr = this.createFormMaxRedemptions().trim();
      const maxRedemptions = maxStr ? parseInt(maxStr, 10) : undefined;
      const expiresStr = this.createFormExpires().trim();
      const expiresAt = expiresStr ? new Date(expiresStr).getTime() : undefined;

      if (
        maxRedemptions !== undefined &&
        (isNaN(maxRedemptions) || maxRedemptions < 1)
      ) {
        toast.error('Max redemptions must be at least 1');
        return;
      }

      if (expiresAt !== undefined && expiresAt <= Date.now()) {
        toast.error('Expiration date must be in the future');
        return;
      }

      const result = await this.createLinkMutation.mutate({
        organizerId,
        label,
        expiresAt,
        maxRedemptions,
      });

      toast.success('Magic link created');
      dialogRef.close();
      this.createdLinkTokens.update((tokens) => ({
        ...tokens,
        [result.linkId]: result.token,
      }));

      await this.copyClipboardWithFeedback(
        this.browser.absoluteUrl(`/invite/${result.token}`),
        `Copied link for ${label ?? 'new link'}`,
        'Link created, but not copied. Use its copy button before you leave this page.',
      );
    } catch (e) {
      logger.error('Failed to create magic link', e);
      const message = extractErrorMessage(e) || 'Failed to create link';
      toast.error(message);
    }
  }

  async copyLink(token: string, link?: {label?: string; tokenPrefix?: string}) {
    const url = this.browser.absoluteUrl(`/invite/${token}`);
    const identifier = link ? this.getLinkIdentifier(link) : token.slice(0, 8);
    await this.copyClipboardWithFeedback(
      url,
      `Copied link for ${identifier}`,
      'Failed to copy link',
    );
  }

  async updateLinkStatus(
    linkId: Id<'magic_links'>,
    action: 'pause' | 'resume' | 'delete',
  ) {
    try {
      await this.updateLinkStatusMutation.mutate({
        linkId,
        action,
      });
      const labels: Record<string, string> = {
        pause: 'Link paused',
        resume: 'Link resumed',
        delete: 'Link deleted',
      };
      toast.success(labels[action]);
    } catch (e) {
      logger.error(`Failed to ${action} link`, e);
      const message = extractErrorMessage(e) || `Failed to ${action} link`;
      toast.error(message);
    }
  }

  confirmPause(linkId: Id<'magic_links'>, label: string | undefined) {
    this.alertDialog.confirm({
      zTitle: 'Pause Link',
      zDescription: `Pause "${label || 'this link'}"? Visitors will not be able to use it until you resume it.`,
      zOkText: 'Pause Link',
      zCancelText: 'Keep Active',
      zMaskClosable: false,
      zOnOk: () => this.updateLinkStatus(linkId, 'pause'),
    });
  }

  confirmDelete(linkId: Id<'magic_links'>, label: string | undefined) {
    this.alertDialog.confirm({
      zTitle: 'Delete Link',
      zDescription: `Permanently delete "${label || 'this link'}"? This cannot be undone.`,
      zOkText: 'Delete Link',
      zOkDestructive: true,
      zCancelText: 'Cancel',
      zMaskClosable: false,
      zOnOk: () => this.updateLinkStatus(linkId, 'delete'),
    });
  }

  getLinkIdentifier(link: {label?: string; tokenPrefix?: string}): string {
    return link.label || link.tokenPrefix || 'Link';
  }

  createdTokenFor(linkId: Id<'magic_links'>): string | null {
    return this.createdLinkTokens()[linkId] ?? null;
  }
  private async copyClipboardWithFeedback(
    text: string,
    successMessage: string,
    errorMessage: string,
  ): Promise<void> {
    const copied = await copyWithToast(this.browser, text, {
      successMessage,
      errorMessage,
    });
    this.clipboardStatus.set({
      message: copied ? successMessage : errorMessage,
      copied,
    });
  }
}
