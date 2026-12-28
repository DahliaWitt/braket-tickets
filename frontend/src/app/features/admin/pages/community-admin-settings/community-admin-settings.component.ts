import {
  Component,
  ChangeDetectionStrategy,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  signal,
  untracked,
} from '@angular/core';
import {type FunctionReturnType} from 'convex/server';
import {toSignal} from '@angular/core/rxjs-interop';
import {ZardSkeletonComponent} from '@ui/components/primitives/skeleton/skeleton.component';
import {toast} from 'ngx-sonner';
import {
  form,
  FormField,
  required,
  email as emailValidator,
  maxLength,
  validate,
  type MaybeFieldTree,
} from '@angular/forms/signals';
import {api} from '@convex/_generated/api';
import type {Doc, Id} from '@convex/_generated/dataModel';
import type {CommunityPublicationStatus} from '@shared/domain/community-publication-status';
import {isCommunitySlug} from '@shared/domain/community-slug';
import {
  StripeConnectEmbedComponent,
  type StripeConnectComponentKind,
} from '@/features/admin/components/stripe-connect/stripe-connect-embed.component';
import {VettingQuestionsEditorComponent} from '@/features/admin/components/vetting-questions-editor/vetting-questions-editor.component';
import {
  addVettingQuestion,
  mapVettingQuestionsToForm,
  normalizeVettingQuestionsForSave,
  type VettingQuestionFormValue,
  vettingQuestionProblems,
} from '@/features/admin/components/vetting-questions-editor/vetting-questions.helpers';
import {CommunityContextService} from '@/features/admin/services/community-context.service';
import {AuthService} from '@/core/services/auth.service';
import {
  injectAction,
  injectConvex,
  injectMutation,
  injectQueries,
  skipToken,
} from 'convex-angular';
import {ActivatedRoute, Router} from '@angular/router';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {ZardSelectComponent} from '@ui/components/primitives/select/select.component';
import {ZardSwitchComponent} from '@ui/components/primitives/switch/switch.component';
import {ZardInputDirective} from '@ui/components/primitives/input/input.directive';
import {BraSegmentedControlComponent} from '@ui/components/primitives/segmented-control/segmented-control.component';
import {BraStatusBadgeComponent} from '@ui/components/primitives/status-badge/status-badge.component';
import {BraDialogService} from '@ui/components/composites/dialog/dialog.service';
import {ZardTooltipDirective} from '@ui/components/primitives/tooltip/tooltip';
import {logger} from '@/utils/logger';
import {
  IMAGE_FORMATS_MESSAGE,
  IMAGE_MIME_TYPES,
  isImageMimeType,
  UNSUPPORTED_IMAGE_TYPE_MESSAGE,
} from '@shared/images';
import {readInputValue} from '@ui/utils/dom-event';
import {extractErrorMessage} from '@/core/utils/error-message.utils';
import {
  isSignalFormFieldInvalid,
  signalFormFieldHasError,
  notBlank,
} from '@/utils/signal-form';
import {BrowserPlatformService} from '@/core/services/browser-platform.service';
import {
  buildCommunityProfileFormValue,
  buildDigestHourOptions,
  buildRemoveRoleDialogOptions,
  buildStripeEmbeddedComponents,
  COMMUNITY_SLUG_ERROR,
  NOTIFICATION_MODE_OPTIONS,
  type CommunityProfileFormValue,
  DebounceTimer,
  getMatchedOrganizer,
  getPublishBlockReason,
  handleScannerKeydown,
  hasStripeChargeReadiness,
  INITIAL_COMMUNITY_PROFILE_FORM,
  isOrganizerQueryLoading,
  isProfileDirty,
  parseDigestHour,
  parseNotificationMode,
  parseStripeOnboardingQuery,
  publicationStatusOptions,
  readSelectedFile,
  ScannerSearchState,
} from './community-admin-settings.helpers';
import {ImageUploadService} from '@/features/admin/services/image-upload.service';
import {
  grantCommunityAdmin,
  grantCommunityScanner,
  grantCommunityScannerById,
  revokeCommunityAdmin,
  revokeCommunityScanner,
  saveCommunityProfile,
} from './community-admin-settings.actions';

type StripeOnboardingStatus = NonNullable<
  Doc<'organizers'>['stripeOnboardingStatus']
>;

type ScannerGrantCandidate = FunctionReturnType<
  typeof api.communities.scanners.searchGrantCandidates
>['results'][number];

const SCANNER_SEARCH_DEBOUNCE_MS = 300;

