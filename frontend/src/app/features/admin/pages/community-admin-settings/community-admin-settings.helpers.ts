import {
  computed,
  signal,
  type Signal,
  type WritableSignal,
} from '@angular/core';
import type {CommunityPublicationStatus} from '@shared/domain/community-publication-status';
import type {BraSegmentedOption} from '@ui/components/primitives/segmented-control/segmented-control.component';
import type {StripeConnectComponentKind} from '@/features/admin/components/stripe-connect/stripe-connect-embed.component';

export const COMMUNITY_SLUG_ERROR =
  'Slug can use lowercase letters, numbers, and single hyphens only.';

export const INITIAL_COMMUNITY_PROFILE_FORM: CommunityProfileFormValue = {
  name: '',
  email: '',
  contactInfo: '',
  description: '',
  website: '',
  slug: '',
  status: 'draft',
  isPublicDirectory: false,
  codeOfConduct: '',
};

export function buildRemoveRoleDialogOptions(
  role: 'admin' | 'scanner',
  onConfirm: () => void,
) {
  return {
    zTitle: role === 'admin' ? 'remove admin' : 'remove scanner',
    zDescription:
      role === 'admin'
        ? 'Are you sure you want to remove this admin? They will lose access to manage this community.'
        : 'Are you sure you want to remove this scanner? They will lose the ability to check in guests.',
    zOkText: 'yes, remove',
    zOkDestructive: true,
    zCancelText: 'cancel',
    zOnOk: onConfirm,
  };
}

export function handleScannerKeydown<TCandidate, TUserId>(
  event: KeyboardEvent,
  scanner: ScannerSearchState<TCandidate, TUserId>,
  actions: {
    grantByEmail: () => void;
    grantByRow: (candidate: TCandidate) => void;
  },
): void {
  if (event.key === 'ArrowDown') {
    if (scanner.onArrowDown()) event.preventDefault();
  } else if (event.key === 'ArrowUp') {
    if (scanner.onArrowUp()) event.preventDefault();
  } else if (event.key === 'Enter') {
    const target = scanner.onEnter();
    if (target === null) return;
    event.preventDefault();
    if (target === 'email-fallback') {
      actions.grantByEmail();
    } else {
      actions.grantByRow(target);
    }
  } else if (event.key === 'Escape' && scanner.search()) {
    event.preventDefault();
    scanner.clear();
  }
}

export function getPublishBlockReason(state: {
  status: CommunityPublicationStatus;
  hasVettingQuestions: boolean;
  needsVettingSave: boolean;
  canPublishPaymentReady: boolean;
}): string | null {
  if (state.status !== 'published') return null;
  if (!state.hasVettingQuestions) {
    return 'Add at least one vetting question before publishing.';
  }
  if (state.needsVettingSave) {
    return 'Save your vetting questions before publishing.';
  }
  if (!state.canPublishPaymentReady) {
    return 'Stripe Connect onboarding or platform payouts are required before publishing.';
  }
  return null;
}

export function parseStripeOnboardingQuery(queryParamMap: {
  get: (key: string) => string | null;
}): 'complete' | 'refresh' | null {
  if (queryParamMap.get('stripeOnboardingReturn') !== null) return 'complete';
  if (queryParamMap.get('stripeOnboardingRefresh') !== null) return 'refresh';
  return null;
}

export function readSelectedFile(
  event: Event,
): {input: HTMLInputElement; file: File} | null {
  const target = event.target;
  if (!(target instanceof HTMLInputElement)) {
    return null;
  }
  const file = target.files?.[0] ?? null;
  return file instanceof File ? {input: target, file} : null;
}

export interface CommunityProfileFormValue {
  name: string;
  email: string;
  contactInfo: string;
  description: string;
  website: string;
  slug: string;
  status: CommunityPublicationStatus;
  isPublicDirectory: boolean;
  codeOfConduct: string;
}

export function hasStripeChargeReadiness(state: {
  connectedAccountId: string | null;
  chargesEnabled: boolean | null;
  onboardingStatus: string | null;
}): boolean {
  return (
    Boolean(state.connectedAccountId) &&
    state.chargesEnabled === true &&
    (state.onboardingStatus === 'complete' ||
      state.onboardingStatus === 'restricted')
  );
}

export function buildStripeEmbeddedComponents(
  connectedAccountId: string | null,
  paymentReady: boolean,
): readonly StripeConnectComponentKind[] {
  if (!connectedAccountId) return [];
  if (!paymentReady) return ['account-onboarding'];
  return ['notification-banner', 'account-management', 'payments', 'balances'];
}

