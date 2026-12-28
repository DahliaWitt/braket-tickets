import '../../../../../test-setup';
import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {signal} from '@angular/core';
import {
  ActivatedRoute,
  convertToParamMap,
  provideRouter,
  Router,
} from '@angular/router';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {getFunctionName} from 'convex/server';
import {ConvexError} from 'convex/values';
import {describe, it, expect, vi, beforeEach, afterEach} from 'vitest';
import {of} from 'rxjs';
import {CommunityAdminSettingsComponent} from './community-admin-settings.component';
import {isOrganizerQueryLoading} from './community-admin-settings.helpers';
import {CONVEX} from 'convex-angular';
import {api} from '@convex/_generated/api';
import {BraDialogService} from '@ui/components/composites/dialog/dialog.service';
import {CommunityContextService} from '@/features/admin/services/community-context.service';
import {AuthService} from '@/core/services/auth.service';
import type {Id} from '@convex/_generated/dataModel';
import {createMockConvexClient} from '../../../../../testing/mock-types';
import {createDeferred} from '@/testing/deferred';
import {toast} from 'ngx-sonner';
import {CommunityAdminSettingsHarness} from './community-admin-settings.component.harness';
import {BrowserPlatformService} from '@/core/services/browser-platform.service';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const FAKE_ORG_ID = 'org-abc' as Id<'organizers'>;

// Emit a Convex subscription result asynchronously (next microtask), mirroring
// the real ConvexReactClient, which never invokes the onUpdate callback
// synchronously from within onUpdate(). injectQueries() registers each key's
// subscription *after* calling convex.onUpdate(...), and its staleness guard
// drops any emission that arrives before registration completes — so a
// synchronous emit is silently discarded. Every INITIAL mock emission must go
// through this. `await fixture.whenStable()` (and advanceTimersByTimeAsync,
// which faketimers leaves microtasks real for) flushes the queued microtask.
function emitAsync(fn: () => void): void {
  queueMicrotask(fn);
}

function makeCommunityContextMock(options: {
  selectedId?: Id<'organizers'> | null;
}) {
  // Backed by a real signal so components' computeds that read
  // `selectedCommunityId()` recompute when a test changes the selected
  // community (mirrors production, where this is a `computed` signal).
  const selectedCommunityId = signal<Id<'organizers'> | null>(
    options.selectedId ?? FAKE_ORG_ID,
  );
  return {
    isLoading: vi.fn(() => false),
    selectedCommunityId,
    selectedCommunityName: vi.fn(() => 'Test Community'),
    hasMultipleCommunities: vi.fn(() => false),
    communities: vi.fn(() => [FAKE_ORG_ID]),
    selectCommunity: vi.fn(),
    setResolvedNames: vi.fn(),
    resolvedNameFor: vi.fn((_id: unknown) => null),
  };
}