@Component({
  selector: 'app-community-admin-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormField,
    ZardButtonComponent,
    ZardIconComponent,
    ZardSelectComponent,
    ZardSwitchComponent,
    ZardInputDirective,
    ZardTooltipDirective,
    ZardSkeletonComponent,
    StripeConnectEmbedComponent,
    VettingQuestionsEditorComponent,
    BraSegmentedControlComponent,
    BraStatusBadgeComponent,
  ],
  templateUrl: './community-admin-settings.component.html',
  host: {
    '[hidden]': 'suspended()',
    '(window:beforeunload)': 'onBeforeUnload($event)',
  },
})
export class CommunityAdminSettingsComponent {
  protected readonly acceptedImageFileInput = IMAGE_MIME_TYPES.join(',');
  protected readonly acceptedImageFormatsMessage = IMAGE_FORMATS_MESSAGE;
  protected readonly MAX_COMMUNITY_NAME_LENGTH = 200;
  protected readonly MAX_COMMUNITY_DESCRIPTION_LENGTH = 2000;

  private convex = injectConvex();
  private readonly imageUploads = inject(ImageUploadService);
  private readonly auth = inject(AuthService);
  private readonly saveVettingMutation = injectMutation(
    api.communities.profile.update,
  );
  private readonly setPlatformOrganizerMutation = injectMutation(
    api.communities.profile.setPlatformOrganizer,
  );
  private readonly saveNotificationPrefMutation = injectMutation(
    api.communities.management.notification_preferences
      .setMyNotificationPreference,
  );
  private readonly createConnectedAccountAction = injectAction(
    api.stripe.actions.createConnectedAccount,
  );
  private readonly createOnboardingLinkAction = injectAction(
    api.stripe.actions.createAccountOnboardingLink,
  );
  private readonly checkAccountStatusAction = injectAction(
    api.stripe.actions.checkAccountStatus,
  );
  private dialog = inject(BraDialogService);
  private readonly communityCtx = inject(CommunityContextService);
  readonly suspended = input(false);
  private readonly selectedCommunityId = computed(() =>
    this.suspended() ? null : this.communityCtx.selectedCommunityId(),
  );
  private destroyRef = inject(DestroyRef);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private readonly queryParamMap = toSignal(this.route.queryParamMap, {
    requireSync: true,
  });
  private readonly stripeOnboardingHandled = signal(false);
  private browser = inject(BrowserPlatformService);
  readonly profileModel = signal<CommunityProfileFormValue>(
    INITIAL_COMMUNITY_PROFILE_FORM,
  );
  profileForm = form(this.profileModel, (f) => {
    required(f.name);
    notBlank(f.name);
    maxLength(f.name, 200);
    emailValidator(f.email);
    maxLength(f.description, 2000);
    validate(f.slug, ({value}) => {
      const slug = value();
      if (!slug) return undefined;
      return isCommunitySlug(slug)
        ? undefined
        : {kind: 'communitySlug', message: COMMUNITY_SLUG_ERROR};
    });
  });
  readonly vettingModel = signal<VettingQuestionFormValue[]>([]);
  readonly isSaving = signal(false);
  readonly isSavingVetting = this.saveVettingMutation.isLoading;
  private readonly pristineProfile = signal(this.profileModel());
  readonly profileDirty = computed(() => {
    return isProfileDirty(
      this.profileModel(),
      this.pristineProfile(),
      this.logoFile(),
      this.isLogoRemoved(),
    );
  });
  readonly hasPendingUnpublish = computed(
    () =>
      this.pristineProfile().status === 'published' &&
      this.profileModel().status === 'draft',
  );
  readonly vettingDirty = signal(false);
  /** Combined dirty state — used by the navigation guard */
  readonly isDirty = computed(
    () =>
      (this.suspended() ||
        (!this.organizerLoadError() &&
          (this.organizer() !== null || this.isLoading()))) &&
      (this.profileDirty() || this.vettingDirty()),
  );

  onBeforeUnload(event: BeforeUnloadEvent): void {
    if (this.isDirty()) {
      event.preventDefault();
    }
  }

  protected readonly nameCharCount = computed(
    () => this.profileModel().name.length,
  );
  protected readonly descriptionCharCount = computed(
    () => this.profileModel().description.length,
  );
  private initializedProfileCommunityId: string | null = null;
  private initializedCommunityId: string | null = null;
  private initializedStripeCommunityId: string | null = null;