export function isProfileDirty(
  current: CommunityProfileFormValue,
  pristine: CommunityProfileFormValue,
  logoFile: File | null,
  isLogoRemoved: boolean,
): boolean {
  return (
    current.name !== pristine.name ||
    current.email !== pristine.email ||
    current.contactInfo !== pristine.contactInfo ||
    current.description !== pristine.description ||
    current.website !== pristine.website ||
    current.slug !== pristine.slug ||
    current.status !== pristine.status ||
    current.isPublicDirectory !== pristine.isPublicDirectory ||
    current.codeOfConduct !== pristine.codeOfConduct ||
    logoFile !== null ||
    isLogoRemoved
  );
}

export const NOTIFICATION_MODE_OPTIONS = [
  {value: 'off', label: 'Off'},
  {value: 'all', label: 'All (immediate)'},
  {value: 'digest', label: 'Daily digest'},
] as const;

export function buildDigestHourOptions(): {value: string; label: string}[] {
  return Array.from({length: 24}, (_, i) => {
    const date = new Date();
    date.setUTCHours(i, 0, 0, 0);
    const localHour = date.toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    });
    return {value: i.toString(), label: localHour};
  });
}

/** Draft/published choices; published stays enabled once set so a blocked state is visible. */
export function publicationStatusOptions(
  current: CommunityPublicationStatus,
  canPublish: boolean,
  testIds: {draft?: string; published?: string} = {},
): readonly BraSegmentedOption<CommunityPublicationStatus>[] {
  return [
    {value: 'draft', label: 'Draft', testId: testIds.draft},
    {
      value: 'published',
      label: 'Published',
      testId: testIds.published,
      disabled: !canPublish && current !== 'published',
    },
  ];
}

// ---------------------------------------------------------------------------
// Door staff member search (combobox)
// ---------------------------------------------------------------------------

export type ScannerResultStatus = 'admin' | 'added' | null;

/** True when the trimmed search term looks like an email address. */
export function isScannerSearchEmailLike(trimmedTerm: string): boolean {
  return trimmedTerm.includes('@');
}

/** Whether the results/fallback/empty panel should render at all. */
export function shouldShowScannerSearchPanel(trimmedTerm: string): boolean {
  return trimmedTerm.length > 0;
}

/**
 * Whether the "add by exact email" fallback row should render.
 *
 * `resultsAreCurrent` gates this so a stale/in-flight window (results still
 * reflecting the previous term) cannot momentarily show the fallback for a
 * term whose real results have not arrived yet.
 */
export function shouldShowScannerEmailFallback(args: {
  trimmedTerm: string;
  resultsAreCurrent: boolean;
  resultCount: number;
}): boolean {
  return (
    shouldShowScannerSearchPanel(args.trimmedTerm) &&
    isScannerSearchEmailLike(args.trimmedTerm) &&
    args.resultsAreCurrent &&
    args.resultCount === 0
  );
}

/** Whether the "no members match" empty state should render. */
export function shouldShowScannerSearchEmptyState(args: {
  trimmedTerm: string;
  resultsAreCurrent: boolean;
  resultCount: number;
  searchCapped?: boolean;
}): boolean {
  return (
    shouldShowScannerSearchPanel(args.trimmedTerm) &&
    !isScannerSearchEmailLike(args.trimmedTerm) &&
    args.resultsAreCurrent &&
    args.resultCount === 0 &&
    !args.searchCapped
  );
}

/** Whether to warn that the member search was cut short before checking everyone. */
export function shouldShowScannerSearchCapped(args: {
  trimmedTerm: string;
  resultsAreCurrent: boolean;
  searchCapped: boolean;
}): boolean {
  return (
    shouldShowScannerSearchPanel(args.trimmedTerm) &&
    args.resultsAreCurrent &&
    args.searchCapped
  );
}

/**
 * Whether to show a neutral loading state instead of result rows — the panel
 * is open but the query results do not yet correspond to the visible term
 * (typing debounce not fired, or a query for the new term/organizer is
 * in-flight and `.data()` still holds the previous payload).
 */
export function shouldShowScannerSearchLoading(args: {
  trimmedTerm: string;
  resultsAreCurrent: boolean;
}): boolean {
  return (
    shouldShowScannerSearchPanel(args.trimmedTerm) && !args.resultsAreCurrent
  );
}

/** Status label for a search result row, based on existing admin/scanner sets. */
export function getScannerResultStatus<TUserId>(
  userId: TUserId,
  adminUserIds: ReadonlySet<TUserId>,
  scannerUserIds: ReadonlySet<TUserId>,
): ScannerResultStatus {
  if (adminUserIds.has(userId)) return 'admin';
  if (scannerUserIds.has(userId)) return 'added';
  return null;
}