async function setup(options?: {
  selectedId?: Id<'organizers'> | null;
  organizerData?: Record<string, unknown> | null;
  failOrganizerQuery?: boolean;
  adminData?: unknown[];
  scannerData?: unknown[];
  searchResultsData?: unknown[];
  searchCapped?: boolean;
  deferSearch?: boolean;
  notifPrefData?: {mode: 'all' | 'digest'; digestHour: number} | null;
  queryParams?: Record<string, string | null>;
  userRole?: ReturnType<AuthService['userRole']>;
}) {
  const userRole = signal<ReturnType<AuthService['userRole']>>(
    options?.userRole ?? 'community_admin',
  );
  const authMock = {
    currentUser: signal(null),
    userRole,
  };
  const ctxMock = makeCommunityContextMock({
    selectedId:
      options?.selectedId !== undefined ? options.selectedId : FAKE_ORG_ID,
  });

  let orgData: Record<string, unknown> | null =
    options && 'organizerData' in options
      ? (options.organizerData ?? null)
      : {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          vettingQuestions: [],
        };
  let failNextOrganizerQuery = options?.failOrganizerQuery ?? false;
  const adminData = options?.adminData ?? [];
  const scannerData = options?.scannerData ?? [];
  // undefined means "not provided" (use default null); null means "no pref stored"
  const notifPrefData =
    options?.notifPrefData !== undefined ? options.notifPrefData : null;
  let organizerQueryOnData: ((data: unknown) => void) | null = null;
  let organizerQueryOnError: ((err: Error) => void) | null = null;

  const searchResultsData = options?.searchResultsData ?? [];
  const searchCapped = options?.searchCapped ?? false;
  // When set, the search query does NOT auto-resolve. Instead every
  // subscription is recorded so a test can resolve a specific in-flight
  // request by hand and assert the stale-data window.
  const deferSearch = options?.deferSearch ?? false;
  const searchSubscriptions: {
    args: {organizerId: string; searchTerm: string};
    onData: (data: unknown) => void;
  }[] = [];
  const convexMock = createMockConvexClient();
  const query = vi.fn().mockResolvedValue(null);
  const mutation = vi.fn().mockResolvedValue(null);
  const onUpdate = vi
    .fn()
    .mockImplementation(
      (
        queryRef: unknown,
        _args: unknown,
        onData: (data: unknown) => void,
        onError?: (err: Error) => void,
      ) => {
        // Discriminate by the query's stable function name rather than args
        // shape + call order — args-shape routing silently misroutes any new
        // query that also carries `organizerId` (e.g. searchGrantCandidates).
        // Note: `api.x.y` (Convex's `anyApi` proxy) returns a NEW proxy object
        // on every property access, so `===` between two separate accesses is
        // always false — `getFunctionName` is the stable identity to compare.
        const name = getFunctionName(
          queryRef as Parameters<typeof getFunctionName>[0],
        );
        if (name === getFunctionName(api.communities.profile.getAdmin)) {
          organizerQueryOnData = onData;
          organizerQueryOnError = onError ?? null;
          if (failNextOrganizerQuery) {
            emitAsync(() => onError?.(new Error('Organizer query failed')));
          } else {
            emitAsync(() => onData(orgData));
          }
        } else if (
          name === getFunctionName(api.communities.admins.listByCommunity)
        ) {
          emitAsync(() => onData(adminData));
        } else if (
          name === getFunctionName(api.communities.scanners.listByCommunity)
        ) {
          emitAsync(() => onData(scannerData));
        } else if (
          name ===
          getFunctionName(
            api.communities.management.notification_preferences
              .getMyNotificationPreference,
          )
        ) {
          emitAsync(() => onData(notifPrefData));
        } else if (
          name ===
          getFunctionName(api.communities.scanners.searchGrantCandidates)
        ) {
          if (deferSearch) {
            searchSubscriptions.push({
              args: _args as {organizerId: string; searchTerm: string},
              onData,
            });
          } else {
            emitAsync(() => onData({results: searchResultsData, searchCapped}));
          }
        } else {
          emitAsync(() => onData([]));
        }
        return () => void 0;
      },
    );

  const refreshOrganizerQuery = (
    nextData: Record<string, unknown> | null,
  ): void => {
    orgData = nextData;
    organizerQueryOnData?.(orgData);
  };
  const setFailNextOrganizerQuery = (fail: boolean): void => {
    failNextOrganizerQuery = fail;
  };
  const emitOrganizerQueryError = (err: Error): void => {
    organizerQueryOnError?.(err);
  };

  convexMock.query = query;
  convexMock.client.query = query;
  convexMock.onUpdate = onUpdate;
  convexMock.client.onUpdate = onUpdate;
  convexMock.mutation = mutation;
  convexMock.client.mutation = mutation;

  const dialogMock = {
    create: vi.fn(),
  };
  const routerMock = {
    navigate: vi.fn().mockResolvedValue(true),
  };

  const routeMock = {
    queryParamMap: of(convertToParamMap(options?.queryParams ?? {})),
    snapshot: {
      queryParamMap: {
        get: (key: string) => options?.queryParams?.[key] ?? null,
      },
    },
  };

  await TestBed.configureTestingModule({
    imports: [CommunityAdminSettingsComponent],
    providers: [
      provideRouter([]),
      {provide: AuthService, useValue: authMock},
      {provide: CONVEX, useValue: convexMock},
      {provide: BraDialogService, useValue: dialogMock},
      {provide: CommunityContextService, useValue: ctxMock},
      {provide: ActivatedRoute, useValue: routeMock},
      {provide: Router, useValue: routerMock},
    ],
  }).compileComponents();

  const fixture: ComponentFixture<CommunityAdminSettingsComponent> =
    TestBed.createComponent(CommunityAdminSettingsComponent);

  // Render synchronously: some callers fake setTimeout first, and the zoneless
  // scheduler then depends on a timer race that hangs on CI.
  fixture.detectChanges();
  await fixture.whenStable();

  const harness = await TestbedHarnessEnvironment.harnessForFixture(
    fixture,
    CommunityAdminSettingsHarness,
  );

  /**
   * Resolves the most recent in-flight `searchGrantCandidates` subscription
   * whose args match `searchTerm` (and optionally `organizerId`), pushing
   * `data` through its `onData`. Use with `deferSearch: true` to control the
   * in-flight window and assert stale-data handling.
   */
  const resolveSearch = (
    searchTerm: string,
    data: unknown[],
    organizerId?: string,
    capped = false,
  ): boolean => {
    for (let i = searchSubscriptions.length - 1; i >= 0; i--) {
      const sub = searchSubscriptions[i];
      if (
        sub.args.searchTerm === searchTerm &&
        (organizerId === undefined || sub.args.organizerId === organizerId)
      ) {
        sub.onData({results: data, searchCapped: capped});
        return true;
      }
    }
    return false;
  };

  return {
    fixture,
    harness,
    userRole,
    ctxMock,
    convexMock,
    dialogMock,
    routerNavigateSpy: routerMock.navigate,
    routeMock,
    refreshOrganizerQuery,
    setFailNextOrganizerQuery,
    emitOrganizerQueryError,
    resolveSearch,
    searchSubscriptions,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('CommunityAdminSettingsComponent', () => {
  // -----------------------------------------------------------------------
  // Sections render
  // -----------------------------------------------------------------------

  describe('sections', () => {
    it('shows skeleton when organizer query is loading', async () => {
      const ctxMock = makeCommunityContextMock({selectedId: FAKE_ORG_ID});
      const convexMock = createMockConvexClient();
      // onUpdate never calls onData — simulates a pending query
      convexMock.client.onUpdate = vi.fn().mockReturnValue(() => void 0);

      await TestBed.configureTestingModule({
        imports: [CommunityAdminSettingsComponent],
        providers: [
          provideRouter([]),
          {
            provide: AuthService,
            useValue: {
              currentUser: signal(null),
              userRole: signal('community_admin'),
            },
          },
          {provide: CONVEX, useValue: convexMock},
          {provide: BraDialogService, useValue: {create: vi.fn()}},
          {provide: CommunityContextService, useValue: ctxMock},
        ],
      }).compileComponents();

      const fixture = TestBed.createComponent(CommunityAdminSettingsComponent);
      await fixture.whenStable();

      const harness = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        CommunityAdminSettingsHarness,
      );

      expect(await harness.hasSettingsSkeleton()).toBe(true);
      expect(await harness.hasProfileSection()).toBe(false);
    });

    it('restricts the logo upload input to accepted raster image formats', async () => {
      const {harness} = await setup();
      expect(await harness.getLogoUploadAccept()).toBe(
        'image/jpeg,image/png,image/gif,image/webp',
      );
    });

    it('clears an existing local logo preview when a replacement file is unsupported', async () => {
      const {fixture} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          slug: 'test-community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          vettingQuestions: [],
          logoUrl: 'https://example.com/logo.png',
        },
      });
      const toastSpy = vi
        .spyOn(toast, 'error')
        .mockImplementation(() => 'toast-id');
      const revokeObjectURLSpy = vi
        .spyOn(URL, 'revokeObjectURL')
        .mockReturnValue(undefined);
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:logo-preview');

      try {
        const component = fixture.componentInstance;
        const host = fixture.nativeElement as unknown as HTMLElement;
        const input = host.querySelector<HTMLInputElement>('#logoUpload');
        if (!input) {
          throw new Error('Expected logo upload input');
        }

        const validFile = new File(['image-bytes'], 'logo.png', {
          type: 'image/png',
        });
        Object.defineProperty(input, 'files', {
          configurable: true,
          value: [validFile],
        });
        input.dispatchEvent(new Event('change'));
        await fixture.whenStable();

        const invalidFile = new File(['name,email'], 'logo.csv', {
          type: 'text/csv',
        });
        Object.defineProperty(input, 'files', {
          configurable: true,
          value: [invalidFile],
        });
        input.dispatchEvent(new Event('change'));
        await fixture.whenStable();

        expect(component.logoFile()).toBeNull();
        expect(component.logoFileName()).toBe('');
        expect(component.logoPreviewUrl()).toBe('https://example.com/logo.png');
        expect(revokeObjectURLSpy).toHaveBeenCalledWith('blob:logo-preview');
        expect(toastSpy).toHaveBeenCalledWith(
          expect.stringMatching(/unsupported file type/i),
        );
      } finally {
        toastSpy.mockRestore();
      }
    });
  });

  // -----------------------------------------------------------------------
  // Stripe Connect
  // -----------------------------------------------------------------------

  describe('Stripe Connect', () => {
    it('connectWithStripe calls createConnectedAccount then refreshes status via checkAccountStatus', async () => {
      const {harness, convexMock} = await setup({
        queryParams: {
          community: 'test-community',
        },
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          slug: 'test-community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          vettingQuestions: [],
        },
      });

      let actionCallIndex = 0;
      convexMock.action.mockImplementation(() => {
        if (actionCallIndex === 0) {
          actionCallIndex += 1;
          return {
            stripeConnectedAccountId: 'acct_test123',
            alreadyExists: false,
          };
        }
        if (actionCallIndex === 1) {
          actionCallIndex += 1;
          return {
            chargesEnabled: false,
            payoutsEnabled: false,
            userRequirementsClear: false,
            onboardingStatus: 'in_progress',
            currentlyDue: ['kyc.pending'],
            chargeReady: false,
            payoutReady: false,
          };
        }
        // Further calls come from the embedded component fetching an
        // Account Session. Return a stub secret so it doesn't throw.
        return {clientSecret: 'secret_test'};
      });

      await harness.clickConnectWithStripe();

      // V2: createConnectedAccount + checkAccountStatus, no redirect.
      const createArgs: unknown = convexMock.action.mock.calls[0]?.[1];
      if (!createArgs || typeof createArgs !== 'object') {
        throw new Error('Expected createConnectedAccount call arguments');
      }
      expect(Reflect.get(createArgs, 'organizerId')).toBe(FAKE_ORG_ID);

      const statusArgs: unknown = convexMock.action.mock.calls[1]?.[1];
      if (!statusArgs || typeof statusArgs !== 'object') {
        throw new Error('Expected checkAccountStatus call arguments');
      }
      expect(Reflect.get(statusArgs, 'organizerId')).toBe(FAKE_ORG_ID);

      // V2 flow continues in embedded components (account link is optional and
      // only used for hosted KYC when required).
      expect(Reflect.has(createArgs, 'returnKind')).toBe(false);
    });

    it('shows onboarding-incomplete status when account is connected but KYC not done (BRA-391)', async () => {
      const {harness} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          vettingQuestions: [],
          stripeConnectedAccountId: 'acct_existing',
          stripeOnboardingStatus: 'in_progress',
          stripeChargesEnabled: false,
          stripePayoutsEnabled: false,
        },
      });

      expect(await harness.isStripeOnboardingIncomplete()).toBe(true);
      expect(await harness.isStripeConnected()).toBe(false);
      // The embed is the primary onboarding path, so it shows even before KYC
      // (BRA-392); the hosted onboarding CTA is the fallback.
      expect(await harness.hasStripeConnectEmbed()).toBe(true);
    });

    it('shows payments-enabled status only when onboarding is complete (BRA-391)', async () => {
      const {harness} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          vettingQuestions: [],
          stripeConnectedAccountId: 'acct_existing',
          stripeOnboardingStatus: 'restricted',
          stripeChargesEnabled: true,
          stripePayoutsEnabled: false,
          organizerPaymentReady: true,
        },
      });

      expect(await harness.isStripeConnected()).toBe(true);
      expect(await harness.isStripeOnboardingIncomplete()).toBe(false);
      expect(await harness.hasStripeConnectEmbed()).toBe(true);
    });

    it('conveys Stripe charges/payouts/user-steps state as visible text, not dot color alone', async () => {
      const {fixture, harness} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          vettingQuestions: [],
          stripeConnectedAccountId: 'acct_existing',
          stripeOnboardingStatus: 'in_progress',
          stripeChargesEnabled: true,
          stripePayoutsEnabled: false,
          organizerPaymentReady: false,
        },
      });

      fixture.componentInstance.stripeStatus.set({
        chargesEnabled: true,
        payoutsEnabled: false,
        userRequirementsClear: false,
      });
      await fixture.whenStable();

      expect(await harness.getStripeChargesStateText()).toBe('enabled');
      expect(await harness.getStripePayoutsStateText()).toBe('pending');
      expect(await harness.getStripeUserStepsStateText()).toBe('pending');
    });

    it('continues hosted Stripe onboarding for a connected-but-incomplete account (BRA-393)', async () => {
      const originSpy = vi
        .spyOn(BrowserPlatformService.prototype, 'origin')
        .mockReturnValue('https://dev.community.braket.gay');
      const assignSpy = vi
        .spyOn(BrowserPlatformService.prototype, 'assign')
        .mockImplementation(() => undefined);
      const {harness, convexMock} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          vettingQuestions: [],
          stripeConnectedAccountId: 'acct_existing',
          stripeOnboardingStatus: 'in_progress',
          stripeChargesEnabled: false,
          stripePayoutsEnabled: false,
          organizerPaymentReady: false,
        },
      });

      convexMock.action.mockResolvedValue({
        url: 'https://connect.stripe.test/onboarding-link',
      });

      await harness.clickContinueStripeOnboarding();

      expect(convexMock.action).toHaveBeenCalledWith(
        api.stripe.actions.createAccountOnboardingLink,
        {
          organizerId: FAKE_ORG_ID,
          returnOrigin: 'https://dev.community.braket.gay',
        },
      );
      expect(assignSpy).toHaveBeenCalledWith(
        'https://connect.stripe.test/onboarding-link',
      );

      originSpy.mockRestore();
      assignSpy.mockRestore();
    });

    it('stripeOnboardingReturn=1 calls checkAccountStatus with community param as organizerId then strips Stripe params while keeping community', async () => {
      const {fixture, convexMock, routerNavigateSpy} = await setup({
        queryParams: {
          community: FAKE_ORG_ID,
          stripeOnboardingReturn: '1',
        },
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          slug: 'test-community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          vettingQuestions: [],
        },
      });

      convexMock.action.mockResolvedValue({
        chargesEnabled: true,
        payoutsEnabled: true,
        userRequirementsClear: true,
        onboardingStatus: 'complete',
        currentlyDue: [],
        chargeReady: true,
        payoutReady: true,
      });

      await fixture.whenStable();

      // checkAccountStatus must be called with the organizerId from ?community=
      expect(convexMock.action).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({organizerId: FAKE_ORG_ID}),
      );

      // URL cleanup strips Stripe flags while preserving community selection for reloads
      expect(routerNavigateSpy).toHaveBeenCalledWith([], {
        relativeTo: TestBed.inject(ActivatedRoute),
        queryParams: {
          stripeOnboardingReturn: null,
          stripeOnboardingRefresh: null,
          community: 'test-community',
        },
        queryParamsHandling: 'merge',
        replaceUrl: true,
      });
    });

    it('ignores a Stripe return for another community while switching', async () => {
      const {convexMock, routerNavigateSpy} = await setup({
        queryParams: {community: 'previous-org', stripeOnboardingReturn: '1'},
      });

      expect(convexMock.action).not.toHaveBeenCalled();
      expect(routerNavigateSpy).not.toHaveBeenCalled();
    });

    it('stripeOnboardingRefresh=1 does not call checkAccountStatus and keeps community param', async () => {
      const {fixture, harness, convexMock, routerNavigateSpy} = await setup({
        queryParams: {
          community: FAKE_ORG_ID,
          stripeOnboardingRefresh: '1',
        },
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          slug: 'test-community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          vettingQuestions: [],
        },
      });

      await fixture.whenStable();

      expect(await harness.getStripeError()).not.toBeNull();
      expect(routerNavigateSpy).toHaveBeenCalledWith([], {
        relativeTo: TestBed.inject(ActivatedRoute),
        queryParams: {
          stripeOnboardingReturn: null,
          stripeOnboardingRefresh: null,
          community: 'test-community',
        },
        queryParamsHandling: 'merge',
        replaceUrl: true,
      });
      expect(convexMock.action).not.toHaveBeenCalled();
    });
  });

  // -----------------------------------------------------------------------
  // Profile form
  // -----------------------------------------------------------------------

  describe('profile form', () => {
    it('binds organizer fields to profile form', async () => {
      const {fixture} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          slug: 'test-community',
          vettingQuestions: [],
        },
      });
      expect(fixture.componentInstance.profileModel()).toMatchObject({
        name: 'Test Community',
        email: 'test@example.com',
        contactInfo: 'Call us',
        slug: 'test-community',
      });
    });

    it('save button is disabled on load and after reverting to the loaded values (BRA-136)', async () => {
      const {fixture, harness} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Loaded Community',
          email: 'loaded@example.com',
          contactInfo: 'Phone',
          description: 'A cool place',
          website: 'https://example.com',
          isPublicDirectory: true,
          vettingQuestions: [],
        },
      });

      // Loading real values must not mark the profile dirty
      expect(fixture.componentInstance.profileDirty()).toBe(false);
      expect(await harness.isSaveButtonDisabled()).toBe(true);

      // User changes name
      await harness.typeInProfileName('Different Name');
      await fixture.whenStable();
      expect(await harness.isSaveButtonDisabled()).toBe(false);

      // User reverts to original name
      await harness.typeInProfileName('Loaded Community');
      await fixture.whenStable();
      expect(await harness.isSaveButtonDisabled()).toBe(true);
    });

    it('keeps unsaved profile edits when the same community query refreshes', async () => {
      const {fixture, harness, refreshOrganizerQuery} = await setup();

      fixture.componentInstance.profileModel.update((m) => ({
        ...m,
        name: 'Modified Name',
      }));
      await fixture.whenStable();

      refreshOrganizerQuery({
        _id: FAKE_ORG_ID,
        name: 'Server Refresh Name',
        email: 'refreshed@example.com',
        contactInfo: 'Call us',
        vettingQuestions: [],
      });
      await fixture.whenStable();

      expect(fixture.componentInstance.profileModel().name).toBe(
        'Modified Name',
      );
      expect(fixture.componentInstance.profileDirty()).toBe(true);
      expect(await harness.isSaveButtonDisabled()).toBe(false);
    });

    it('clears profile dirty state after a successful save', async () => {
      const {fixture, harness, convexMock} = await setup();

      fixture.componentInstance.profileModel.update((m) => ({
        ...m,
        name: 'Saved Name',
      }));
      await fixture.whenStable();
      expect(fixture.componentInstance.profileDirty()).toBe(true);
      expect(await harness.isSaveButtonDisabled()).toBe(false);

      await fixture.componentInstance.saveProfile();
      await fixture.whenStable();

      expect(convexMock.mutation).toHaveBeenCalled();
      expect(fixture.componentInstance.profileDirty()).toBe(false);
      expect(await harness.isSaveButtonDisabled()).toBe(true);
    });

    it('sends null for cleared profile fields so the backend removes them', async () => {
      const {fixture, convexMock} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          description: 'A cool place',
          website: 'https://example.com',
          slug: 'test-community',
          vettingQuestions: [],
        },
      });

      fixture.componentInstance.profileModel.update((m) => ({
        ...m,
        email: '',
        contactInfo: '',
        description: '',
        website: '',
        slug: '',
      }));
      await fixture.whenStable();

      await fixture.componentInstance.saveProfile();

      const callArgs = convexMock.mutation.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      // Explicit null (not undefined) is the wire signal that persists a clear.
      expect(callArgs).toHaveProperty('email', null);
      expect(callArgs).toHaveProperty('contactInfo', null);
      expect(callArgs).toHaveProperty('description', null);
      expect(callArgs).toHaveProperty('website', null);
      // slug is intentionally NOT clearable (public URL key): a blank value is
      // sent as undefined so the backend leaves the stored slug unchanged.
      expect(callArgs['slug']).toBeUndefined();
    });

    it('changing status marks profile as dirty and updates the selected option', async () => {
      const {fixture, harness} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          status: 'draft',
          organizerPaymentReady: true,
          vettingQuestions: [
            {id: 'q-1', question: 'Why join?', type: 'text', required: true},
          ],
        },
      });
      expect(await harness.isSaveButtonDisabled()).toBe(true);
      expect(await harness.getDraftAriaPressed()).toBe('true');
      expect(await harness.getPublishedAriaPressed()).toBe('false');

      await harness.clickProfileStatusPublished();
      await fixture.whenStable();

      expect(fixture.componentInstance.profileModel().status).toBe('published');
      expect(await harness.isSaveButtonDisabled()).toBe(false);
      expect(await harness.getDraftAriaPressed()).toBe('false');
      expect(await harness.getPublishedAriaPressed()).toBe('true');
    });

    it('rejects invalid slugs and disables profile save', async () => {
      const {fixture, harness, convexMock} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          slug: 'test-community',
          vettingQuestions: [],
        },
      });

      await harness.setProfileSlug('Bad Slug!!');
      await fixture.whenStable();

      expect(await harness.getSlugErrorText()).not.toBeNull();
      expect(await harness.isSaveProfileDisabled()).toBe(true);

      await fixture.componentInstance.saveProfile();
      expect(convexMock.mutation).not.toHaveBeenCalled();
    });
  });

  // -----------------------------------------------------------------------
  // Name and description length validation (BRA-332)
  // -----------------------------------------------------------------------

  describe('name and description length validation (BRA-332)', () => {
    it('shows description char counter with loaded description', async () => {
      const description = 'A cool community';
      const {harness} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          description,
          vettingQuestions: [],
        },
      });
      const counterText = await harness.getDescriptionCharCountText();
      expect(counterText).toBe(`${description.length}/2000`);
    });

    it('name char counter updates as user types', async () => {
      const {fixture, harness} = await setup();

      await harness.setProfileName('Hi');
      await fixture.whenStable();

      const counterText = await harness.getNameCharCountText();
      expect(counterText).toBe('2/200');
    });

    it('save button is disabled when name is whitespace-only', async () => {
      const {fixture, harness} = await setup();

      fixture.componentInstance.profileModel.update((m) => ({
        ...m,
        name: '   ',
      }));
      await fixture.whenStable();

      expect(await harness.isSaveButtonDisabled()).toBe(true);
    });

    it('saveProfile does not call mutation when name is whitespace-only', async () => {
      const {fixture, convexMock} = await setup();

      fixture.componentInstance.profileModel.update((m) => ({
        ...m,
        name: '   ',
      }));
      await fixture.componentInstance.saveProfile();

      expect(convexMock.mutation).not.toHaveBeenCalled();
    });

    it('caps the name at 200 characters', async () => {
      const {fixture, harness} = await setup();

      expect(await harness.getNameInputMaxlength()).toBe('200');
      expect(await harness.getNameMaxlengthError()).toBeNull();

      // Set in code: the maxlength attribute stops a user typing this much
      fixture.componentInstance.profileModel.update((m) => ({
        ...m,
        name: 'A'.repeat(201),
      }));
      await fixture.whenStable();

      expect(await harness.getNameMaxlengthError()).toMatch(/200 character/i);
      expect(await harness.isSaveButtonDisabled()).toBe(true);
    });

    it('caps the description at 2000 characters', async () => {
      const {fixture, harness} = await setup();

      expect(await harness.getDescriptionInputMaxlength()).toBe('2000');
      expect(await harness.getDescriptionMaxlengthError()).toBeNull();

      fixture.componentInstance.profileModel.update((m) => ({
        ...m,
        description: 'B'.repeat(2001),
      }));
      await fixture.whenStable();

      expect(await harness.getDescriptionMaxlengthError()).toMatch(
        /2000 character/i,
      );
      expect(await harness.isSaveButtonDisabled()).toBe(true);
    });
  });

  // -----------------------------------------------------------------------
  // Label associations (BRA-343)
  // -----------------------------------------------------------------------

  describe('label associations (BRA-343)', () => {
    it('every settings input has an accessible label', async () => {
      const {harness} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          vettingQuestions: [
            {id: 'q-1', question: 'Why join?', type: 'text', required: true},
          ],
        },
      });

      for (const inputId of [
        'settings-name',
        'settings-email',
        'settings-contactInfo',
        'settings-description',
        'settings-website',
        'settings-slug',
        'settings-codeOfConduct',
        'settings-publicDirectory',
        'logoUpload',
        'settings-question-0',
      ]) {
        expect(await harness.hasLabelForInput(inputId), inputId).toBe(true);
      }
      expect(await harness.getInputAriaLabel('admin-email-input')).toBe(
        'Admin email address',
      );
      expect(await harness.getInputAriaLabel('scanner-search-input')).toBe(
        'Search door staff members',
      );
    });
  });

  // -----------------------------------------------------------------------
  // Save
  // -----------------------------------------------------------------------

  describe('save', () => {
    it('calls communities.update with form data', async () => {
      const {fixture, convexMock} = await setup();

      // Model is already synced via effect
      await fixture.componentInstance.saveProfile();

      expect(convexMock.mutation).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          id: FAKE_ORG_ID,
          name: 'Test Community',
          status: 'draft',
        }),
      );
    });

    it('profile save does NOT send vettingQuestions — prevents data loss (BRA-77)', async () => {
      const {fixture, convexMock} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          vettingQuestions: [
            {id: 'q-1', question: 'Why join?', type: 'text', required: true},
            {
              id: 'q-2',
              question: 'Referral?',
              type: 'text',
              required: false,
              options: ['Friend', 'Social'],
            },
          ],
        },
      });

      // Verify initial state
      expect(fixture.componentInstance.vettingModel().length).toBe(2);

      // Modify profile to make it dirty so save will proceed
      fixture.componentInstance.profileModel.update((m) => ({
        ...m,
        name: 'Modified',
      }));
      await fixture.componentInstance.saveProfile();

      // Profile save must NOT include vettingQuestions — decoupled to prevent data loss
      const callArgs = convexMock.mutation.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      expect(callArgs).toHaveProperty('name', 'Modified');
      expect(callArgs).not.toHaveProperty('vettingQuestions');

      // Vetting model should still have both questions after save
      expect(fixture.componentInstance.vettingModel().length).toBe(2);
    });

    it('saveVettingQuestions sends only vetting data (BRA-77)', async () => {
      const {fixture, convexMock} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          vettingQuestions: [
            {id: 'q-1', question: 'Why join?', type: 'text', required: true},
          ],
        },
      });

      await fixture.componentInstance.saveVettingQuestions();

      const callArgs = convexMock.mutation.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      expect(callArgs).toHaveProperty('id', FAKE_ORG_ID);
      expect(callArgs).toHaveProperty('vettingQuestions');
      expect(callArgs).not.toHaveProperty('name');
      expect(callArgs).not.toHaveProperty('email');

      const sentQuestions = callArgs['vettingQuestions'] as Record<
        string,
        unknown
      >[];
      expect(sentQuestions).toHaveLength(1);
      expect(sentQuestions[0]).toMatchObject({
        id: 'q-1',
        question: 'Why join?',
      });
    });

    it('saveVettingQuestions is blocked when profile status change is unsaved', async () => {
      const {fixture, convexMock} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          status: 'published',
          vettingQuestions: [
            {id: 'q-1', question: 'Why join?', type: 'text', required: true},
          ],
        },
      });
      const toastSpy = vi.spyOn(toast, 'error').mockImplementation(() => '');

      fixture.componentInstance.setProfileStatus('draft');
      await fixture.componentInstance.saveVettingQuestions();

      expect(convexMock.mutation).not.toHaveBeenCalled();
      expect(toastSpy).toHaveBeenCalledWith(
        expect.stringMatching(/save profile status/i),
      );
      toastSpy.mockRestore();
    });

    it('blocks publishing when there are no vetting questions', async () => {
      const {fixture, convexMock} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          status: 'draft',
          vettingQuestions: [],
        },
      });

      // Bypass the UI guard to simulate a legacy/externally-set 'published'
      // state with no vetting questions, verifying saveProfile() also blocks it.
      fixture.componentInstance.profileModel.update((m) => ({
        ...m,
        status: 'published',
      }));
      await fixture.whenStable();

      await fixture.componentInstance.saveProfile();
      await fixture.whenStable();

      expect(convexMock.mutation).not.toHaveBeenCalled();
    });
  });

  // -----------------------------------------------------------------------
  // Vetting questions
  // -----------------------------------------------------------------------

  describe('vetting questions', () => {
    it('save-vetting button hidden when vetting is clean', async () => {
      const {harness} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          vettingQuestions: [
            {id: 'q-1', question: 'Why join?', type: 'text', required: true},
          ],
        },
      });

      expect(await harness.hasSaveVettingButton()).toBe(false);
    });

    it('save-vetting button is disabled when profile status change is unsaved', async () => {
      const {fixture, harness} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          status: 'published',
          vettingQuestions: [
            {id: 'q-1', question: 'Why join?', type: 'text', required: true},
          ],
        },
      });

      fixture.componentInstance.addQuestion();
      fixture.componentInstance.setProfileStatus('draft');
      await fixture.whenStable();

      expect(await harness.hasSaveVettingButton()).toBe(true);
      expect(await harness.isSaveVettingDisabled()).toBe(true);
    });

    it('keeps edits made during a question save dirty until they are saved', async () => {
      const {fixture, harness, convexMock} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Draft Community',
          status: 'draft',
          vettingQuestions: [],
          organizerPaymentReady: true,
        },
      });
      const save = createDeferred<void>();
      convexMock.mutation.mockReturnValueOnce(save.promise);
      await harness.clickAddQuestion();
      await harness.setQuestionText(0, 'Why join?');
      const request = fixture.componentInstance.saveVettingQuestions();
      await harness.setQuestionText(0, 'What interests you?');
      save.resolve();
      await request;
      await fixture.whenStable();
      expect(fixture.componentInstance.isDirty()).toBe(true);
      expect(await harness.isPublishButtonDisabled()).toBe(true);
      expect(await harness.isSaveVettingDisabled()).toBe(false);
      await fixture.componentInstance.saveVettingQuestions();
      expect(fixture.componentInstance.isDirty()).toBe(false);
      expect(await harness.isPublishButtonDisabled()).toBe(false);
    });

    it('removeQuestion does not throw orphan error and preserves remaining questions (BRA-135)', async () => {
      const {fixture, harness} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          vettingQuestions: [
            {id: 'q-1', question: 'Why join?', type: 'text', required: true},
            {id: 'q-2', question: 'Referral?', type: 'text', required: false},
            {id: 'q-3', question: 'Experience?', type: 'text', required: false},
          ],
        },
      });

      expect(await harness.getQuestionCount()).toBe(3);

      // Remove the middle question — previously the form() wrapper around vettingModel
      // threw "orphan field" errors when array items were removed (BRA-135)
      await harness.clickRemoveQuestion(1);
      expect(fixture.componentInstance.vettingDirty()).toBe(true);

      await fixture.whenStable();

      // Remaining questions should render without error
      expect(await harness.getQuestionCount()).toBe(2);
      const remaining = fixture.componentInstance.vettingModel();
      expect(remaining[0].id).toBe('q-1');
      expect(remaining[1].id).toBe('q-3');

      // Form should remain functional — adding another question should work
      await harness.clickAddQuestion();

      await fixture.whenStable();
      expect(await harness.getQuestionCount()).toBe(3);
    });

    it('editing question text updates the model and marks dirty (BRA-135)', async () => {
      const {fixture, harness} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          vettingQuestions: [
            {id: 'q-1', question: 'Why join?', type: 'text', required: true},
          ],
        },
      });

      await harness.setQuestionText(0, 'Updated question');
      await fixture.whenStable();

      expect(fixture.componentInstance.vettingModel()[0].question).toBe(
        'Updated question',
      );
      expect(fixture.componentInstance.vettingDirty()).toBe(true);
    });

    it('editing question options validates options and hides leftovers on type change (BRA-135)', async () => {
      const {fixture, harness} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          vettingQuestions: [
            {
              id: 'q-1',
              question: 'Pick one',
              type: 'select',
              required: false,
              options: ['A', 'B'],
            },
          ],
        },
      });

      await harness.setQuestionOptionsText(0, 'A, B, C');
      await fixture.whenStable();

      expect(fixture.componentInstance.vettingModel()[0].optionsString).toBe(
        'A, B, C',
      );
      expect(fixture.componentInstance.vettingDirty()).toBe(true);
      expect(await harness.isSaveVettingDisabled()).toBe(false);

      await harness.setQuestionOptionsText(0, '');
      await fixture.whenStable();
      expect(await harness.getQuestionProblems()).toEqual([
        'Add at least one option to "Pick one"',
      ]);
      expect(await harness.isSaveVettingDisabled()).toBe(true);

      await harness.setQuestionOptionsText(0, `A, ${'x'.repeat(201)}`);
      await fixture.whenStable();
      expect(await harness.getQuestionProblems()).toEqual([
        'Shorten each option to 200 characters',
      ]);
      expect(await harness.isSaveVettingDisabled()).toBe(true);
      expect(await harness.getQuestionFieldError('question', 0)).toBeNull();
      expect(await harness.getQuestionFieldError('options', 0)).toBe(
        'Shorten each option to 200 characters',
      );

      // Short text hides the options input, so its leftovers cannot block.
      await harness.selectQuestionType(0, 'Short Text');
      await fixture.whenStable();
      expect(await harness.getQuestionProblems()).toEqual([]);
      expect(await harness.isSaveVettingDisabled()).toBe(false);
    });

    it('toggling required checkbox updates required flag and marks dirty (BRA-135)', async () => {
      const {fixture, harness} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          vettingQuestions: [
            {id: 'q-1', question: 'Why join?', type: 'text', required: false},
          ],
        },
      });

      expect(fixture.componentInstance.vettingModel()[0].required).toBe(false);

      await harness.toggleQuestionRequired(0);
      await fixture.whenStable();

      expect(fixture.componentInstance.vettingModel()[0].required).toBe(true);
      expect(fixture.componentInstance.vettingDirty()).toBe(true);
    });

    it('shows empty state when no vetting questions', async () => {
      const {harness} = await setup();
      expect(await harness.hasVettingEmptyState()).toBe(true);
    });

    it('can add a new question', async () => {
      const {fixture, harness} = await setup();

      fixture.componentInstance.addQuestion();
      await fixture.whenStable();

      expect(await harness.getQuestionCount()).toBe(1);
      expect(await harness.getQuestionProblems()).toEqual([
        'Fill in or remove the empty question',
      ]);
      expect(await harness.isSaveVettingDisabled()).toBe(true);
      expect(await harness.hasVettingEmptyState()).toBe(false);

      // The backend rejects two questions that share an id
      fixture.componentInstance.addQuestion();
      const [first, second] = fixture.componentInstance.vettingModel();
      expect(second.id).not.toBe(first.id);
    });

    it('onQuestionTypeChange does not throw orphan error (BRA-77)', async () => {
      const {fixture, harness} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          vettingQuestions: [
            {id: 'q-1', question: 'Why join?', type: 'text', required: true},
          ],
        },
      });

      expect(await harness.getQuestionCount()).toBe(1);

      // Change question type — previously this created a new object via spread,
      // stripping Signal Forms identity tracking → orphan error
      await harness.selectQuestionType(0, 'Dropdown');
      await fixture.whenStable();

      // Question should still be rendered and type updated
      expect(await harness.getQuestionCount()).toBe(1);
      expect(fixture.componentInstance.vettingModel()[0].type).toBe('select');
    });

    it('post-save Convex subscription update does not overwrite vetting model (BRA-77)', async () => {
      // Capture the onData callback to simulate post-save subscription push
      let capturedOnData: ((data: unknown) => void) | null = null;

      const orgData = {
        _id: FAKE_ORG_ID,
        name: 'Test Community',
        email: 'test@example.com',
        contactInfo: 'Call us',
        vettingQuestions: [
          {id: 'q-1', question: 'Why join?', type: 'text', required: true},
        ],
      };

      const ctxMock = makeCommunityContextMock({selectedId: FAKE_ORG_ID});

      const convexMock = createMockConvexClient();
      const query = vi.fn().mockResolvedValue(null);
      const mutation = vi.fn().mockResolvedValue(null);
      const onUpdate = vi
        .fn()
        .mockImplementation(
          (
            _query: unknown,
            _args: unknown,
            onData: (data: unknown) => void,
          ) => {
            const argsObj = _args as Record<string, unknown> | undefined;
            if (argsObj && 'id' in argsObj) {
              capturedOnData = onData;
              emitAsync(() => onData(orgData));
            } else {
              emitAsync(() => onData([]));
            }
            return () => void 0;
          },
        );

      convexMock.query = query;
      convexMock.client.query = query;
      convexMock.onUpdate = onUpdate;
      convexMock.client.onUpdate = onUpdate;
      convexMock.mutation = mutation;
      convexMock.client.mutation = mutation;

      const dialogMock = {create: vi.fn()};

      await TestBed.configureTestingModule({
        imports: [CommunityAdminSettingsComponent],
        providers: [
          provideRouter([]),
          {
            provide: AuthService,
            useValue: {
              currentUser: signal(null),
              userRole: signal('community_admin'),
            },
          },
          {provide: CONVEX, useValue: convexMock},
          {provide: BraDialogService, useValue: dialogMock},
          {provide: CommunityContextService, useValue: ctxMock},
        ],
      }).compileComponents();

      const fixture = TestBed.createComponent(CommunityAdminSettingsComponent);
      await fixture.whenStable();
      // Second round: the mock emits on a microtask during the first
      // whenStable; the seeding effect then needs one more change-detection
      // pass to run (same stabilization pattern as the shared setup()).
      await fixture.whenStable();

      // Initial state: 1 question
      expect(fixture.componentInstance.vettingModel().length).toBe(1);

      // User adds a question locally
      fixture.componentInstance.addQuestion();
      await fixture.whenStable();
      expect(fixture.componentInstance.vettingModel().length).toBe(2);

      // Simulate Convex pushing back the OLD data (e.g. after a profile-only save)
      // This should NOT overwrite the local vetting model since it's already initialized
      expect(capturedOnData).not.toBeNull();
      (capturedOnData as unknown as (data: unknown) => void)({
        ...orgData,
        name: 'Updated Name',
      });
      await fixture.whenStable();

      // Vetting model should still have 2 questions (local add preserved)
      expect(fixture.componentInstance.vettingModel().length).toBe(2);
    });

    it('typing in profile Name does not throw orphan signal error when questions exist (BRA-90)', async () => {
      const {fixture, harness} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          contactInfo: 'Call us',
          vettingQuestions: [
            {id: 'q-1', question: 'Why join?', type: 'text', required: true},
            {id: 'q-2', question: 'Referral?', type: 'text', required: false},
          ],
        },
      });

      // Verify questions rendered
      expect(await harness.getQuestionCount()).toBe(2);

      // Type in profile name — this previously threw "orphan field" on every keystroke
      await harness.typeInProfileName('New Name');
      await fixture.whenStable();

      // Questions should still be rendered (not destroyed by the profile edit)
      expect(await harness.getQuestionCount()).toBe(2);
      // Profile model updated independently
      expect(fixture.componentInstance.profileModel().name).toBe('New Name');
    });
  });

  // -----------------------------------------------------------------------
  // Team sections
  // -----------------------------------------------------------------------

  describe('team management', () => {
    it('renders admin list section', async () => {
      const {harness} = await setup();
      expect(await harness.hasAdminList()).toBe(true);
    });

    it('shows scanner empty state when no scanners', async () => {
      const {harness} = await setup();
      expect(await harness.hasScannerEmptyState()).toBe(true);
    });

    it('isLastAdmin is true when only one admin', async () => {
      const {fixture} = await setup({
        adminData: [
          {
            _id: 'ca-1' as Id<'users'>,
            _creationTime: Date.now(),
            userId: 'user-1' as Id<'users'>,
            organizerId: FAKE_ORG_ID,
            grantedBy: 'user-1' as Id<'users'>,
          },
        ],
      });

      expect(fixture.componentInstance.isLastAdmin()).toBe(true);
    });

    it('grantAdmin calls communities.admins.grant when a platform user exists', async () => {
      const {fixture, harness, convexMock} = await setup();

      convexMock.client.query.mockResolvedValue({
        _id: 'user-existing' as Id<'users'>,
        email: 'existing@example.com',
      });

      await harness.typeAdminEmail('existing@example.com');
      await fixture.whenStable();
      await harness.clickGrantAdmin();
      await fixture.whenStable();

      expect(convexMock.mutation).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          userId: 'user-existing',
          organizerId: FAKE_ORG_ID,
        }),
      );
      const mutationCalls = convexMock.mutation.mock.calls as unknown[][];
      const inviteCalled = mutationCalls.some((args) => {
        const callArgs = args[1] as Record<string, unknown> | undefined;
        return (
          callArgs &&
          'email' in callArgs &&
          'organizerId' in callArgs &&
          !('userId' in callArgs)
        );
      });
      expect(inviteCalled).toBe(false);
    });

    it('grantAdmin does not invite and keeps the email input when no platform user exists', async () => {
      const {fixture, harness, convexMock} = await setup();

      convexMock.client.query.mockResolvedValue(null);

      await harness.typeAdminEmail('newuser@example.com');
      await fixture.whenStable();
      await harness.clickGrantAdmin();
      await fixture.whenStable();

      expect(convexMock.mutation).not.toHaveBeenCalled();
      expect(fixture.componentInstance.newAdminEmail()).toBe(
        'newuser@example.com',
      );
    });

    // -----------------------------------------------------------------------
    // Door staff member search (BRA — "search for members under door staff")
    // -----------------------------------------------------------------------

    describe('door staff member search', () => {
      beforeEach(() => {
        // Fake setTimeout stalls the zoneless scheduler on CI, so this block keeps
        // its detectChanges() calls.
        vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      async function searchAndWait(
        fixture: ComponentFixture<CommunityAdminSettingsComponent>,
        harness: CommunityAdminSettingsHarness,
        term: string,
      ) {
        await harness.setScannerSearch(term);
        await vi.advanceTimersByTimeAsync(300);
        fixture.detectChanges();
        await fixture.whenStable();
      }

      it('renders no search panel when the term is empty', async () => {
        const {harness} = await setup();
        expect(await harness.hasScannerSearchResultsPanel()).toBe(false);
      });

      it('renders results from the search query for a non-email term', async () => {
        const {fixture, harness} = await setup({
          searchResultsData: [
            {
              _id: 'user-1' as Id<'users'>,
              userId: 'user-1' as Id<'users'>,
              organizerId: FAKE_ORG_ID,
              displayName: 'Ada Lovelace',
              email: 'ada@example.com',
            },
          ],
        });

        await searchAndWait(fixture, harness, 'ada');

        expect(await harness.hasScannerSearchResultsPanel()).toBe(true);
        expect(await harness.getScannerSearchResultCount()).toBe(1);
        const text = await harness.getScannerSearchResultText(0);
        expect(text).toContain('Ada Lovelace');
        expect(text).toContain('ada@example.com');
      });

      it('add-by-row calls communities.scanners.grant with the row userId and clears search', async () => {
        const {fixture, harness, convexMock} = await setup({
          searchResultsData: [
            {
              _id: 'user-1' as Id<'users'>,
              userId: 'user-1' as Id<'users'>,
              organizerId: FAKE_ORG_ID,
              displayName: 'Ada Lovelace',
              email: 'ada@example.com',
            },
          ],
        });

        await searchAndWait(fixture, harness, 'ada');
        await harness.clickScannerSearchResult(0);
        await fixture.whenStable();

        expect(convexMock.mutation).toHaveBeenCalledWith(
          api.communities.scanners.grant,
          {
            userId: 'user-1',
            organizerId: FAKE_ORG_ID,
          },
        );
        expect(fixture.componentInstance.scanner.search()).toBe('');
      });

      it('disables a result row and labels it "admin" when the user is already an admin', async () => {
        const {fixture, harness} = await setup({
          adminData: [
            {
              _id: 'admin-1' as Id<'users'>,
              userId: 'user-1' as Id<'users'>,
              organizerId: FAKE_ORG_ID,
              displayName: 'Ada Lovelace',
              email: 'ada@example.com',
            },
          ],
          searchResultsData: [
            {
              _id: 'user-1' as Id<'users'>,
              userId: 'user-1' as Id<'users'>,
              organizerId: FAKE_ORG_ID,
              displayName: 'Ada Lovelace',
              email: 'ada@example.com',
            },
          ],
        });

        await searchAndWait(fixture, harness, 'ada');

        expect(await harness.isScannerResultDisabled(0)).toBe(true);
        const text = await harness.getScannerSearchResultText(0);
        expect(text).toContain('admin');
      });

      it('disables a result row and labels it "added" when the user is already door staff', async () => {
        const {fixture, harness} = await setup({
          scannerData: [
            {
              _id: 'scanner-1' as Id<'users'>,
              userId: 'user-1' as Id<'users'>,
              organizerId: FAKE_ORG_ID,
              displayName: 'Ada Lovelace',
              email: 'ada@example.com',
            },
          ],
          searchResultsData: [
            {
              _id: 'user-1' as Id<'users'>,
              userId: 'user-1' as Id<'users'>,
              organizerId: FAKE_ORG_ID,
              displayName: 'Ada Lovelace',
              email: 'ada@example.com',
            },
          ],
        });

        await searchAndWait(fixture, harness, 'ada');

        expect(await harness.isScannerResultDisabled(0)).toBe(true);
        const text = await harness.getScannerSearchResultText(0);
        expect(text).toContain('added');
      });

      it('shows an "add by exact email" fallback when the term contains @ and no members match', async () => {
        const {fixture, harness} = await setup({searchResultsData: []});

        await searchAndWait(fixture, harness, 'nobody@example.com');

        expect(await harness.hasScannerEmailFallback()).toBe(true);
        expect(await harness.hasScannerSearchEmptyState()).toBe(false);
      });

      it('email fallback calls findByExactEmailForAdmin then grant', async () => {
        const {fixture, harness, convexMock} = await setup({
          searchResultsData: [],
        });

        convexMock.client.query.mockResolvedValue({
          _id: 'scanner-existing' as Id<'users'>,
          email: 'scanner@example.com',
        });

        await searchAndWait(fixture, harness, 'scanner@example.com');
        await harness.clickScannerEmailFallback();
        await fixture.whenStable();

        expect(convexMock.client.query).toHaveBeenCalledWith(
          api.users.profile.findByExactEmailForAdmin,
          expect.objectContaining({
            email: 'scanner@example.com',
            organizerId: FAKE_ORG_ID,
          }),
        );
        expect(convexMock.mutation).toHaveBeenCalledWith(
          api.communities.scanners.grant,
          {
            userId: 'scanner-existing',
            organizerId: FAKE_ORG_ID,
          },
        );
      });

      it('email fallback surfaces the unknown-email error and keeps the search term', async () => {
        const {fixture, harness, convexMock} = await setup({
          searchResultsData: [],
        });
        const toastSpy = vi.spyOn(toast, 'error').mockImplementation(() => '');

        convexMock.client.query.mockResolvedValue(null);

        await searchAndWait(fixture, harness, 'missing@example.com');
        await harness.clickScannerEmailFallback();
        await fixture.whenStable();

        expect(convexMock.mutation).not.toHaveBeenCalled();
        expect(toastSpy).toHaveBeenCalledWith(
          expect.stringMatching(/no braket account/i),
        );
        expect(fixture.componentInstance.scanner.search()).toBe(
          'missing@example.com',
        );
        toastSpy.mockRestore();
      });

      it('shows a "no members match" empty state for a non-email term with no results', async () => {
        const {fixture, harness} = await setup({searchResultsData: []});

        await searchAndWait(fixture, harness, 'nobody');

        expect(await harness.hasScannerSearchEmptyState()).toBe(true);
        expect(await harness.hasScannerSearchCapped()).toBe(false);
        expect(await harness.hasScannerEmailFallback()).toBe(false);
      });

      it('shows a truncation warning instead of "no members match" when search was cut short', async () => {
        const {fixture, harness} = await setup({
          searchResultsData: [],
          searchCapped: true,
        });

        await searchAndWait(fixture, harness, 'sam');

        expect(await harness.hasScannerSearchEmptyState()).toBe(false);
        expect(await harness.hasScannerSearchCapped()).toBe(true);
        expect(await harness.getScannerSearchCappedText()).toMatch(
          /fuller name or exact email/i,
        );
      });

      it('shows both matching rows and the truncation warning when searchCapped is true with results', async () => {
        const {fixture, harness} = await setup({
          searchResultsData: [
            {
              _id: 'user-sam' as Id<'users'>,
              userId: 'user-sam' as Id<'users'>,
              organizerId: FAKE_ORG_ID,
              displayName: 'Sam One',
              email: 'sam1@example.com',
            },
          ],
          searchCapped: true,
        });

        await searchAndWait(fixture, harness, 'sam');

        expect(await harness.getScannerSearchResultCount()).toBe(1);
        expect(await harness.hasScannerSearchCapped()).toBe(true);
        expect(await harness.hasScannerSearchEmptyState()).toBe(false);
      });

      // ---------------------------------------------------------------------
      // Stale-results guard (wrong-user grant defense)
      // ---------------------------------------------------------------------

      const aliceRow = {
        _id: 'user-alice' as Id<'users'>,
        userId: 'user-alice' as Id<'users'>,
        organizerId: FAKE_ORG_ID,
        displayName: 'Alice',
        email: 'alice@example.com',
      };

      it('does not render stale rows or grant the wrong user during the in-flight window', async () => {
        const {fixture, harness, convexMock, resolveSearch} = await setup({
          deferSearch: true,
        });

        // Search "alice" and resolve it — Alice's row is current. The
        // detectChanges/whenStable after advancing the debounce lets the
        // injectQueries effect re-run and register the subscription for "alice".
        await harness.setScannerSearch('alice');
        await vi.advanceTimersByTimeAsync(300);
        fixture.detectChanges();
        await fixture.whenStable();
        expect(resolveSearch('alice', [aliceRow])).toBe(true);
        fixture.detectChanges();
        await fixture.whenStable();

        expect(await harness.getScannerSearchResultCount()).toBe(1);
        expect(await harness.getScannerSearchResultText(0)).toContain('Alice');

        // Edit to "bob" and fire the debounced query for "bob" — but DO NOT
        // resolve it. `injectQueries` preserves the scannerSearch key's prior
        // `results()` entry during the refetch.
        await harness.setScannerSearch('bob');
        await vi.advanceTimersByTimeAsync(300);
        fixture.detectChanges();
        await fixture.whenStable();

        // (a) Alice's row must NOT be rendered as a grantable/current result;
        // the neutral loading state shows instead of the stale row.
        expect(await harness.getScannerSearchResultCount()).toBe(0);
        expect(await harness.hasScannerSearchLoading()).toBe(true);
        expect(await harness.hasScannerSearchEmptyState()).toBe(false);
        expect(await harness.hasScannerEmailFallback()).toBe(false);

        // (b) The grant path for Alice is a hard no-op — the mutation is never
        // called with Alice's userId even though her data is still in .data().
        await fixture.componentInstance.grantScannerByRow(aliceRow);
        await fixture.whenStable();

        const grantedAlice = (
          convexMock.mutation.mock.calls as unknown[][]
        ).some((args) => {
          const callArgs = args[1] as Record<string, unknown> | undefined;
          return callArgs?.['userId'] === 'user-alice';
        });
        expect(grantedAlice).toBe(false);
      });

      it('grants once results for the new term resolve (in-flight → current)', async () => {
        const {fixture, harness, convexMock, resolveSearch} = await setup({
          deferSearch: true,
        });
        const bobRow = {
          _id: 'user-bob' as Id<'users'>,
          userId: 'user-bob' as Id<'users'>,
          organizerId: FAKE_ORG_ID,
          displayName: 'Bob',
          email: 'bob@example.com',
        };

        await harness.setScannerSearch('alice');
        await vi.advanceTimersByTimeAsync(300);
        fixture.detectChanges();
        await fixture.whenStable();
        expect(resolveSearch('alice', [aliceRow])).toBe(true);
        fixture.detectChanges();
        await fixture.whenStable();

        await harness.setScannerSearch('bob');
        await vi.advanceTimersByTimeAsync(300);
        fixture.detectChanges();
        await fixture.whenStable();
        // Now resolve "bob" — results become current for the visible term.
        expect(resolveSearch('bob', [bobRow])).toBe(true);
        fixture.detectChanges();
        await fixture.whenStable();

        expect(await harness.getScannerSearchResultCount()).toBe(1);
        expect(await harness.getScannerSearchResultText(0)).toContain('Bob');

        await harness.clickScannerSearchResult(0);
        await fixture.whenStable();

        expect(convexMock.mutation).toHaveBeenCalledWith(
          api.communities.scanners.grant,
          {userId: 'user-bob', organizerId: FAKE_ORG_ID},
        );
      });

      it('does not grant a row fetched for a different community after switching', async () => {
        const OTHER_ORG_ID = 'org-other' as Id<'organizers'>;
        const {fixture, harness, ctxMock, convexMock, resolveSearch} =
          await setup({deferSearch: true});

        // Resolve results for the initially-selected community (FAKE_ORG_ID).
        await harness.setScannerSearch('alice');
        await vi.advanceTimersByTimeAsync(300);
        fixture.detectChanges();
        await fixture.whenStable();
        expect(resolveSearch('alice', [aliceRow], FAKE_ORG_ID)).toBe(true);
        fixture.detectChanges();
        await fixture.whenStable();
        expect(await harness.getScannerSearchResultCount()).toBe(1);

        // Switch the selected community to a different organizer. The rows on
        // screen were fetched for FAKE_ORG_ID and must no longer be grantable.
        ctxMock.selectedCommunityId.set(OTHER_ORG_ID);
        fixture.detectChanges();
        await fixture.whenStable();

        expect(await harness.getScannerSearchResultCount()).toBe(0);

        await fixture.componentInstance.grantScannerByRow(aliceRow);
        await fixture.whenStable();

        const grantedAlice = (
          convexMock.mutation.mock.calls as unknown[][]
        ).some((args) => {
          const callArgs = args[1] as Record<string, unknown> | undefined;
          return callArgs?.['userId'] === 'user-alice';
        });
        expect(grantedAlice).toBe(false);
      });
    });
  });

  // -----------------------------------------------------------------------
  // Notifications section
  // -----------------------------------------------------------------------

  describe('Notifications section', () => {
    it('defaults notifMode to off when no preference exists', async () => {
      const {harness} = await setup({notifPrefData: null});
      expect(await harness.getSelectedNotifMode()).toBe('off');
    });

    it('syncs mode from loaded preference', async () => {
      const {harness} = await setup({
        notifPrefData: {mode: 'all', digestHour: 9},
      });
      expect(await harness.getSelectedNotifMode()).toBe('all');
    });

    it('shows digest hour select only in Daily digest mode', async () => {
      const {harness} = await setup();
      // Mode is off until a preference is saved
      expect(await harness.hasDigestHourSelect()).toBe(false);
      await harness.selectNotifMode('digest');
      expect(await harness.hasDigestHourSelect()).toBe(true);
      await harness.selectNotifMode('all');
      expect(await harness.hasDigestHourSelect()).toBe(false);
    });

    it('calls setMyNotificationPreference on save', async () => {
      const {harness, convexMock} = await setup();
      await harness.selectNotifMode('all');
      await harness.clickSaveNotifications();

      expect(convexMock.mutation).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          organizerId: FAKE_ORG_ID,
          mode: 'all',
        }),
        expect.anything(),
      );
    });

    it('includes digestHour when mode is digest', async () => {
      const {harness, convexMock} = await setup();
      await harness.selectNotifMode('digest');
      await harness.clickSaveNotifications();

      expect(convexMock.mutation).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          organizerId: FAKE_ORG_ID,
          mode: 'digest',
          digestHour: expect.any(Number) as number,
        }),
        expect.anything(),
      );
    });

    it('does not include digestHour when mode is off', async () => {
      const {harness, convexMock} = await setup();
      await harness.selectNotifMode('off');
      await harness.clickSaveNotifications();

      const callArgs = convexMock.mutation.mock.calls[0]?.[1] as Record<
        string,
        unknown
      >;
      expect(callArgs).not.toHaveProperty('digestHour');
    });
  });

  describe('BRA-297 & BRA-422: published toggle gated on vetting questions and payment readiness', () => {
    it('shows publish-blocked warning and published button disabled when no vetting questions', async () => {
      const {harness} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          vettingQuestions: [],
          organizerPaymentReady: true,
          status: 'draft',
        },
      });

      expect(await harness.isPublishBlockedWarningVisible()).toBe(true);
      expect(await harness.isPublishButtonDisabled()).toBe(true);
    });

    it('blocks publishing a draft when payment setup is incomplete even with vetting questions', async () => {
      const {fixture, harness, convexMock} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          vettingQuestions: [
            {id: 'q1', question: 'Why?', type: 'text', required: true},
          ],
          organizerPaymentReady: false,
          status: 'draft',
        },
      });

      expect(await harness.isPublishBlockedWarningVisible()).toBe(false);
      expect(await harness.isPublishPaymentBlockedWarningVisible()).toBe(true);
      expect(await harness.isPublishButtonDisabled()).toBe(true);

      // Even if status is forced to published, saveProfile refuses to submit without payment readiness
      fixture.componentInstance.profileModel.update((m) => ({
        ...m,
        status: 'published',
      }));
      await fixture.componentInstance.saveProfile();
      expect(convexMock.mutation).not.toHaveBeenCalled();
    });

    it('keeps publish disabled until the first vetting question is saved, avoiding a deadlock', async () => {
      const {fixture, harness, convexMock} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          vettingQuestions: [],
          organizerPaymentReady: true,
          status: 'draft',
        },
      });

      await harness.clickAddQuestion();
      await harness.setQuestionText(0, 'Why do you want to join?');
      await fixture.whenStable();

      // Unsaved question must not unlock Published (which would disable Save Questions)
      expect(await harness.isPublishBlockedWarningVisible()).toBe(true);
      expect(await harness.isPublishButtonDisabled()).toBe(true);
      expect(await harness.isSaveVettingDisabled()).toBe(false);

      await harness.clickSaveVetting();
      await fixture.whenStable();

      const lastCall = convexMock.mutation.mock.calls.at(-1);
      expect(lastCall).toBeDefined();
      expect(
        getFunctionName(lastCall?.[0] as Parameters<typeof getFunctionName>[0]),
      ).toBe(getFunctionName(api.communities.profile.update));
      expect(lastCall?.[1]).toEqual(
        expect.objectContaining({
          id: FAKE_ORG_ID,
          vettingQuestions: [
            expect.objectContaining({question: 'Why do you want to join?'}),
          ],
        }),
      );
      expect(await harness.isPublishBlockedWarningVisible()).toBe(false);
      expect(await harness.isPublishButtonDisabled()).toBe(false);
    });

    it('enables published button when vetting questions and payment readiness are both satisfied', async () => {
      const {harness} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          vettingQuestions: [
            {id: 'q1', question: 'Why?', type: 'text', required: true},
          ],
          organizerPaymentReady: true,
          status: 'draft',
        },
      });

      expect(await harness.isPublishBlockedWarningVisible()).toBe(false);
      expect(await harness.isPublishPaymentBlockedWarningVisible()).toBe(false);
      expect(await harness.isPublishButtonDisabled()).toBe(false);
    });

    it('save button stays disabled even when dirty if status is published with no vetting questions', async () => {
      const {fixture, harness} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          vettingQuestions: [],
          status: 'published',
        },
      });

      await harness.setProfileName('Updated Community');
      await fixture.whenStable();

      expect(await harness.isSaveProfileDisabled()).toBe(true);
    });
  });

  describe('Platform Organizer toggle (root admin)', () => {
    it('hides the platform organizer toggle for non-root admins', async () => {
      const {harness} = await setup({userRole: 'community_admin'});
      expect(await harness.isPlatformOrganizerSectionVisible()).toBe(false);
    });

    function setupPlatformDraft() {
      return setup({
        userRole: 'root_admin',
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Platform Community',
          vettingQuestions: [
            {id: 'q1', question: 'Why?', type: 'text', required: true},
          ],
          status: 'draft',
          organizerPaymentReady: false,
          isPlatformOrganizer: false,
        },
      });
    }

    it('ignores a pending payout change after switching communities', async () => {
      const {fixture, ctxMock, convexMock, refreshOrganizerQuery, harness} =
        await setupPlatformDraft();
      const save = createDeferred<void>();
      convexMock.mutation.mockReturnValueOnce(save.promise);
      const request = fixture.componentInstance.togglePlatformOrganizer();
      const next = 'org-second' as Id<'organizers'>;
      ctxMock.selectedCommunityId.set(next);
      await fixture.whenStable();
      refreshOrganizerQuery({
        _id: next,
        name: 'Second Community',
        vettingQuestions: [
          {id: 'q2', question: 'Why?', type: 'text', required: true},
        ],
        status: 'draft',
        organizerPaymentReady: false,
        isPlatformOrganizer: false,
      });
      await fixture.whenStable();
      save.resolve();
      await request;
      expect(await harness.isPlatformOrganizerEnabled()).toBe(false);
      expect(await harness.isPublishButtonDisabled()).toBe(true);
    });

    it('ignores repeated payout requests and allows retry after a failed save', async () => {
      const {fixture, harness, convexMock} = await setupPlatformDraft();
      const save = createDeferred<void>();
      convexMock.mutation.mockReturnValueOnce(save.promise);

      expect(await harness.isPlatformOrganizerSectionVisible()).toBe(true);
      expect(await harness.isPublishButtonDisabled()).toBe(true);

      await harness.clickPlatformOrganizerToggle();
      expect(await harness.isPlatformOrganizerToggleDisabled()).toBe(true);
      expect(await harness.isPlatformOrganizerEnabled()).toBe(false);
      expect(fixture.componentInstance.organizerPaymentReady()).toBe(false);
      await fixture.componentInstance.togglePlatformOrganizer();
      expect(convexMock.mutation).toHaveBeenCalledTimes(1);

      save.reject(new Error('Save failed'));
      await expect
        .poll(() => harness.getPlatformOrganizerErrorText())
        .toBeTruthy();
      expect(await harness.isPlatformOrganizerToggleDisabled()).toBe(false);
      expect(await harness.isPlatformOrganizerEnabled()).toBe(false);

      await harness.clickPlatformOrganizerToggle();
      await fixture.whenStable();
      expect(await harness.isPlatformOrganizerEnabled()).toBe(true);
      expect(await harness.isPlatformOrganizerBadgeVisible()).toBe(true);
      expect(await harness.getPlatformOrganizerErrorText()).toBeNull();
    });

    it('allows publishing with platform payouts until they are disabled on a draft', async () => {
      const {fixture, harness, convexMock} = await setupPlatformDraft();
      await harness.clickPlatformOrganizerToggle();
      expect(await harness.isPublishButtonDisabled()).toBe(false);

      await harness.clickProfileStatusPublished();
      await fixture.whenStable();
      await harness.clickSaveProfile();
      await fixture.whenStable();
      expect(convexMock.mutation).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          id: FAKE_ORG_ID,
          status: 'published',
        }),
      );
      expect(
        getFunctionName(
          convexMock.mutation.mock.calls.at(-1)?.[0] as Parameters<
            typeof getFunctionName
          >[0],
        ),
      ).toBe(getFunctionName(api.communities.profile.update));

      // Turning it back off on a draft recomputes payment readiness and blocks publish again
      await harness.setStatusDraft();
      await fixture.whenStable();
      await harness.clickSaveProfile();
      await fixture.whenStable();
      await harness.clickPlatformOrganizerToggle();
      await fixture.whenStable();
      expect(await harness.isPlatformOrganizerEnabled()).toBe(false);
      expect(await harness.isPublishButtonDisabled()).toBe(true);
    });
  });

  describe('unavailable organizer state and ConvexError toast formatting', () => {
    it('renders settings-unavailable instead of an editable form when getAdmin returns null', async () => {
      const {harness} = await setup({organizerData: null});

      expect(await harness.hasSettingsUnavailable()).toBe(true);
      expect(await harness.getSettingsUnavailableText()).toContain(
        'SETTINGS UNAVAILABLE',
      );
      expect(await harness.hasProfileSection()).toBe(false);
      expect(await harness.hasPaymentsSection()).toBe(false);
      expect(await harness.hasVettingSection()).toBe(false);
      expect(await harness.hasTeamSection()).toBe(false);
    });

    it('renders settings-load-error when getAdmin fails on initial load', async () => {
      const {harness} = await setup({failOrganizerQuery: true});

      expect(await harness.hasSettingsLoadError()).toBe(true);
      expect(await harness.hasSettingsUnavailable()).toBe(false);
      expect(await harness.hasProfileSection()).toBe(false);
    });

    it('hides stale previous-community form when switching communities and the new getAdmin query errors', async () => {
      const {fixture, harness, ctxMock, setFailNextOrganizerQuery} =
        await setup();

      expect(await harness.hasProfileSection()).toBe(true);
      expect(await harness.getProfileName()).toBe('Test Community');

      // Switch to community B whose getAdmin query fails; must NOT render A's form.
      setFailNextOrganizerQuery(true);
      ctxMock.selectedCommunityId.set('org-second' as Id<'organizers'>);
      await fixture.whenStable();

      expect(await harness.hasSettingsLoadError()).toBe(true);
      expect(await harness.hasProfileSection()).toBe(false);
    });

    it('surfaces structured ConvexError data.message instead of redacted Server Error in saveProfile toast', async () => {
      const {harness, convexMock} = await setup();
      const toastErrorSpy = vi.spyOn(toast, 'error');

      const prodConvexError = new ConvexError(
        '[CONVEX M(communities/profile:update)] [Request ID: abcdef1234567890] Server Error\n  Called by client',
      );
      Object.assign(prodConvexError, {
        data: {code: 'NOT_FOUND', message: 'Community not found'},
      });
      convexMock.mutation.mockRejectedValueOnce(prodConvexError);

      await harness.setProfileName('Updated Name');
      await harness.clickSaveProfile();

      expect(toastErrorSpy).toHaveBeenCalledWith('Community not found');
    });

    it('treats cross-community transition as loading before injectQueries flips status to pending', async () => {
      const {fixture, harness, ctxMock} = await setup();
      expect(await harness.hasProfileSection()).toBe(true);

      // Mutate selectedCommunityId before injectQueries's effect runs:
      // status is still 'success' and results().organizer still holds FAKE_ORG_ID.
      ctxMock.selectedCommunityId.set('org-second' as Id<'organizers'>);

      expect(fixture.componentInstance.organizer()).toBeNull();
      expect(fixture.componentInstance.isLoading()).toBe(true);
    });

    it('clears isDirty when organizer becomes null or query errors so navigation is not blocked', async () => {
      const {fixture, harness, refreshOrganizerQuery, emitOrganizerQueryError} =
        await setup();

      await harness.setProfileName('Unsaved Edit');
      expect(fixture.componentInstance.isDirty()).toBe(true);

      refreshOrganizerQuery(null);
      await fixture.whenStable();
      expect(fixture.componentInstance.organizer()).toBeNull();
      expect(fixture.componentInstance.isDirty()).toBe(false);

      // Restore organizer, re-dirty, then trigger query error.
      refreshOrganizerQuery({
        _id: FAKE_ORG_ID,
        name: 'Test Community',
        email: 'test@example.com',
        vettingQuestions: [],
      });
      await fixture.whenStable();
      await harness.setProfileName('Another Edit');
      expect(fixture.componentInstance.isDirty()).toBe(true);

      emitOrganizerQueryError(new Error('network lost'));
      await fixture.whenStable();
      expect(fixture.componentInstance.organizerLoadError()).toBe(true);
      expect(fixture.componentInstance.isDirty()).toBe(false);
    });

    it('clears pending logo replacement and removal when switching to another community', async () => {
      const orgBId = 'org-second' as Id<'organizers'>;
      const {fixture, ctxMock, refreshOrganizerQuery} = await setup();
      const comp = fixture.componentInstance;

      // Stage a pending logo replacement on community A.
      const fakeFile = new File(['png-bytes'], 'org-a-logo.png', {
        type: 'image/png',
      });
      comp.logoFile.set(fakeFile);
      comp.logoFileName.set('org-a-logo.png');
      expect(comp.logoFile()).toBe(fakeFile);

      // Community context switches/falls back to community B.
      ctxMock.selectedCommunityId.set(orgBId);
      await fixture.whenStable();
      refreshOrganizerQuery({
        _id: orgBId,
        name: 'Second Community',
        email: 'second@example.com',
        vettingQuestions: [],
      });
      await fixture.whenStable();

      expect(comp.logoFile()).toBeNull();
      expect(comp.logoFileName()).toBe('');
      expect(comp.isLogoRemoved()).toBe(false);

      // Now stage a pending logo removal on community B, then switch back to community A.
      comp.removeLogo();
      expect(comp.isLogoRemoved()).toBe(true);

      ctxMock.selectedCommunityId.set(FAKE_ORG_ID);
      await fixture.whenStable();
      refreshOrganizerQuery({
        _id: FAKE_ORG_ID,
        name: 'Test Community',
        email: 'test@example.com',
        vettingQuestions: [],
      });
      await fixture.whenStable();

      expect(comp.isLogoRemoved()).toBe(false);
      expect(comp.logoFile()).toBeNull();
    });

    it('treats skipped status with a selected community ID as loading until re-subscribed', () => {
      expect(isOrganizerQueryLoading('skipped', FAKE_ORG_ID, undefined)).toBe(
        true,
      );
      expect(isOrganizerQueryLoading('skipped', null, undefined)).toBe(false);
    });

    it('disables logo upload and remove controls while a profile save is in flight', async () => {
      const {fixture, harness} = await setup({
        organizerData: {
          _id: FAKE_ORG_ID,
          name: 'Test Community',
          email: 'test@example.com',
          logoUrl: 'https://cdn.example.com/logo.png',
          vettingQuestions: [],
        },
      });

      expect(await harness.isLogoUploadDisabled()).toBe(false);
      expect(await harness.isRemoveLogoDisabled()).toBe(false);

      fixture.componentInstance.isSaving.set(true);
      await fixture.whenStable();

      expect(await harness.isLogoUploadDisabled()).toBe(true);
      expect(await harness.isRemoveLogoDisabled()).toBe(true);
    });
  });
});