  readonly logoFile = signal<File | null>(null);
  readonly logoFileName = signal('');
  readonly isLogoRemoved = signal(false);
  readonly existingLogoUrl = computed(() => this.organizer()?.logoUrl ?? null);
  private readonly logoBlobUrl = signal<string | null>(null);
  readonly logoPreviewUrl = computed(() => {
    const blobUrl = this.logoBlobUrl();
    if (blobUrl) return blobUrl;
    if (this.isLogoRemoved()) return null;
    return this.existingLogoUrl();
  });
  readonly isLoading = computed(() =>
    isOrganizerQueryLoading(
      this.queries.statuses().organizer,
      this.selectedCommunityId(),
      this.queries.results().organizer,
    ),
  );
  readonly organizerLoadError = computed(
    () => this.queries.statuses().organizer === 'error',
  );
  readonly organizer = computed(() =>
    getMatchedOrganizer(
      this.selectedCommunityId(),
      this.queries.results().organizer,
    ),
  );
  readonly adminList = computed(() => this.queries.results().admins ?? []);
  readonly scannerList = computed(() => this.queries.results().scanners ?? []);
  readonly isLastAdmin = computed(() => this.adminList().length <= 1);

  readonly newAdminEmail = signal('');
  readonly isGrantingAdmin = signal(false);
  readonly isGrantingScanner = signal(false);

  /** Immediate + debounced search state, resolved before the query below
   * closes over it — breaks a circular type-inference cycle between the
   * query (needs the debounced term) and `scanner` (needs the query data). */
  private readonly scannerDebounce = new DebounceTimer(
    SCANNER_SEARCH_DEBOUNCE_MS,
  );
  readonly scannerSearchInputValue = signal('');
  private readonly debouncedScannerSearchTerm = signal('');

  private readonly queries = injectQueries(() => {
    const id = this.selectedCommunityId();
    const searchTerm = this.debouncedScannerSearchTerm();
    const notifPrefQuery =
      api.communities.management.notification_preferences
        .getMyNotificationPreference;
    return {
      organizer: id
        ? {query: api.communities.profile.getAdmin, args: {id}}
        : skipToken,
      admins: id
        ? {
            query: api.communities.admins.listByCommunity,
            args: {organizerId: id},
          }
        : skipToken,
      scanners: id
        ? {
            query: api.communities.scanners.listByCommunity,
            args: {organizerId: id},
          }
        : skipToken,
      scannerSearch:
        id && searchTerm
          ? {
              query: api.communities.scanners.searchGrantCandidates,
              args: {organizerId: id, searchTerm},
            }
          : skipToken,
      notificationPref: id
        ? {query: notifPrefQuery, args: {organizerId: id}}
        : skipToken,
    };
  });

  /**
   * The (term, organizer) pair that produced the current `scannerSearch`
   * results. Stamped from the live subscription args when data emits — Convex
   * only pushes data for the active subscription args, so at emit time the
   * untracked debounced term / selected organizer ARE the args that produced
   * that payload. `injectQueries` preserves each key's prior `results()` entry
   * across an args change (it resets a key to undefined only when the key is
   * absent), so this stamp is what lets us tell current data from
   * stale/in-flight data.
   */
  private readonly loadedScannerSearchTerm = signal<string | null>(null);
  private readonly loadedScannerOrganizerId = signal<Id<'organizers'> | null>(
    null,
  );

  /** True only when the query data matches the visible term AND selected org. */
  private readonly scannerResultsAreCurrent = computed(() => {
    const term = this.debouncedScannerSearchTerm().trim();
    const organizerId = this.selectedCommunityId();
    // Belt-and-suspenders gate; each conjunct closes a distinct stale window:
    //   - term non-empty: an empty/skip-token query is never "current".
    //     skipToken yields status 'skipped' (never 'success'), so the skip
    //     case is excluded by the status check itself, but keep this to close
    //     the keystroke → debounce gap alongside the next conjunct.
    //   - term === visible input: closes the keystroke → debounce gap
    //     (immediate input changed but the debounced query hasn't fired).
    //   - statuses().scannerSearch === 'success': injectQueries sets the key's
    //     status to 'pending' synchronously when args change and to 'success'
    //     only when the NEW args' data lands (convex-angular fesm2022
    //     injectQueries effect: 'pending' at subscribe time, 'success' in
    //     `settle`), so requiring '=== success' deterministically means
    //     results().scannerSearch is for the current args, not an in-flight
    //     refetch that still holds the previous payload. Never use the aggregate
    //     `!queries.isLoading()`: it is true whenever ANY of the 5 keys is
    //     pending, which would spuriously gate scanner results when an
    //     unrelated query reloads.
    //   - loadedTerm/loadedOrganizerId stamp: independent confirmation that
    //     the delivered data was produced by exactly this term + organizer.
    return (
      term.length > 0 &&
      term === this.scannerSearchInputValue().trim() &&
      this.queries.statuses().scannerSearch === 'success' &&
      this.loadedScannerSearchTerm() === term &&
      this.loadedScannerOrganizerId() === organizerId
    );
  });