/** Next active index for ArrowDown, wrapping to the first option. */
export function nextScannerSearchActiveIndex(
  currentIndex: number,
  optionCount: number,
): number {
  if (optionCount === 0) return currentIndex;
  return (currentIndex + 1) % optionCount;
}

/** Previous active index for ArrowUp, wrapping to the last option. */
export function previousScannerSearchActiveIndex(
  currentIndex: number,
  optionCount: number,
): number {
  if (optionCount === 0) return currentIndex;
  return currentIndex <= 0 ? optionCount - 1 : currentIndex - 1;
}

/**
 * A `setTimeout`-based debounce timer, matching the pattern in
 * `members-table.component.ts` (immediate signal → debounced signal). Kept
 * as a plain class (no Angular deps) so components only own the signals.
 */
export class DebounceTimer {
  private handle: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly delayMs: number) {}

  /** Cancels any pending call and schedules a new one. */
  schedule(fn: () => void): void {
    this.cancel();
    this.handle = setTimeout(fn, this.delayMs);
  }

  cancel(): void {
    if (this.handle) {
      clearTimeout(this.handle);
      this.handle = null;
    }
  }
}

/**
 * Owns the pure UI state for the door staff member search combobox —
 * keyboard-nav index and the derived panel/fallback/empty-state predicates.
 * Signal-based but Angular-DI-free so it can be constructed directly by the
 * component (kept out of the component class body to stay under the repo's
 * max-lines budget).
 *
 * The immediate/debounced search signals and the query itself stay in the
 * component: `injectQuery`'s args function closes over the debounced term,
 * and this class's `results`/`resultsAreCurrent` close over the query —
 * declaring both inside one constructor call creates a circular type-inference
 * error, so the search/debounce signals are passed in already-constructed
 * instead of being owned here.
 */
export class ScannerSearchState<TCandidate, TUserId> {
  readonly activeIndex = signal(-1);
  readonly trimmedSearch = computed(() => this.deps.searchInput().trim());

  constructor(
    private readonly deps: {
      searchInput: WritableSignal<string>;
      debouncedTerm: WritableSignal<string>;
      debounce: DebounceTimer;
      results: Signal<TCandidate[]>;
      searchCapped: Signal<boolean>;
      /**
       * True only when `results` correspond to the currently-visible term AND
       * the currently-selected organizer. `injectQuery` retains the previous
       * `.data()` across an args change ("preserve existing data during
       * refetch"), so this MUST be checked before rendering or granting a row
       * — otherwise a stale row can grant the wrong user (see grant guard).
       */
      resultsAreCurrent: Signal<boolean>;
      resultUserId: (candidate: TCandidate) => TUserId;
      adminUserIds: Signal<ReadonlySet<TUserId>>;
      scannerUserIds: Signal<ReadonlySet<TUserId>>;
    },
  ) {}

  get search(): Signal<string> {
    return this.deps.searchInput;
  }

  /**
   * Result rows to render: the query payload when it is current, else `[]`.
   * Empty while stale/in-flight so no stale row can be rendered or clicked.
   */
  readonly results = computed<TCandidate[]>(() =>
    this.deps.resultsAreCurrent() ? this.deps.results() : [],
  );

  optionId(index: number): string {
    return scannerSearchOptionId(index);
  }

  readonly showPanel = computed(() =>
    shouldShowScannerSearchPanel(this.trimmedSearch()),
  );
  readonly showLoading = computed(() =>
    shouldShowScannerSearchLoading({
      trimmedTerm: this.trimmedSearch(),
      resultsAreCurrent: this.deps.resultsAreCurrent(),
    }),
  );
  readonly showEmailFallback = computed(() =>
    shouldShowScannerEmailFallback({
      trimmedTerm: this.trimmedSearch(),
      resultsAreCurrent: this.deps.resultsAreCurrent(),
      resultCount: this.deps.results().length,
    }),
  );
  readonly showEmptyState = computed(() =>
    shouldShowScannerSearchEmptyState({
      trimmedTerm: this.trimmedSearch(),
      resultsAreCurrent: this.deps.resultsAreCurrent(),
      resultCount: this.deps.results().length,
      searchCapped: this.deps.searchCapped(),
    }),
  );
  readonly showSearchCapped = computed(() =>
    shouldShowScannerSearchCapped({
      trimmedTerm: this.trimmedSearch(),
      resultsAreCurrent: this.deps.resultsAreCurrent(),
      searchCapped: this.deps.searchCapped(),
    }),
  );
  readonly activeDescendant = computed<string | null>(() => {
    const idx = this.activeIndex();
    return idx >= 0 ? scannerSearchOptionId(idx) : null;
  });