  /** Owns all pure UI state for the door staff search combobox. */
  readonly scanner = new ScannerSearchState<ScannerGrantCandidate, Id<'users'>>(
    {
      searchInput: this.scannerSearchInputValue,
      debouncedTerm: this.debouncedScannerSearchTerm,
      debounce: this.scannerDebounce,
      results: computed(
        () => this.queries.results().scannerSearch?.results ?? [],
      ),
      searchCapped: computed(
        () => this.queries.results().scannerSearch?.searchCapped ?? false,
      ),
      resultsAreCurrent: this.scannerResultsAreCurrent,
      resultUserId: (candidate) => candidate.userId,
      adminUserIds: computed(
        () => new Set(this.adminList().map((admin) => admin.userId)),
      ),
      scannerUserIds: computed(
        () => new Set(this.scannerList().map((scanner) => scanner.userId)),
      ),
    },
  );

  protected readonly notifMode = signal<'off' | 'all' | 'digest'>('off');
  protected readonly notifDigestHour = signal<number>(9);
  protected readonly notifSaving = this.saveNotificationPrefMutation.isLoading;

  protected readonly notifModeOptions = NOTIFICATION_MODE_OPTIONS;
  protected readonly digestHourOptions = buildDigestHourOptions();

  // Platform organizer state (root admin only)
  readonly isRootAdmin = computed(() => this.auth.userRole() === 'root_admin');
  readonly isPlatformOrganizer = linkedSignal(
    () => this.organizer()?.isPlatformOrganizer ?? false,
  );
  readonly isPlatformOrganizerSaving =
    this.setPlatformOrganizerMutation.isLoading;
  readonly platformOrganizerError = signal<string | null>(null);

  // Stripe Connect state (per selected community)
  readonly stripeConnectedAccountId = signal<string | null>(null);
  readonly stripeOnboardingStatus = signal<StripeOnboardingStatus | null>(null);
  readonly stripeChargesEnabled = signal<boolean | null>(null);
  readonly stripePayoutsEnabled = signal<boolean | null>(null);
  readonly stripeStatus = signal<Pick<
    FunctionReturnType<typeof api.stripe.actions.checkAccountStatus>,
    'chargesEnabled' | 'payoutsEnabled' | 'userRequirementsClear'
  > | null>(null);
  readonly organizerPaymentReady = linkedSignal(
    () => this.organizer()?.organizerPaymentReady ?? false,
  );
  readonly isStripeActionLoading = computed(
    () =>
      this.createConnectedAccountAction.isLoading() ||
      this.createOnboardingLinkAction.isLoading() ||
      this.checkAccountStatusAction.isLoading(),
  );
  readonly stripeError = signal<string | null>(null);

  constructor() {
    this.destroyRef.onDestroy(() => this.revokeLogoBlobUrl());
    this.destroyRef.onDestroy(() => this.scannerDebounce.cancel());

    // Stamp the (term, organizer) that produced the current scanner-search
    // data. Convex pushes data only for the active subscription args, so when
    // the results entry emits the untracked debounced term / selected organizer are
    // exactly the args that produced it. `injectQueries` keeps each key's prior
    // `results()` entry during a refetch, so without this stamp a stale row
    // could be rendered or granted for a term the user has already moved past.
    effect(() => {
      const data = this.queries.results().scannerSearch;
      if (data === undefined) return; // no payload yet
      this.loadedScannerSearchTerm.set(
        untracked(this.debouncedScannerSearchTerm).trim(),
      );
      this.loadedScannerOrganizerId.set(
        untracked(() => this.selectedCommunityId()),
      );
    });

    effect(() => {
      const org = this.organizer();
      if (!org) return;
      if (this.initializedProfileCommunityId === org._id) return;
      this.initializedProfileCommunityId = org._id;
      this.resetPendingLogo();
      const values = buildCommunityProfileFormValue(org);
      this.profileModel.set(values);
      this.pristineProfile.set(values);
    });

    effect(() => {
      const org = this.organizer();
      if (!org) return;

      // Reset state when switching communities; keep in sync otherwise.
      if (this.initializedStripeCommunityId !== org._id) {
        this.initializedStripeCommunityId = org._id;
        this.stripeStatus.set(null);
        this.stripeOnboardingStatus.set(null);
        this.stripeChargesEnabled.set(null);
        this.stripePayoutsEnabled.set(null);
        this.stripeError.set(null);
        this.platformOrganizerError.set(null);
      }

      this.stripeConnectedAccountId.set(org.stripeConnectedAccountId ?? null);
      this.stripeOnboardingStatus.set(org.stripeOnboardingStatus ?? null);
      this.stripeChargesEnabled.set(org.stripeChargesEnabled ?? null);
      this.stripePayoutsEnabled.set(org.stripePayoutsEnabled ?? null);
    });

    effect(() => {
      const org = this.organizer();
      if (!org) return;
      if (this.initializedCommunityId === org._id) return;
      this.initializedCommunityId = org._id;
      this.vettingModel.set(mapVettingQuestionsToForm(org.vettingQuestions));
    });

    effect(() => {
      const pref = this.queries.results().notificationPref;
      if (pref === undefined) return; // still loading
      if (pref === null) {
        this.notifMode.set('off');
        this.notifDigestHour.set(9);
      } else {
        this.notifMode.set(pref.mode);
        this.notifDigestHour.set(pref.digestHour);
      }
    });

    effect(() => {
      if (this.stripeOnboardingHandled()) return;
      const params = this.queryParamMap();
      const action = parseStripeOnboardingQuery(params);
      if (!action || params.get('community') !== this.organizer()?._id) return;

      this.stripeOnboardingHandled.set(true);
      if (action === 'complete') {
        void this.refreshStripeStatus({cleanupQueryParams: true});
      } else {
        this.stripeError.set(
          'Stripe onboarding was not completed. Please resume onboarding.',
        );
        this.clearStripeOnboardingQueryParams();
      }
    });
  }