  resultStatus(userId: TUserId): ScannerResultStatus {
    return getScannerResultStatus(
      userId,
      this.deps.adminUserIds(),
      this.deps.scannerUserIds(),
    );
  }

  isResultDisabled(candidate: TCandidate): boolean {
    return this.resultStatus(this.deps.resultUserId(candidate)) !== null;
  }

  /**
   * Path-independent hard guard for the grant action: a row is grantable only
   * when results are current (right term + right organizer) and the row is not
   * already an admin/existing scanner. Defends the click path regardless of
   * what happens to be rendered.
   */
  canGrantResult(candidate: TCandidate): boolean {
    return this.deps.resultsAreCurrent() && !this.isResultDisabled(candidate);
  }

  onInput(value: string): void {
    this.deps.searchInput.set(value);
    this.activeIndex.set(-1);
    const trimmed = value.trim();
    this.deps.debounce.schedule(() => this.deps.debouncedTerm.set(trimmed));
  }

  clear(): void {
    this.deps.debounce.cancel();
    this.deps.searchInput.set('');
    this.deps.debouncedTerm.set('');
    this.activeIndex.set(-1);
  }

  /** Moves the active index forward. Returns false (no-op) when there are no results. */
  onArrowDown(): boolean {
    const count = this.results().length;
    if (count === 0) return false;
    this.activeIndex.update((i) => nextScannerSearchActiveIndex(i, count));
    return true;
  }

  /** Moves the active index backward. Returns false (no-op) when there are no results. */
  onArrowUp(): boolean {
    const count = this.results().length;
    if (count === 0) return false;
    this.activeIndex.update((i) => previousScannerSearchActiveIndex(i, count));
    return true;
  }

  /** Returns the row to grant on Enter: an in-range active result, or 'email-fallback'. */
  onEnter(): TCandidate | 'email-fallback' | null {
    const index = this.activeIndex();
    const results = this.results();
    if (index >= 0 && index < results.length) return results[index];
    if (this.showEmailFallback()) return 'email-fallback';
    return null;
  }
}

export function scannerSearchOptionId(index: number): string {
  return `scanner-search-option-${index}`;
}

/**
 * Treats pre-subscription (`status === undefined`) and cross-community transitions
 * (stale organizer still in results before `injectQueries` flips to `'pending'`)
 * as loading so "SETTINGS UNAVAILABLE" never flashes transiently.
 */
export function isOrganizerQueryLoading(
  status: string | undefined,
  selectedId: string | null,
  org: {_id: string} | null | undefined,
): boolean {
  if (status === 'pending') return true;
  if (!selectedId) return false;
  if (status === undefined || status === 'skipped') return true;
  return status === 'success' && org != null && org._id !== selectedId;
}

/** Returns `org` only when it matches `selectedId`, discarding stale cross-community data. */
export function getMatchedOrganizer<T extends {_id: string}>(
  selectedId: string | null,
  org: T | null | undefined,
): T | null {
  return org && selectedId && org._id === selectedId ? org : null;
}

export function getOrganizerStatus<T extends string>(
  status: T | undefined,
  vettingQuestions: {id: string}[] | undefined,
): T | 'published' | 'draft' {
  if (status) return status;
  return vettingQuestions && vettingQuestions.length > 0
    ? 'published'
    : 'draft';
}

export function parseNotificationMode(
  value: string,
): 'off' | 'all' | 'digest' | null {
  return value === 'off' || value === 'all' || value === 'digest'
    ? value
    : null;
}

export function parseDigestHour(value: string): number | null {
  const hour = Number(value);
  return Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : null;
}

export function buildCommunityProfileFormValue(org: {
  name?: string;
  email?: string;
  contactInfo?: string;
  description?: string;
  website?: string;
  slug?: string;
  status?: CommunityProfileFormValue['status'];
  vettingQuestions?: {id: string}[];
  isPublicDirectory?: boolean;
  codeOfConduct?: string;
}): CommunityProfileFormValue {
  return {
    name: org.name ?? '',
    email: org.email ?? '',
    contactInfo: org.contactInfo ?? '',
    description: org.description ?? '',
    website: org.website ?? '',
    slug: org.slug ?? '',
    status: getOrganizerStatus(org.status, org.vettingQuestions),
    isPublicDirectory: org.isPublicDirectory ?? false,
    codeOfConduct: org.codeOfConduct ?? '',
  };
}