  private clearStripeOnboardingQueryParams(): void {
    const org = this.organizer();
    if (!org) return;
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {
        community: org.slug ?? org._id,
        stripeOnboardingReturn: null,
        stripeOnboardingRefresh: null,
      },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  private revokeLogoBlobUrl(): void {
    const prev = this.logoBlobUrl();
    if (prev) this.browser.revokeObjectUrl(prev);
    this.logoBlobUrl.set(null);
  }

  onLogoFileChange(event: Event): void {
    const selected = readSelectedFile(event);
    if (!selected) return;
    if (!isImageMimeType(selected.file.type)) {
      this.revokeLogoBlobUrl();
      toast.error(UNSUPPORTED_IMAGE_TYPE_MESSAGE);
      this.logoFile.set(null);
      this.logoFileName.set('');
      selected.input.value = '';
      return;
    }
    this.revokeLogoBlobUrl();
    this.logoBlobUrl.set(this.browser.createObjectUrl(selected.file));
    this.logoFile.set(selected.file);
    this.logoFileName.set(selected.file.name);
    this.isLogoRemoved.set(false);
  }

  private resetPendingLogo(): void {
    this.revokeLogoBlobUrl();
    this.logoFile.set(null);
    this.logoFileName.set('');
    this.isLogoRemoved.set(false);
  }

  removeLogo(): void {
    this.resetPendingLogo();
    this.isLogoRemoved.set(true);
  }

  protected isFieldInvalid<T>(field: MaybeFieldTree<T>): boolean {
    return isSignalFormFieldInvalid(field, false, {includeDirty: true});
  }

  protected isSlugErrorVisible(): boolean {
    return (
      this.isFieldInvalid(this.profileForm.slug) &&
      this.hasError(this.profileForm.slug, 'communitySlug')
    );
  }

  protected hasError<T>(field: MaybeFieldTree<T>, errorKind: string): boolean {
    return signalFormFieldHasError(field, errorKind);
  }

  async saveProfile(): Promise<void> {
    if (this.profileForm().invalid()) return;
    const communityId = this.selectedCommunityId();
    if (!communityId) return;
    const publishBlockReason = getPublishBlockReason({
      status: this.profileModel().status,
      hasVettingQuestions: this.hasVettingQuestions(),
      needsVettingSave: this.needsVettingSaveBeforePublish(),
      canPublishPaymentReady: this.canPublishPaymentReady(),
    });
    if (publishBlockReason) {
      toast.error(publishBlockReason);
      return;
    }

    this.isSaving.set(true);
    const submittedProfile = this.profileModel();
    try {
      await saveCommunityProfile(
        this.convex,
        this.imageUploads,
        communityId,
        submittedProfile,
        this.logoFile() ?? (this.isLogoRemoved() ? null : undefined),
      );

      this.pristineProfile.set(submittedProfile);
      this.resetPendingLogo();
      toast.success('Settings saved');
    } catch (e) {
      logger.error('Failed to save settings', e);
      toast.error(extractErrorMessage(e) || 'Failed to save settings');
    } finally {
      this.isSaving.set(false);
    }
  }

  async saveVettingQuestions(): Promise<void> {
    const communityId = this.selectedCommunityId();
    if (!communityId) return;
    if (this.hasPendingUnpublish()) {
      toast.error('Save profile status changes before saving questions.');
      return;
    }
    if (
      this.profileModel().status === 'published' &&
      this.vettingModel().length === 0
    ) {
      toast.error(
        'Published communities must have at least one vetting question.',
      );
      return;
    }

    try {
      const submitted = this.vettingModel();
      const vettingQuestions = normalizeVettingQuestionsForSave(submitted);

      await this.saveVettingMutation.mutate({
        id: communityId,
        vettingQuestions,
      });

      if (communityId !== this.selectedCommunityId()) return;
      this.persistedVettingQuestionCount.set(vettingQuestions.length);
      if (this.vettingModel() === submitted) this.vettingDirty.set(false);
      toast.success('Questions saved');
    } catch (e) {
      logger.error('Failed to save vetting questions', e);
      toast.error(extractErrorMessage(e) || 'Failed to save questions');
    }
  }

  addQuestion(): void {
    this.vettingModel.update((questions) => addVettingQuestion(questions));
    this.vettingDirty.set(true);
  }

  onVettingQuestionsChange(questions: VettingQuestionFormValue[]): void {
    this.vettingModel.set(questions);
    this.vettingDirty.set(true);
  }

  /** Empty until there is an edit to save. */
  readonly questionProblems = computed(() =>
    vettingQuestionProblems(this.vettingDirty() ? this.vettingModel() : []),
  );
  readonly hasVettingQuestions = computed(() => this.vettingModel().length > 0);
  private readonly persistedVettingQuestionCount = linkedSignal(
    () => this.organizer()?.vettingQuestions?.length ?? 0,
  );
  readonly needsVettingSaveBeforePublish = computed(
    () =>
      this.persistedVettingQuestionCount() === 0 ||
      (this.pristineProfile().status === 'draft' && this.vettingDirty()),
  );
  readonly canPublishPaymentReady = computed(
    () =>
      this.organizerPaymentReady() ||
      this.pristineProfile().status === 'published',
  );
  readonly canSetPublishedStatus = computed(
    () =>
      this.hasVettingQuestions() &&
      !this.needsVettingSaveBeforePublish() &&
      this.canPublishPaymentReady(),
  );
  readonly hasBlockedPublishedState = computed(
    () =>
      this.profileModel().status === 'published' &&
      !this.canSetPublishedStatus(),
  );

  setProfileStatus(status: CommunityPublicationStatus): void {
    if (status === 'published' && !this.canSetPublishedStatus()) return;
    this.profileModel.update((model) => ({...model, status}));
  }

  protected readonly statusOptions = publicationStatusOptions;

  async grantAdmin(): Promise<void> {
    const emailInput = this.newAdminEmail().trim();
    const organizerId = this.selectedCommunityId();
    if (!emailInput || !organizerId) return;

    this.isGrantingAdmin.set(true);
    try {
      await grantCommunityAdmin(this.convex, emailInput, organizerId);
      this.newAdminEmail.set('');
      toast.success('Admin granted');
    } catch (e) {
      logger.error('Failed to grant admin', e);
      const message = extractErrorMessage(e) || 'Failed to grant admin';
      toast.error(message);
    } finally {
      this.isGrantingAdmin.set(false);
    }
  }

  confirmRemoveAdmin(userId: Id<'users'>): void {
    this.dialog.create(
      buildRemoveRoleDialogOptions('admin', () => {
        void this.revokeAdmin(userId);
      }),
    );
  }

  private async revokeAdmin(userId: Id<'users'>): Promise<void> {
    const organizerId = this.selectedCommunityId();
    if (!organizerId) return;

    try {
      await revokeCommunityAdmin(this.convex, userId, organizerId);
      toast.success('Admin removed');
    } catch (e) {
      logger.error('Failed to revoke admin', e);
      toast.error(extractErrorMessage(e) || 'Failed to revoke admin');
    }
  }

  onScannerSearchInput(event: Event): void {
    const value = readInputValue(event.target);
    if (value === null) return;
    this.scanner.onInput(value);
  }

  private async runGrantScanner(grant: () => Promise<void>): Promise<void> {
    this.isGrantingScanner.set(true);
    try {
      await grant();
      this.scanner.clear();
      toast.success('Scanner granted');
    } catch (e) {
      logger.error('Failed to grant scanner', e);
      toast.error(extractErrorMessage(e) || 'Failed to grant scanner');
    } finally {
      this.isGrantingScanner.set(false);
    }
  }

  async grantScannerByRow(candidate: ScannerGrantCandidate): Promise<void> {
    const organizerId = this.selectedCommunityId();
    // Hard guard, path-independent: never grant a stale/in-flight row.
    // `canGrantResult` requires results to be current (matching the visible
    // term + selected organizer) and the row not already an admin/scanner —
    // defends against clicking a row rendered from the previous query.
    if (!organizerId || !this.scanner.canGrantResult(candidate)) return;
    await this.runGrantScanner(() =>
      grantCommunityScannerById(this.convex, candidate.userId, organizerId),
    );
  }

  async grantScannerByExactEmail(): Promise<void> {
    const emailInput = this.scanner.trimmedSearch();
    const organizerId = this.selectedCommunityId();
    if (!emailInput || !organizerId) return;
    await this.runGrantScanner(() =>
      grantCommunityScanner(this.convex, emailInput, organizerId),
    );
  }

  onScannerSearchKeydown(event: KeyboardEvent): void {
    handleScannerKeydown(event, this.scanner, {
      grantByEmail: () => void this.grantScannerByExactEmail(),
      grantByRow: (candidate) => void this.grantScannerByRow(candidate),
    });
  }

  confirmRemoveScanner(userId: Id<'users'>): void {
    this.dialog.create(
      buildRemoveRoleDialogOptions('scanner', () => {
        void this.revokeScanner(userId);
      }),
    );
  }

  private async revokeScanner(userId: Id<'users'>): Promise<void> {
    const organizerId = this.selectedCommunityId();
    if (!organizerId) return;

    try {
      await revokeCommunityScanner(this.convex, userId, organizerId);
      toast.success('Scanner removed');
    } catch (e) {
      logger.error('Failed to revoke scanner', e);
      toast.error(extractErrorMessage(e) || 'Failed to revoke scanner');
    }
  }

  protected onNotifModeChange(value: string): void {
    const mode = parseNotificationMode(value);
    if (mode !== null) this.notifMode.set(mode);
  }

  protected onDigestHourChange(value: string): void {
    const hour = parseDigestHour(value);
    if (hour !== null) this.notifDigestHour.set(hour);
  }

  async saveNotificationPreference(): Promise<void> {
    const organizerId = this.selectedCommunityId();
    if (!organizerId) return;

    const mode = this.notifMode();
    try {
      await this.saveNotificationPrefMutation.mutate({
        organizerId,
        mode,
        ...(mode === 'digest' ? {digestHour: this.notifDigestHour()} : {}),
      });
      toast.success('Notification preference saved');
    } catch (e) {
      logger.error('Failed to save notification preference', e);
      toast.error(
        extractErrorMessage(e) || 'Failed to save notification preference',
      );
    }
  }

  /**
   * Start a Stripe Connect V2 account for the current community.
   *
   * V2 Connect with `losses_collector: 'stripe'` forces Stripe to own
   * requirement collection, so KYC runs on a Stripe-hosted page. This
   * action creates the connected account, then hands control off to
   * the hosted onboarding URL. When the user returns, embedded
   * management components take over.
   */
  async connectWithStripe(): Promise<void> {
    const organizerId = this.selectedCommunityId();
    if (!organizerId) return;

    this.stripeError.set(null);

    try {
      const {stripeConnectedAccountId} =
        await this.createConnectedAccountAction.run({organizerId});
      this.stripeConnectedAccountId.set(stripeConnectedAccountId);
      // Stay on the page. Check actual KYC status from Stripe so the UI
      // reflects charges_enabled / payouts_enabled, not just account creation.
      // The embedded account-onboarding component mounts below; if it cannot
      // collect KYC inline (V2 accounts with losses_collector:'stripe'), the
      // "Continue Setup on Stripe" CTA (openStripeOnboarding) is the path.
      await this.refreshStripeStatus();
    } catch (e) {
      logger.error('Failed to connect Stripe account', e);
      this.stripeError.set(
        'Failed to create Stripe account. Please try again.',
      );
    }
  }

  /** Toggle the isPlatformOrganizer flag for this community. Root admin only. */
  async togglePlatformOrganizer(): Promise<void> {
    if (this.isPlatformOrganizerSaving()) return; // Synchronous guard — zoneless [disabled] doesn't prevent double-click race
    const organizerId = this.selectedCommunityId();
    if (!organizerId) return;

    const newValue = !this.isPlatformOrganizer();
    this.platformOrganizerError.set(null);

    try {
      await this.setPlatformOrganizerMutation.mutate({
        organizerId,
        isPlatformOrganizer: newValue,
      });
      if (organizerId !== this.selectedCommunityId()) return;
      this.isPlatformOrganizer.set(newValue);
      this.organizerPaymentReady.set(
        newValue ||
          hasStripeChargeReadiness({
            connectedAccountId: this.stripeConnectedAccountId(),
            chargesEnabled: this.stripeChargesEnabled(),
            onboardingStatus: this.stripeOnboardingStatus(),
          }),
      );
    } catch (e) {
      if (organizerId !== this.selectedCommunityId()) return;
      logger.error('Failed to update platform organizer status', e);
      this.platformOrganizerError.set(
        'Failed to update platform organizer status. Please try again.',
      );
    }
  }

  readonly stripeEmbeddedComponents = computed<
    readonly StripeConnectComponentKind[]
  >(() =>
    buildStripeEmbeddedComponents(
      this.stripeConnectedAccountId(),
      this.organizerPaymentReady(),
    ),
  );

  /**
   * The embed component requires a non-null organizer id. Returns the
   * community id whenever a Stripe account exists — both complete and
   * incomplete accounts render an embedded component (onboarding for
   * incomplete, management cluster for complete).
   */
  readonly stripeEmbedOrganizerId = computed<Id<'organizers'> | null>(() => {
    if (!this.stripeConnectedAccountId()) return null;
    return this.selectedCommunityId();
  });

  /**
   * Mint a fresh Stripe-hosted onboarding URL and navigate the user
   * there. Used by the "Continue Setup on Stripe" CTA for accounts
   * that are connected but not yet fully onboarded.
   */
  async openStripeOnboarding(): Promise<void> {
    const organizerId = this.selectedCommunityId();
    if (!organizerId) return;

    this.stripeError.set(null);

    try {
      const {url} = await this.createOnboardingLinkAction.run({
        organizerId,
        returnOrigin: this.browser.origin(),
      });
      // Full-page redirect so the Stripe-hosted flow owns the tab; it
      // returns the user to our settings page when done.
      this.browser.assign(url);
    } catch (e) {
      logger.error('Failed to open Stripe onboarding', e);
      this.stripeError.set(
        'Failed to open Stripe onboarding. Please try again.',
      );
    }
  }

  onEmbeddedExit(): void {
    // User completed an account-management flow — re-pull status so
    // the UI reflects what Stripe confirmed.
    void this.refreshStripeStatus();
  }

  onEmbeddedLoadError(message: string): void {
    this.stripeError.set(message);
  }

  async refreshStripeStatus(opts?: {
    cleanupQueryParams?: boolean;
  }): Promise<void> {
    const organizerId = this.selectedCommunityId();
    if (!organizerId) return;

    this.stripeError.set(null);

    try {
      const status = await this.checkAccountStatusAction.run({
        organizerId,
      });

      if (organizerId !== this.selectedCommunityId()) return;
      this.stripeChargesEnabled.set(status.chargesEnabled);
      this.stripePayoutsEnabled.set(status.payoutsEnabled);
      this.stripeOnboardingStatus.set(status.onboardingStatus);
      this.organizerPaymentReady.set(
        this.isPlatformOrganizer() || status.chargeReady,
      );
      this.stripeStatus.set({
        chargesEnabled: status.chargesEnabled,
        payoutsEnabled: status.payoutsEnabled,
        userRequirementsClear: status.userRequirementsClear,
      });

      if (opts?.cleanupQueryParams) {
        this.clearStripeOnboardingQueryParams();
      }
    } catch (e) {
      if (organizerId !== this.selectedCommunityId()) return;
      logger.error('Failed to check Stripe account status', e);
      this.stripeError.set('Failed to verify Stripe account status.');
    }
  }
}
