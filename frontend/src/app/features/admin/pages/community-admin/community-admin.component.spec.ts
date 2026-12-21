import '../../../../../test-setup';
import {signal} from '@angular/core';
import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {
  ActivatedRoute,
  convertToParamMap,
  type ParamMap,
  provideRouter,
  Router,
} from '@angular/router';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {afterEach, describe, it, expect, vi} from 'vitest';
import {BehaviorSubject, of} from 'rxjs';
import {CommunityAdminComponent} from './community-admin.component';
import {CommunityAdminHarness} from './community-admin.harness';
import {AuthService} from '@/core/services/auth.service';
import {CONVEX} from 'convex-angular';
import {BraDialogService} from '@ui/components/composites/dialog/dialog.service';
import {BraAlertDialogService} from '@ui/components/composites/alert-dialog/alert-dialog.service';
import {CommunityContextService} from '@/features/admin/services/community-context.service';
import {CommunitiesService} from '@/core/services/communities.service';
import type {Id} from '@convex/_generated/dataModel';
import {type FunctionArgs, type FunctionReturnType} from 'convex/server';
import {
  createMockConvexClient,
  type MockConvexClient,
} from '@/testing/mock-types';
import {functionReferenceMatches} from '@/testing/convex-reference-matchers';
import {api} from '@convex/_generated/api';
import {toast} from 'ngx-sonner';
import {createDeferred} from '@/testing/deferred';
import {CommunityAdminSettingsHarness} from '../community-admin-settings/community-admin-settings.component.harness';
import {
  CONVEX_AUTH_FAILED,
  CONVEX_AUTH_READY,
} from '@/core/utils/convex-auth-ready';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Emit a Convex subscription result asynchronously (next microtask), mirroring
// the real ConvexReactClient / ConvexTestingClient, which never invoke the
// onUpdate callback synchronously from within onUpdate(). injectQueries()
// registers each key's subscription *after* calling convex.onUpdate(...), and
// its staleness guard drops any emission that arrives before registration
// completes. A synchronous emit would therefore be silently discarded. Every
// initial mock emission below must go through this so injectQueries() observes
// it. `await fixture.whenStable()` flushes the microtask.
function emitAsync(fn: () => void): void {
  queueMicrotask(fn);
}

function makeCommunityContextMock(options: {
  isLoading?: boolean;
  isLoaded?: boolean;
  hasError?: boolean;
  selectedId?: Id<'organizers'> | null;
  selectedName?: string | null;
  hasMultiple?: boolean;
  communities?: Id<'organizers'>[];
  isAdminOverride?: boolean;
  resolvedSlugs?: Record<string, string>;
}) {
  return {
    isLoading: vi.fn(() => options.isLoading ?? false),
    isLoaded: vi.fn(() => options.isLoaded ?? !(options.isLoading ?? false)),
    hasError: vi.fn(() => options.hasError ?? false),
    authFailed: signal(false),
    adminUserId: signal('admin-1'),
    selectedCommunityId: vi.fn(() => options.selectedId ?? null),
    selectedCommunityName: vi.fn(() => options.selectedName ?? null),
    hasMultipleCommunities: vi.fn(() => options.hasMultiple ?? false),
    communities: vi.fn(() => options.communities ?? []),
    isAdminOverride: vi.fn(() => options.isAdminOverride ?? false),
    selectCommunity: vi.fn(),
    setAdminOverrideCommunity: vi.fn(),
    clearAdminOverride: vi.fn(),
    setResolvedNames: vi.fn(),
    setResolvedSlugs: vi.fn(),
    resolvedNameFor: vi.fn((_id: unknown) => null),
    resolvedSlugFor: vi.fn((id: string) => options.resolvedSlugs?.[id] ?? null),
  };
}

const FAKE_ORG_ID = 'org-abc' as Id<'organizers'>;
type MagicLinksList = FunctionReturnType<
  typeof api.communities.invite_links.listMyLinks
>;
type MagicLinkListItem = MagicLinksList[number];
type PastMagicLinksList = FunctionReturnType<
  typeof api.communities.invite_links.listPastMyLinks
>;
type CreateMagicLinkArgs = FunctionArgs<
  typeof api.communities.invite_links.create
>;
type UpdateMagicLinkStatusArgs = FunctionArgs<
  typeof api.communities.invite_links.updateStatus
>;

interface MagicLinksQueryController {
  active: MagicLinksList;
  past: PastMagicLinksList;
  activeSubscribers: ((links: MagicLinksList) => void)[];
  pastSubscribers: ((links: PastMagicLinksList) => void)[];
  setActive(links: MagicLinksList): void;
  setPast(links: PastMagicLinksList): void;
}

function createMagicLinksQueryController(
  active: MagicLinksList = [],
  past: PastMagicLinksList = [],
): MagicLinksQueryController {
  return {
    active,
    past,
    activeSubscribers: [],
    pastSubscribers: [],
    setActive(links) {
      this.active = links;
      for (const subscriber of this.activeSubscribers) {
        subscriber(links);
      }
    },
    setPast(links) {
      this.past = links;
      for (const subscriber of this.pastSubscribers) {
        subscriber(links);
      }
    },
  };
}

function makeMagicLink(
  overrides: Partial<MagicLinkListItem> = {},
): MagicLinkListItem {
  const tokenPrefix = overrides.tokenPrefix ?? 'qa-negat';
  return {
    _id: ('link-' + tokenPrefix) as Id<'magic_links'>,
    _creationTime: 1_714_000_000_000,
    tokenPrefix,
    label: 'QA Negative Redemption',
    status: 'active',
    redemptionCount: 0,
    ...overrides,
  };
}

function createActivatedRouteMock(
  queryParams: Record<string, string | null>,
  routeParams: Record<string, string | null> = {},
  queryParamMap$?: BehaviorSubject<ParamMap>,
  routeParamMap$?: BehaviorSubject<ParamMap>,
) {
  return {
    queryParamMap: queryParamMap$ ?? of(convertToParamMap(queryParams)),
    paramMap: routeParamMap$ ?? of(convertToParamMap(routeParams)),
    snapshot: {
      queryParamMap: {
        get: (key: string) => queryParams[key] ?? null,
      },
      paramMap: {
        get: (key: string) => routeParams[key] ?? null,
      },
    },
  };
}

async function setup(options: {
  tab?: string;
  isLoading?: boolean;
  hasError?: boolean;
  resolvedSlugs?: Record<string, string>;
  selectedId?: Id<'organizers'> | null;
  selectedName?: string | null;
  communitySlug?: string | null;
  communityLogo?: string | null;
  hasMultiple?: boolean;
  communities?: Id<'organizers'>[];
  isAdminOverride?: boolean;
  isMemberOf?: boolean;
  userRole?: string;
  queryParams?: Record<string, string | null>;
  routeParams?: Record<string, string | null>;
  queryParamMap$?: BehaviorSubject<ParamMap>;
  routeParamMap$?: BehaviorSubject<ParamMap>;
  getAdminBySlugOrId?: ReturnType<typeof vi.fn>;
  communityBySlug?: {
    _id: Id<'organizers'>;
    name: string;
    slug?: string | null;
  } | null;
  magicLinksController?: MagicLinksQueryController;
  failLinks?: boolean;
  failLinksPast?: boolean;
  routerUrl?: string;
  spyOnNavigate?: boolean;
}) {
  const ctxMock = makeCommunityContextMock({
    isLoading: options.isLoading ?? false,
    hasError: options.hasError ?? false,
    resolvedSlugs: options.resolvedSlugs,
    selectedId:
      options.selectedId !== undefined ? options.selectedId : FAKE_ORG_ID,
    selectedName:
      options.selectedName !== undefined
        ? options.selectedName
        : 'Test Community',
    isAdminOverride: options.isAdminOverride ?? false,
    hasMultiple: options.hasMultiple ?? false,
    communities: options.communities ?? [FAKE_ORG_ID],
  });

  const authMock = {
    userRole: vi.fn(() => options.userRole ?? 'community_admin'),
    logout: vi.fn(),
    sessionUserId: signal('user-1'),
    currentUser: vi.fn(() => ({_id: 'user-1' as Id<'users'>})),
  };

  // Convex client mock: used by injectConvexQuery inside CommunityAdminComponent
  // (magic-links query) and child components that are not stubbed in these tests.
  const convexMock: MockConvexClient = createMockConvexClient();
  const onUpdate = vi
    .fn()
    .mockImplementation(
      (
        _query: unknown,
        args: unknown,
        onData: (data: unknown) => void,
        onError?: (err: Error) => void,
      ) => {
        if (
          options.isMemberOf !== undefined &&
          functionReferenceMatches(_query, api.communities.admins.isMemberOf)
        ) {
          emitAsync(() => onData(options.isMemberOf));
          return () => void 0;
        }

        if (
          functionReferenceMatches(
            _query,
            api.communities.invite_links.listMyLinks,
          )
        ) {
          if (options.failLinks) {
            emitAsync(() => onError?.(new Error('active links boom')));
            return () => void 0;
          }
          const controller = options.magicLinksController;
          if (controller) {
            const subscriber = onData as (links: MagicLinksList) => void;
            controller.activeSubscribers.push(subscriber);
            emitAsync(() => subscriber(controller.active));
            return () => {
              controller.activeSubscribers =
                controller.activeSubscribers.filter((cb) => cb !== subscriber);
            };
          }
          emitAsync(() => onData([]));
          return () => void 0;
        }

        if (
          functionReferenceMatches(
            _query,
            api.communities.invite_links.listPastMyLinks,
          )
        ) {
          if (options.failLinksPast) {
            emitAsync(() => onError?.(new Error('past links boom')));
            return () => void 0;
          }
          const controller = options.magicLinksController;
          if (controller) {
            const subscriber = onData as (links: PastMagicLinksList) => void;
            controller.pastSubscribers.push(subscriber);
            emitAsync(() => subscriber(controller.past));
            return () => {
              controller.pastSubscribers = controller.pastSubscribers.filter(
                (cb) => cb !== subscriber,
              );
            };
          }
          emitAsync(() => onData([]));
          return () => void 0;
        }

        const looksLikeCommunitiesGetArgs =
          typeof args === 'object' &&
          args !== null &&
          'id' in args &&
          !('organizerId' in args);
        if (looksLikeCommunitiesGetArgs && options.communityLogo) {
          emitAsync(() =>
            onData({
              _id: FAKE_ORG_ID,
              name: options.selectedName ?? 'Test Community',
              logoUrl: options.communityLogo,
              slug: options.communitySlug ?? null,
              status: 'published',
            }),
          );
          return () => void 0;
        }
        if (looksLikeCommunitiesGetArgs) {
          emitAsync(() =>
            onData({
              _id: options.selectedId ?? FAKE_ORG_ID,
              name: options.selectedName ?? 'Test Community',
              logoUrl: null,
              slug: options.communitySlug ?? null,
              status: 'published',
            }),
          );
          return () => void 0;
        }

        const looksLikeMagicLinksArgs =
          typeof args === 'object' &&
          args !== null &&
          Object.keys(args).length === 0;
        if (looksLikeMagicLinksArgs) {
          emitAsync(() => onData([]));
          return () => void 0;
        }

        emitAsync(() => onData(undefined));
        return () => void 0;
      },
    );
  const onPaginatedUpdate = vi
    .fn()
    .mockImplementation(
      (
        _query: unknown,
        _args: unknown,
        _opts: unknown,
        onData: (data: {
          results: unknown[];
          status: string;
          loadMore: () => boolean;
        }) => void,
      ) => {
        onData({results: [], status: 'Exhausted', loadMore: () => false});
        return () => void 0;
      },
    );
  convexMock.client.onUpdate = onUpdate;
  convexMock.onUpdate = onUpdate;
  convexMock.client.onPaginatedUpdate_experimental = onPaginatedUpdate;
  convexMock.onPaginatedUpdate_experimental = onPaginatedUpdate;
  convexMock.mutation = vi.fn().mockResolvedValue({
    url: 'https://example.com/magic/token123',
    token: 'token123',
  });
  convexMock.client.mutation = convexMock.mutation;

  const dialogMock = {
    create: vi.fn(),
  };

  const communitiesServiceMock = {
    get: vi.fn().mockResolvedValue({name: 'Test Community'}),
    getAdminBySlugOrId:
      options.getAdminBySlugOrId ??
      vi.fn().mockResolvedValue(options.communityBySlug ?? null),
  };

  const activatedRouteMock = createActivatedRouteMock(
    options.queryParams ?? {},
    options.routeParams ?? {},
    options.queryParamMap$,
    options.routeParamMap$,
  );

  await TestBed.configureTestingModule({
    imports: [CommunityAdminComponent],
    providers: [
      provideRouter([{path: '**', children: []}]),
      {provide: AuthService, useValue: authMock},
      {provide: CONVEX, useValue: convexMock},
      {provide: BraDialogService, useValue: dialogMock},
      // CommunityContextService is provided at component level — override it here
      {provide: CommunityContextService, useValue: ctxMock},
      {provide: CommunitiesService, useValue: communitiesServiceMock},
      {provide: ActivatedRoute, useValue: activatedRouteMock},
    ],
  }).compileComponents();

  const router = TestBed.inject(Router);
  const navigateSpy = options.spyOnNavigate
    ? vi.spyOn(router, 'navigate').mockResolvedValue(true)
    : null;

  if (options.routerUrl) {
    await router.navigateByUrl(options.routerUrl);
  }

  const fixture: ComponentFixture<CommunityAdminComponent> =
    TestBed.createComponent(CommunityAdminComponent);

  if (options.tab !== undefined) {
    fixture.componentRef.setInput('tab', options.tab);
  }

  await fixture.whenStable();

  const harness = await TestbedHarnessEnvironment.harnessForFixture(
    fixture,
    CommunityAdminHarness,
  );

  return {
    fixture,
    harness,
    ctxMock,
    authMock,
    convexMock,
    communitiesServiceMock,
    activatedRouteMock,
    navigateSpy,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('CommunityAdminComponent', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // -------------------------------------------------------------------------
  // Tab definitions
  // -------------------------------------------------------------------------

  describe('tabs', () => {
    it('renders all seven tabs in the shell', async () => {
      const {harness} = await setup({tab: 'pending'});
      const labels = await harness.getTabLabels();

      expect(labels).toContain('Pending Apps');
      expect(labels).toContain('App History');
      expect(labels).toContain('Members');
      expect(labels).toContain('Events');
      expect(labels).toContain('Magic Links');
      expect(labels).toContain('Settings');
      expect(labels).toContain('Audit Log');
    });

    it('defaults to pending tab when no tab input is provided', async () => {
      const {fixture} = await setup({});
      expect(fixture.componentInstance.activeTab()).toBe('pending');
    });

    it('falls back to pending tab when an invalid tab value is provided', async () => {
      const {fixture} = await setup({tab: 'nonexistent'});

      expect(fixture.componentInstance.activeTab()).toBe('pending');
    });

    it('uses the live route tab param when component input binding is stale', async () => {
      const {fixture} = await setup({
        tab: 'pending',
        routeParams: {tab: 'history'},
      });

      expect(fixture.componentInstance.activeTab()).toBe('history');
    });

    it('keeps the mobile section selector aligned with live route params', async () => {
      const routeParamMap$ = new BehaviorSubject(
        convertToParamMap({tab: 'events'}),
      );
      const {fixture, harness} = await setup({
        tab: 'pending',
        routeParamMap$,
      });

      expect(await harness.getSelectedMobileSectionValue()).toBe('events');

      routeParamMap$.next(convertToParamMap({tab: 'settings'}));
      await fixture.whenStable();

      expect(await harness.getSelectedMobileSectionValue()).toBe('settings');
    });
  });

  // -------------------------------------------------------------------------
  // Community selector
  // -------------------------------------------------------------------------

  describe('community selector', () => {
    it('renders the community selector component when the user has multiple communities', async () => {
      const {harness} = await setup({tab: 'pending', hasMultiple: true});
      expect(await harness.hasCommunitySelector()).toBe(true);
    });
  });

  describe('community query param', () => {
    it('loads the community matching the community slug query param via admin-scoped resolver', async () => {
      const selectedCommunity = {
        _id: 'org-selected' as Id<'organizers'>,
        name: 'Lot 45',
        slug: 'lot-45',
      };
      const {communitiesServiceMock, ctxMock} = await setup({
        queryParams: {community: 'lot-45'},
        communityBySlug: selectedCommunity,
        communities: [selectedCommunity._id],
      });

      expect(communitiesServiceMock.getAdminBySlugOrId).toHaveBeenCalledWith(
        'lot-45',
      );
      expect(ctxMock.selectCommunity).toHaveBeenCalledWith(
        selectedCommunity._id,
      );
    });

    it('shows unresolved error card without calling selectCommunity when getAdminBySlugOrId returns null (unauthorized or missing)', async () => {
      const {ctxMock, harness} = await setup({
        queryParams: {community: 'old-org'},
        communityBySlug: null,
        userRole: 'community_admin',
        communities: [FAKE_ORG_ID],
        selectedId: FAKE_ORG_ID,
      });

      expect(ctxMock.selectCommunity).not.toHaveBeenCalled();
      const errorText = await harness.getUnresolvedCommunityError();
      expect(errorText).not.toBeNull();
      expect(errorText).toContain('old-org');
    });

    it('skips redundant lookup and skeleton when ?community already matches the active selection slug', async () => {
      const queryParamMap$ = new BehaviorSubject(convertToParamMap({}));
      const lookupDeferred = createDeferred<{
        _id: Id<'organizers'>;
        name: string;
        slug: string;
      } | null>();
      const getAdminBySlugOrId = vi.fn(() => lookupDeferred.promise);

      const {fixture, harness} = await setup({
        queryParamMap$,
        getAdminBySlugOrId,
        selectedId: FAKE_ORG_ID,
        resolvedSlugs: {[FAKE_ORG_ID]: 'lot-45'},
      });

      queryParamMap$.next(convertToParamMap({community: 'lot-45'}));
      await fixture.whenStable();

      expect(getAdminBySlugOrId).not.toHaveBeenCalled();
      expect(await harness.hasLoadingState()).toBe(false);
    });

    it('shows load-error card instead of no-community empty state when getMyAdminContext fails', async () => {
      const {harness} = await setup({
        hasError: true,
        selectedId: null,
        communities: [],
      });

      expect(await harness.getCommunitiesLoadError()).toContain(
        'UNABLE TO LOAD COMMUNITIES',
      );
      expect(await harness.hasEmptyState()).toBe(false);
    });

    it('ignores stale community query results after the URL changes', async () => {
      const queryParamMap$ = new BehaviorSubject(convertToParamMap({}));
      const staleLookup = createDeferred<{
        _id: Id<'organizers'>;
        name: string;
        slug: string;
      } | null>();
      const currentLookup = createDeferred<{
        _id: Id<'organizers'>;
        name: string;
        slug: string;
      } | null>();
      const getAdminBySlugOrId = vi.fn((slugOrId: string) => {
        if (slugOrId === 'lot-45') return staleLookup.promise;
        if (slugOrId === 'second-room') return currentLookup.promise;
        return Promise.resolve(null);
      });

      const {ctxMock, fixture} = await setup({
        queryParamMap$,
        getAdminBySlugOrId,
        communities: [
          'org-stale' as Id<'organizers'>,
          'org-current' as Id<'organizers'>,
        ],
      });

      queryParamMap$.next(convertToParamMap({community: 'lot-45'}));
      await fixture.whenStable();

      queryParamMap$.next(convertToParamMap({community: 'second-room'}));
      await fixture.whenStable();

      expect(getAdminBySlugOrId).toHaveBeenCalledWith('lot-45');
      expect(getAdminBySlugOrId).toHaveBeenCalledWith('second-room');

      staleLookup.resolve({
        _id: 'org-stale' as Id<'organizers'>,
        name: 'Lot 45',
        slug: 'lot-45',
      });
      await fixture.whenStable();

      expect(ctxMock.selectCommunity).not.toHaveBeenCalledWith('org-stale');

      currentLookup.resolve({
        _id: 'org-current' as Id<'organizers'>,
        name: 'Second Room',
        slug: 'second-room',
      });
      await fixture.whenStable();

      expect(ctxMock.selectCommunity).toHaveBeenCalledWith('org-current');
    });

    it('ignores stale community query results after the URL query is cleared', async () => {
      const queryParamMap$ = new BehaviorSubject(convertToParamMap({}));
      const staleLookup = createDeferred<{
        _id: Id<'organizers'>;
        name: string;
        slug: string;
      } | null>();
      const getAdminBySlugOrId = vi.fn((slugOrId: string) => {
        if (slugOrId === 'lot-45') return staleLookup.promise;
        return Promise.resolve(null);
      });

      const {ctxMock, fixture, harness} = await setup({
        queryParamMap$,
        getAdminBySlugOrId,
      });

      queryParamMap$.next(convertToParamMap({community: 'lot-45'}));
      await fixture.whenStable();

      queryParamMap$.next(convertToParamMap({}));
      await fixture.whenStable();

      expect(getAdminBySlugOrId).toHaveBeenCalledWith('lot-45');
      expect(await harness.getUnresolvedCommunityError()).toBeNull();

      staleLookup.resolve({
        _id: 'org-stale' as Id<'organizers'>,
        name: 'Lot 45',
        slug: 'lot-45',
      });
      await fixture.whenStable();

      expect(ctxMock.selectCommunity).not.toHaveBeenCalledWith('org-stale');
    });

    it('keeps community query params on shell tab links', async () => {
      const {fixture} = await setup({
        queryParams: {community: 'lot-45'},
        communitySlug: 'lot-45',
        communityBySlug: {
          _id: 'org-selected' as Id<'organizers'>,
          name: 'Lot 45',
          slug: 'lot-45',
        },
        communities: ['org-selected' as Id<'organizers'>],
        tab: 'settings',
        routerUrl: '/community-admin/settings?community=lot-45',
      });

      // With the beforeTabChange guard active, routerLink is null so hrefs
      // are not rendered on tab links. Verify the tabQueryParams computed
      // produces the correct value — the shell passes it to router.navigate().
      expect(fixture.componentInstance.tabQueryParams()).toEqual({
        community: 'lot-45',
      });
    });

    it('tabQueryParams includes community param even when selected community is not in user communities (override mode)', async () => {
      const {fixture} = await setup({
        communitySlug: 'lot-45',
        selectedId: FAKE_ORG_ID,
        isAdminOverride: true,
      });
      expect(fixture.componentInstance.tabQueryParams()).toEqual({
        community: 'lot-45',
      });
    });

    it('tabQueryParams falls back to selectedCommunityId when communityDoc has no slug', async () => {
      const {fixture} = await setup({
        communitySlug: null,
        selectedId: FAKE_ORG_ID,
      });
      expect(fixture.componentInstance.tabQueryParams()).toEqual({
        community: FAKE_ORG_ID,
      });
    });

    it('tabQueryParams is null when selectedCommunityId is null', async () => {
      const {fixture} = await setup({selectedId: null});
      expect(fixture.componentInstance.tabQueryParams()).toBeNull();
    });

    it('shows unresolved-community error card and preserves URL when slug does not resolve', async () => {
      // BRA-406: invalid slug now shows an error card instead of silently clearing the URL
      const {harness, navigateSpy} = await setup({
        queryParams: {community: 'missing-community'},
        communityBySlug: null,
        selectedId: null,
        spyOnNavigate: true,
      });

      const errorText = await harness.getUnresolvedCommunityError();
      expect(errorText).not.toBeNull();
      expect(errorText).toContain('missing-community');
      const headerText = await harness.getCustomHeaderText();
      expect(headerText).toContain('Community not found');
      expect(headerText).not.toContain('Test Community');
      // URL must NOT be cleared until the user explicitly picks a community
      expect(navigateSpy).not.toHaveBeenCalled();
    });
  });

  describe('community identity header', () => {
    it('renders the community logo as a native lazy-loaded image so user-uploaded logos with arbitrary aspect ratios do not trigger NG02952 warnings', async () => {
      const {harness} = await setup({
        selectedName: 'Lot 45',
        communityLogo: 'https://example.com/lot45-logo.png',
      });

      expect(await harness.hasCommunityLogo()).toBe(true);
      expect(await harness.communityLogoLazyLoads()).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // Loading state
  // -------------------------------------------------------------------------

  describe('loading state', () => {
    it('shows loading skeletons while community context is resolving', async () => {
      const {harness} = await setup({isLoading: true, selectedId: null});
      expect(await harness.hasSkeletons()).toBe(true);
    });

    it('does not show the empty-state message while loading', async () => {
      const {harness} = await setup({isLoading: true, selectedId: null});
      expect(await harness.hasEmptyState()).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // Empty / no community state
  // -------------------------------------------------------------------------

  describe('no community assigned', () => {
    it('shows empty state when selectedCommunityId is null and not loading', async () => {
      const {harness} = await setup({isLoading: false, selectedId: null});
      expect(await harness.getEmptyStateText()).toBe('NO COMMUNITY ASSIGNED');
    });

    it('does not render tab content when no community is assigned', async () => {
      const {harness} = await setup({
        isLoading: false,
        selectedId: null,
        tab: 'pending',
      });
      expect(await harness.hasApplicationsTable()).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // Members tab
  // -------------------------------------------------------------------------

  describe('members tab', () => {
    it('renders the members table', async () => {
      const {harness} = await setup({tab: 'members'});
      expect(await harness.hasMembersTable()).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // Events tab
  // -------------------------------------------------------------------------

  describe('events tab', () => {
    it('renders the events table', async () => {
      const {harness} = await setup({tab: 'events'});
      expect(await harness.hasEventsTable()).toBe(true);
    });

    it('passes the selected community id to the events table query', async () => {
      const selectedId = 'org-selected' as Id<'organizers'>;
      const {convexMock} = await setup({tab: 'events', selectedId});

      expect(
        convexMock.client.onUpdate.mock.calls.some(
          ([queryRef, args]) =>
            functionReferenceMatches(
              queryRef,
              api.events.management.adminList,
            ) &&
            JSON.stringify(args) === JSON.stringify({organizerId: selectedId}),
        ),
      ).toBe(true);
    });

    it('does not render the events table on non-events tabs', async () => {
      const {harness} = await setup({tab: 'pending'});
      expect(await harness.hasEventsTable()).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // Magic-links tab
  // -------------------------------------------------------------------------

  describe('magic-links tab', () => {
    it('renders magic-links content (no other tables)', async () => {
      const {harness} = await setup({tab: 'magic-links'});
      // Sub-component tables should NOT appear on this tab
      expect(await harness.hasApplicationsTable()).toBe(false);
      expect(await harness.hasMembersTable()).toBe(false);
      expect(await harness.hasEventsTable()).toBe(false);
    });

    it('shows the magic links info card', async () => {
      const {harness} = await setup({tab: 'magic-links'});
      expect(await harness.hasMagicLinksInfo()).toBe(true);
      const text = await harness.getMagicLinksInfoText();
      expect(text).toContain('A shortcut past the application process');
    });

    it('uses level-two headings for mobile magic-link cards', async () => {
      const link = makeMagicLink({
        _id: 'link-heading' as Id<'magic_links'>,
        label: 'Heading Check',
      });
      const controller = createMagicLinksQueryController([link]);
      const {harness} = await setup({
        tab: 'magic-links',
        magicLinksController: controller,
      });

      expect(await harness.getMagicLinkMobileHeadingTags()).toEqual(['H2']);
    });

    it('scopes magic link queries to the selected community', async () => {
      const selectedId = 'org-selected' as Id<'organizers'>;
      const {convexMock} = await setup({
        tab: 'magic-links',
        selectedId,
      });

      expect(
        convexMock.client.onUpdate.mock.calls.some(
          ([queryRef, args]) =>
            functionReferenceMatches(
              queryRef,
              api.communities.invite_links.listMyLinks,
            ) &&
            JSON.stringify(args) === JSON.stringify({organizerId: selectedId}),
        ),
      ).toBe(true);
      expect(
        convexMock.client.onUpdate.mock.calls.some(
          ([queryRef, args]) =>
            functionReferenceMatches(
              queryRef,
              api.communities.invite_links.listPastMyLinks,
            ) &&
            JSON.stringify(args) === JSON.stringify({organizerId: selectedId}),
        ),
      ).toBe(true);
    });

    it('shows the CREATE LINK button when there are magic links', async () => {
      const {convexMock} = await setup({tab: 'magic-links'});

      // Override the mock to return a link
      convexMock.client.onUpdate.mockImplementation(
        (
          _query: unknown,
          _args: unknown,
          onData: (data: unknown[]) => void,
        ) => {
          emitAsync(() =>
            onData([
              {
                _id: 'link-1',
                _creationTime: Date.now(),
                tokenPrefix: 'abc123de',
                status: 'active',
                redemptionCount: 0,
                label: 'Test Link',
              },
            ]),
          );
          return () => void 0;
        },
      );

      const newFixture = TestBed.createComponent(CommunityAdminComponent);
      newFixture.componentRef.setInput('tab', 'magic-links');
      await newFixture.whenStable();

      const newHarness = await TestbedHarnessEnvironment.harnessForFixture(
        newFixture,
        CommunityAdminHarness,
      );
      expect(await newHarness.hasCreateLinkButton()).toBe(true);
    });

    it('shows the CREATE LINK button when only past magic links exist', async () => {
      const pastLink = {
        ...makeMagicLink({
          _id: 'link-past-only' as Id<'magic_links'>,
          tokenPrefix: 'pastonly',
          label: 'Past Only',
        }),
        deletedAt: Date.now(),
      } satisfies PastMagicLinksList[number];
      const controller = createMagicLinksQueryController([], [pastLink]);
      const {fixture, harness} = await setup({
        tab: 'magic-links',
        magicLinksController: controller,
      });

      expect(await harness.hasCreateLinkButton()).toBe(true);

      await harness.clickCreateLinkButton();
      await fixture.whenStable();

      expect(await harness.hasCreateDialog()).toBe(true);
    });

    it('keeps the CREATE LINK button visible on the past magic-links filter', async () => {
      const activeLink = makeMagicLink({
        _id: 'link-active-with-past' as Id<'magic_links'>,
        tokenPrefix: 'active01',
        label: 'Active Link',
      });
      const pastLink = {
        ...makeMagicLink({
          _id: 'link-past-filter' as Id<'magic_links'>,
          tokenPrefix: 'pastflt',
          label: 'Past Filter',
        }),
        deletedAt: Date.now(),
      } satisfies PastMagicLinksList[number];
      const controller = createMagicLinksQueryController(
        [activeLink],
        [pastLink],
      );
      const {fixture, harness} = await setup({
        tab: 'magic-links',
        magicLinksController: controller,
      });

      await harness.setMagicLinksFilter('past');
      await fixture.whenStable();

      expect(await harness.hasCreateLinkButton()).toBe(true);
    });

    it('opens the create dialog from the no-link empty-state CTA', async () => {
      const {fixture, harness} = await setup({tab: 'magic-links'});

      expect(await harness.hasMagicLinksEmptyState()).toBe(true);

      await harness.clickEmptyCreateLinkButton();
      await fixture.whenStable();

      expect(await harness.hasCreateDialog()).toBe(true);
    });

    it('sets aria-label on all magic-link action buttons', async () => {
      const {convexMock} = await setup({tab: 'magic-links'});

      convexMock.client.onUpdate.mockImplementation(
        (
          _query: unknown,
          _args: unknown,
          onData: (data: unknown[]) => void,
        ) => {
          emitAsync(() =>
            onData([
              {
                _id: 'link-1',
                _creationTime: Date.now(),
                tokenPrefix: 'abc123de',
                status: 'active',
                redemptionCount: 0,
                label: 'VIP Access',
              },
            ]),
          );
          return () => void 0;
        },
      );

      const newFixture = TestBed.createComponent(CommunityAdminComponent);
      newFixture.componentRef.setInput('tab', 'magic-links');
      await newFixture.whenStable();

      const newHarness = await TestbedHarnessEnvironment.harnessForFixture(
        newFixture,
        CommunityAdminHarness,
      );
      const ariaLabels = await newHarness.getMagicLinkActionAriaLabels();

      // Every action button should have an aria-label
      expect(ariaLabels.length).toBeGreaterThan(0);
      for (const label of ariaLabels) {
        expect(label).toBeTruthy();
        expect(label).toContain('VIP Access');
      }
    });

    it('shows only the stored token prefix for persisted magic links', async () => {
      const link = makeMagicLink({
        _id: 'link-copy' as Id<'magic_links'>,
        tokenPrefix: 'copy-tok',
        label: 'VIP Access',
        status: 'active',
      });
      const controller = createMagicLinksQueryController([link]);
      const {fixture, harness} = await setup({
        tab: 'magic-links',
        magicLinksController: controller,
      });
      const writeTextSpy = vi.fn().mockResolvedValue(undefined);
      Object.assign(navigator, {clipboard: {writeText: writeTextSpy}});

      const prefixes = await harness.getMagicLinkTokenPrefixes();
      await fixture.whenStable();

      expect(writeTextSpy).not.toHaveBeenCalled();
      expect(prefixes).toContain('copy-tok');
      expect(await harness.getMagicLinkActionAriaLabels()).not.toContain(
        'Copy link VIP Access',
      );
      expect(await harness.getMagicLinkCopyUnavailableNotes()).toContain(
        'Full link only available right after creation.',
      );
    });

    it('wraps the create dialog content in a CDK focus trap', async () => {
      const {convexMock} = await setup({tab: 'magic-links'});

      convexMock.client.onUpdate.mockImplementation(
        (
          _query: unknown,
          _args: unknown,
          onData: (data: unknown[]) => void,
        ) => {
          emitAsync(() =>
            onData([
              {
                _id: 'link-1',
                _creationTime: Date.now(),
                tokenPrefix: 'abc123de',
                status: 'active',
                redemptionCount: 0,
                label: 'Test Link',
              },
            ]),
          );
          return () => void 0;
        },
      );

      const newFixture = TestBed.createComponent(CommunityAdminComponent);
      newFixture.componentRef.setInput('tab', 'magic-links');
      await newFixture.whenStable();

      // Open the dialog
      newFixture.componentInstance.openCreateDialog();
      await newFixture.whenStable();

      const newHarness = await TestbedHarnessEnvironment.harnessForFixture(
        newFixture,
        CommunityAdminHarness,
      );
      expect(await newHarness.hasCreateDialog()).toBe(true);
      expect(await newHarness.hasDialogFocusTrap()).toBe(true);
    });

    it('closes the create dialog on Escape key', async () => {
      const {convexMock} = await setup({tab: 'magic-links'});

      convexMock.client.onUpdate.mockImplementation(
        (
          _query: unknown,
          _args: unknown,
          onData: (data: unknown[]) => void,
        ) => {
          emitAsync(() =>
            onData([
              {
                _id: 'link-1',
                _creationTime: Date.now(),
                tokenPrefix: 'abc123de',
                status: 'active',
                redemptionCount: 0,
                label: 'Test Link',
              },
            ]),
          );
          return () => void 0;
        },
      );

      const newFixture = TestBed.createComponent(CommunityAdminComponent);
      newFixture.componentRef.setInput('tab', 'magic-links');
      await newFixture.whenStable();

      // Open the dialog
      newFixture.componentInstance.openCreateDialog();
      await newFixture.whenStable();

      const newHarness = await TestbedHarnessEnvironment.harnessForFixture(
        newFixture,
        CommunityAdminHarness,
      );
      expect(await newHarness.hasCreateDialog()).toBe(true);

      // Press Escape via the harness
      await newHarness.sendEscapeToDialog();
      await newFixture.whenStable();

      expect(await newHarness.hasCreateDialog()).toBe(false);
    });

    it('keeps the create-dialog backdrop non-focusable and hidden from assistive tech', async () => {
      const {convexMock} = await setup({tab: 'magic-links'});

      convexMock.client.onUpdate.mockImplementation(
        (
          _query: unknown,
          _args: unknown,
          onData: (data: unknown[]) => void,
        ) => {
          emitAsync(() => onData([]));
          return () => void 0;
        },
      );

      const newFixture = TestBed.createComponent(CommunityAdminComponent);
      newFixture.componentRef.setInput('tab', 'magic-links');
      await newFixture.whenStable();

      newFixture.componentInstance.openCreateDialog();
      await newFixture.whenStable();

      const newHarness = await TestbedHarnessEnvironment.harnessForFixture(
        newFixture,
        CommunityAdminHarness,
      );
      expect(await newHarness.hasCreateDialog()).toBe(true);
      // Decorative dismiss surface: out of the a11y tree and tab order.
      expect(await newHarness.getDialogBackdropAriaHidden()).toBe('true');
      expect(await newHarness.getDialogBackdropTabIndex()).toBeNull();

      // Pointer dismissal still works.
      await newHarness.clickDialogBackdrop();
      await newFixture.whenStable();
      expect(await newHarness.hasCreateDialog()).toBe(false);
    });

    it('falls back to token prefix in aria-label when link has no label', async () => {
      const {convexMock} = await setup({tab: 'magic-links'});

      convexMock.client.onUpdate.mockImplementation(
        (
          _query: unknown,
          _args: unknown,
          onData: (data: unknown[]) => void,
        ) => {
          emitAsync(() =>
            onData([
              {
                _id: 'link-2',
                _creationTime: Date.now(),
                tokenPrefix: 'xyz789gh',
                status: 'active',
                redemptionCount: 0,
              },
            ]),
          );
          return () => void 0;
        },
      );

      const newFixture = TestBed.createComponent(CommunityAdminComponent);
      newFixture.componentRef.setInput('tab', 'magic-links');
      await newFixture.whenStable();

      const newHarness = await TestbedHarnessEnvironment.harnessForFixture(
        newFixture,
        CommunityAdminHarness,
      );
      const ariaLabels = await newHarness.getMagicLinkActionAriaLabels();

      expect(ariaLabels.length).toBeGreaterThan(0);
      for (const label of ariaLabels) {
        expect(label).toBeTruthy();
        expect(label).toContain('xyz789gh');
      }
    });

    it('shows "Unlimited" in the redemption count cell for links without a cap', async () => {
      const {convexMock} = await setup({tab: 'magic-links'});

      convexMock.client.onUpdate.mockImplementation(
        (
          _query: unknown,
          _args: unknown,
          onData: (data: unknown[]) => void,
        ) => {
          emitAsync(() =>
            onData([
              {
                _id: 'link-3',
                _creationTime: Date.now(),
                tokenPrefix: 'unlimit',
                status: 'active',
                redemptionCount: 7,
                label: 'Unlimited Link',
                // no maxRedemptions field
              },
            ]),
          );
          return () => void 0;
        },
      );

      const newFixture = TestBed.createComponent(CommunityAdminComponent);
      newFixture.componentRef.setInput('tab', 'magic-links');
      await newFixture.whenStable();

      const newHarness = await TestbedHarnessEnvironment.harnessForFixture(
        newFixture,
        CommunityAdminHarness,
      );

      expect(await newHarness.hasUnlimitedCapDisplay()).toBe(true);
    });

    it('does not call the mutation and keeps dialog open when maxRedemptions is 0', async () => {
      const {fixture, convexMock} = await setup({tab: 'magic-links'});
      const errorSpy = vi
        .spyOn(toast, 'error')
        .mockImplementation(() => 'toast-id');

      fixture.componentInstance.isCreateDialogOpen.set(true);
      fixture.componentInstance.createFormMaxRedemptions.set('0');
      await fixture.whenStable();

      await fixture.componentInstance.createLink();

      expect(convexMock.mutation).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith(
        'Max redemptions must be at least 1',
      );
      expect(fixture.componentInstance.isCreateDialogOpen()).toBe(true);
      expect(fixture.componentInstance.isCreating()).toBe(false);
    });

    it('shows error feedback and keeps the create dialog open when create fails', async () => {
      const controller = createMagicLinksQueryController();
      const {fixture, harness, convexMock} = await setup({
        tab: 'magic-links',
        magicLinksController: controller,
      });
      const errorSpy = vi
        .spyOn(toast, 'error')
        .mockImplementation(() => 'toast-id');
      convexMock.mutation.mockRejectedValue(new Error('Create failed'));

      await harness.clickEmptyCreateLinkButton();
      await fixture.whenStable();
      fixture.componentInstance.createFormLabel.set('Broken Link');
      fixture.componentInstance.createFormMaxRedemptions.set('1');

      await fixture.componentInstance.createLink();
      await fixture.whenStable();

      expect(errorSpy).toHaveBeenCalledWith('Create failed');
      expect(fixture.componentInstance.isCreateDialogOpen()).toBe(true);
      expect(fixture.componentInstance.isCreating()).toBe(false);
      expect(await harness.getActiveMagicLinkCount()).toBe(0);
    });

    it('creates, pauses, and deletes a magic link through confirmed lifecycle actions', async () => {
      const controller = createMagicLinksQueryController();
      const {fixture, harness, convexMock} = await setup({
        tab: 'magic-links',
        magicLinksController: controller,
      });
      const alertDialogService = TestBed.inject(BraAlertDialogService);
      const confirmSpy = vi
        .spyOn(alertDialogService, 'confirm')
        .mockImplementation((config) => {
          config.zOnOk?.(undefined);
          return {} as ReturnType<BraAlertDialogService['confirm']>;
        });
      const successSpy = vi
        .spyOn(toast, 'success')
        .mockImplementation(() => 'toast-id');
      const writeTextSpy = vi.fn().mockResolvedValue(undefined);
      Object.assign(navigator, {clipboard: {writeText: writeTextSpy}});

      convexMock.mutation.mockImplementation(
        (mutationRef: unknown, args: unknown) => {
          if (
            functionReferenceMatches(
              mutationRef,
              api.communities.invite_links.create,
            )
          ) {
            const createArgs = args as CreateMagicLinkArgs;
            const created = makeMagicLink({
              _id: 'link-created' as Id<'magic_links'>,
              tokenPrefix: 'created-',
              label: createArgs.label,
              maxRedemptions: createArgs.maxRedemptions,
              status: 'active',
            });
            controller.setActive([created]);
            return {
              linkId: created._id,
              token: 'created-token',
              url: `${window.location.origin}/invite/created-token`,
            };
          }

          if (
            functionReferenceMatches(
              mutationRef,
              api.communities.invite_links.updateStatus,
            )
          ) {
            const updateArgs = args as UpdateMagicLinkStatusArgs;
            const target = controller.active.find(
              (link) => link._id === updateArgs.linkId,
            );
            if (!target) {
              throw new Error('Expected active magic link in test controller');
            }

            if (updateArgs.action === 'pause') {
              controller.setActive(
                controller.active.map((link) =>
                  link._id === updateArgs.linkId
                    ? {...link, status: 'paused'}
                    : link,
                ),
              );
              return {success: true};
            }

            const deletedAt = Date.now();
            controller.setActive(
              controller.active.filter(
                (link) => link._id !== updateArgs.linkId,
              ),
            );
            controller.setPast([
              ...controller.past,
              {...target, status: 'disabled', deletedAt},
            ]);
            return {success: true};
          }

          throw new Error('Unexpected mutation in magic-link lifecycle test');
        },
      );

      await harness.clickEmptyCreateLinkButton();
      await fixture.whenStable();
      expect(await harness.hasCreateDialog()).toBe(true);
      fixture.componentInstance.createFormLabel.set('QA Negative Redemption');
      fixture.componentInstance.createFormMaxRedemptions.set('1');
      await fixture.componentInstance.createLink();
      await fixture.whenStable();

      await expect.poll(() => harness.getActiveMagicLinkCount()).toBe(1);
      await expect
        .poll(async () => (await harness.getActiveMagicLinkRowTexts())[0] ?? '')
        .toContain('active');
      await expect
        .poll(async () => (await harness.getActiveMagicLinkRowTexts())[0] ?? '')
        .toContain('QA Negative Redemption');
      expect(successSpy).toHaveBeenCalledWith('Magic link created');
      expect(writeTextSpy).toHaveBeenCalledWith(
        `${window.location.origin}/invite/created-token`,
      );
      expect(await harness.getMagicLinkActionAriaLabels()).toContain(
        'Copy link QA Negative Redemption',
      );
      await harness.clickMagicLinkAction('Copy link QA Negative Redemption');
      expect(writeTextSpy).toHaveBeenCalledTimes(2);
      expect(await harness.getMagicLinkCopyStatus()).toBe(
        'Copied link for QA Negative Redemption',
      );

      await harness.clickMagicLinkAction('Pause link QA Negative Redemption');
      await expect
        .poll(async () => (await harness.getActiveMagicLinkRowTexts())[0] ?? '')
        .toContain('paused');
      expect(successSpy).toHaveBeenCalledWith('Link paused');
      expect(confirmSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          zTitle: 'Pause Link',
          zOkText: 'Pause Link',
          zMaskClosable: false,
        }),
      );

      await harness.clickMagicLinkAction('Delete link QA Negative Redemption');
      await expect.poll(() => harness.getActiveMagicLinkCount()).toBe(0);
      expect(successSpy).toHaveBeenCalledWith('Link deleted');
      await harness.setMagicLinksFilter('past');
      await fixture.whenStable();

      await expect.poll(() => harness.getPastMagicLinkCount()).toBe(1);
      expect((await harness.getPastMagicLinkLabels()).join('\n')).toContain(
        'QA Negative Redemption',
      );
      expect(confirmSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          zTitle: 'Delete Link',
          zOkText: 'Delete Link',
          zOkDestructive: true,
          zMaskClosable: false,
        }),
      );
      expect(convexMock.mutation).toHaveBeenCalledWith(
        api.communities.invite_links.updateStatus,
        {
          linkId: 'link-created',
          action: 'pause',
        },
      );
      expect(convexMock.mutation).toHaveBeenCalledWith(
        api.communities.invite_links.updateStatus,
        {
          linkId: 'link-created',
          action: 'delete',
        },
      );
    });

    it('resumes a paused magic link and shows success feedback', async () => {
      const pausedLink = makeMagicLink({
        _id: 'link-paused' as Id<'magic_links'>,
        tokenPrefix: 'paused-t',
        label: 'Paused Access',
        status: 'paused',
      });
      const controller = createMagicLinksQueryController([pausedLink]);
      const {fixture, harness, convexMock} = await setup({
        tab: 'magic-links',
        magicLinksController: controller,
      });
      const successSpy = vi
        .spyOn(toast, 'success')
        .mockImplementation(() => 'toast-id');

      convexMock.mutation.mockImplementation(
        (mutationRef: unknown, args: unknown) => {
          if (
            functionReferenceMatches(
              mutationRef,
              api.communities.invite_links.updateStatus,
            )
          ) {
            const updateArgs = args as UpdateMagicLinkStatusArgs;
            expect(updateArgs).toEqual({
              linkId: 'link-paused',
              action: 'resume',
            });
            controller.setActive(
              controller.active.map((link) =>
                link._id === updateArgs.linkId
                  ? {...link, status: 'active'}
                  : link,
              ),
            );
            return {success: true};
          }

          throw new Error('Unexpected mutation in magic-link resume test');
        },
      );

      await harness.clickMagicLinkAction('Resume link Paused Access');
      await fixture.whenStable();

      await expect
        .poll(async () => (await harness.getActiveMagicLinkRowTexts())[0] ?? '')
        .toContain('active');
      expect(successSpy).toHaveBeenCalledWith('Link resumed');
      expect(await harness.getMagicLinkActionAriaLabels()).toContain(
        'Pause link Paused Access',
      );
    });

    it('keeps a magic link in the active list when delete is canceled', async () => {
      const controller = createMagicLinksQueryController([
        makeMagicLink({
          _id: 'link-cancel-delete' as Id<'magic_links'>,
          tokenPrefix: 'cancel-d',
          label: 'Keep This Link',
          status: 'active',
        }),
      ]);
      const {fixture, harness, convexMock} = await setup({
        tab: 'magic-links',
        magicLinksController: controller,
      });
      const alertDialogService = TestBed.inject(BraAlertDialogService);
      const confirmSpy = vi
        .spyOn(alertDialogService, 'confirm')
        .mockImplementation(() => {
          return {} as ReturnType<BraAlertDialogService['confirm']>;
        });

      await harness.clickMagicLinkAction('Delete link Keep This Link');
      await fixture.whenStable();

      expect(confirmSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          zTitle: 'Delete Link',
          zOkText: 'Delete Link',
          zCancelText: 'Cancel',
          zOkDestructive: true,
          zMaskClosable: false,
        }),
      );
      expect(convexMock.mutation).not.toHaveBeenCalledWith(
        api.communities.invite_links.updateStatus,
        expect.objectContaining({
          linkId: 'link-cancel-delete',
          action: 'delete',
        }),
      );
      expect(await harness.getActiveMagicLinkCount()).toBe(1);
      expect((await harness.getActiveMagicLinkRowTexts()).join('\n')).toContain(
        'Keep This Link',
      );
    });

    it('shows error feedback when a magic-link lifecycle action fails', async () => {
      const controller = createMagicLinksQueryController([
        makeMagicLink({
          _id: 'link-failure' as Id<'magic_links'>,
          tokenPrefix: 'failure-',
          label: 'Failure Link',
          status: 'active',
        }),
      ]);
      const {fixture, harness, convexMock} = await setup({
        tab: 'magic-links',
        magicLinksController: controller,
      });
      const alertDialogService = TestBed.inject(BraAlertDialogService);
      vi.spyOn(alertDialogService, 'confirm').mockImplementation((config) => {
        config.zOnOk?.(undefined);
        return {} as ReturnType<BraAlertDialogService['confirm']>;
      });
      const errorSpy = vi
        .spyOn(toast, 'error')
        .mockImplementation(() => 'toast-id');
      convexMock.mutation.mockRejectedValue(new Error('Pause failed'));

      await harness.clickMagicLinkAction('Pause link Failure Link');
      await fixture.whenStable();

      expect(errorSpy).toHaveBeenCalledWith('Pause failed');
      expect((await harness.getActiveMagicLinkRowTexts()).join('\n')).toContain(
        'active',
      );
    });

    it('shows "Leave empty for unlimited" helper text in the create dialog', async () => {
      const {fixture} = await setup({tab: 'magic-links'});

      fixture.componentInstance.isCreateDialogOpen.set(true);
      await fixture.whenStable();

      const harness = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        CommunityAdminHarness,
      );
      expect(await harness.hasMaxRedemptionsHint()).toBe(true);
    });

    it('does not show "Unlimited" in the redemption cell for links with a maxRedemptions cap of 0', async () => {
      const {convexMock} = await setup({tab: 'magic-links'});

      convexMock.client.onUpdate.mockImplementation(
        (
          _query: unknown,
          _args: unknown,
          onData: (data: unknown[]) => void,
        ) => {
          emitAsync(() =>
            onData([
              {
                _id: 'link-4',
                _creationTime: Date.now(),
                tokenPrefix: 'zerocap',
                status: 'active',
                redemptionCount: 0,
                label: 'Zero Cap Link',
                maxRedemptions: 0,
              },
            ]),
          );
          return () => void 0;
        },
      );

      const newFixture = TestBed.createComponent(CommunityAdminComponent);
      newFixture.componentRef.setInput('tab', 'magic-links');
      await newFixture.whenStable();

      const newHarness = await TestbedHarnessEnvironment.harnessForFixture(
        newFixture,
        CommunityAdminHarness,
      );

      // A link with maxRedemptions: 0 (invalid DB state) should NOT show "Unlimited"
      expect(await newHarness.hasUnlimitedCapDisplay()).toBe(false);
    });

    it('routes the active magic-links query error to its own toast', async () => {
      const errorSpy = vi
        .spyOn(toast, 'error')
        .mockImplementation(() => 'toast-id');
      const {fixture} = await setup({tab: 'magic-links', failLinks: true});
      await fixture.whenStable();

      // Consolidated onError must map the 'links' key to the active-links copy,
      // not the past-links copy.
      expect(errorSpy).toHaveBeenCalledWith('Failed to load your magic links');
      expect(errorSpy).not.toHaveBeenCalledWith(
        'Failed to load past magic links',
      );
    });

    it('routes the past magic-links query error to its own toast', async () => {
      const errorSpy = vi
        .spyOn(toast, 'error')
        .mockImplementation(() => 'toast-id');
      const {fixture} = await setup({tab: 'magic-links', failLinksPast: true});
      await fixture.whenStable();

      expect(errorSpy).toHaveBeenCalledWith('Failed to load past magic links');
      expect(errorSpy).not.toHaveBeenCalledWith(
        'Failed to load your magic links',
      );
    });
  });

  // -------------------------------------------------------------------------
  // Audit log tab
  // -------------------------------------------------------------------------

  describe('audit-log tab', () => {
    it('should render AuditLogTableComponent when audit-log tab is active', async () => {
      const {harness} = await setup({tab: 'audit-log'});
      expect(await harness.hasAuditLogTable()).toBe(true);
    });

    it('does not render audit log table on other tabs', async () => {
      const {harness} = await setup({tab: 'pending'});
      expect(await harness.hasAuditLogTable()).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // Settings tab
  // -------------------------------------------------------------------------

  describe('settings tab', () => {
    it('renders the settings component when settings tab is active', async () => {
      const {harness} = await setup({tab: 'settings'});
      expect(await harness.hasSettingsComponent()).toBe(true);
    });

    it('does not render settings component on other tabs', async () => {
      const {harness} = await setup({tab: 'pending'});
      expect(await harness.hasSettingsComponent()).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // Admin override
  // -------------------------------------------------------------------------

  // -------------------------------------------------------------------------
  // Admin override
  // -------------------------------------------------------------------------

  describe('admin override', () => {
    it('isAdminOverride is false for non-admin users', async () => {
      const {fixture} = await setup({userRole: 'community_admin'});
      expect(fixture.componentInstance.isAdminOverride()).toBe(false);
    });

    it('isAdminOverride is false for admin users when isMemberOf data is not yet loaded', async () => {
      const {fixture} = await setup({userRole: 'root_admin'});
      // communityQueries.results().isMemberOf is undefined when not loaded, so isAdminOverride should be false
      expect(fixture.componentInstance.isAdminOverride()).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // Unsaved changes guard
  // -------------------------------------------------------------------------

  describe('unsaved changes guard', () => {
    it('isDirty returns false when not on settings tab', async () => {
      const {fixture} = await setup({tab: 'pending'});
      expect(fixture.componentInstance.isDirty()).toBe(false);
    });

    it('isDirty returns false when on settings tab with no changes', async () => {
      const {fixture} = await setup({tab: 'settings'});
      expect(fixture.componentInstance.isDirty()).toBe(false);
    });

    it('handleBeforeTabChange allows navigation when not dirty', async () => {
      const {fixture} = await setup({tab: 'pending'});
      const result = fixture.componentInstance.handleBeforeTabChange({
        id: 'members',
        label: 'Members',
        path: '/community-admin/members',
      });
      expect(result).toBe(true);
    });

    it('handleBeforeTabChange allows navigation when on settings tab but clean', async () => {
      const {fixture} = await setup({tab: 'settings'});
      const result = fixture.componentInstance.handleBeforeTabChange({
        id: 'members',
        label: 'Members',
        path: '/community-admin/members',
      });
      expect(result).toBe(true);
    });

    it('handleBeforeTabChange shows dialog and resolves true when user discards', async () => {
      const {fixture} = await setup({tab: 'settings'});
      const alertDialogService = TestBed.inject(BraAlertDialogService);
      const confirmSpy = vi
        .spyOn(alertDialogService, 'confirm')
        .mockImplementation((config) => {
          config.zOnOk?.(undefined);
          return {} as ReturnType<BraAlertDialogService['confirm']>;
        });

      vi.spyOn(fixture.componentInstance, 'isDirty').mockReturnValue(true);

      const result = fixture.componentInstance.handleBeforeTabChange({
        id: 'members',
        label: 'Members',
        path: '/community-admin/members',
      });
      expect(result).toBeInstanceOf(Promise);
      await expect(result).resolves.toBe(true);
      expect(confirmSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          zTitle: 'Unsaved Changes',
          zOkDestructive: true,
          zMaskClosable: false,
        }),
      );
    });

    it('handleBeforeTabChange shows dialog and resolves false when user keeps editing', async () => {
      const {fixture} = await setup({tab: 'settings'});
      const alertDialogService = TestBed.inject(BraAlertDialogService);
      vi.spyOn(alertDialogService, 'confirm').mockImplementation((config) => {
        config.zOnCancel?.(undefined);
        return {} as ReturnType<BraAlertDialogService['confirm']>;
      });

      vi.spyOn(fixture.componentInstance, 'isDirty').mockReturnValue(true);

      const result = fixture.componentInstance.handleBeforeTabChange({
        id: 'members',
        label: 'Members',
        path: '/community-admin/members',
      });
      await expect(result).resolves.toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // organizerId query param handling (BRA-296: no double navigation)
  // -------------------------------------------------------------------------

  describe('organizerId query param', () => {
    it('calls selectCommunity (via loadCommunityBySlugOrId) when organizerId is present in query params', async () => {
      const ctxMock = makeCommunityContextMock({
        selectedId: FAKE_ORG_ID,
        selectedName: 'Test Community',
      });
      ctxMock.selectCommunity = vi.fn();

      const authMock = {
        userRole: vi.fn(() => 'root_admin'),
        logout: vi.fn(),
        currentUser: vi.fn(() => ({_id: 'user-1' as Id<'users'>})),
      };

      const convexMock: MockConvexClient = createMockConvexClient();
      const onUpdate = vi
        .fn()
        .mockImplementation(
          (
            _query: unknown,
            _args: unknown,
            onData: (data: unknown[]) => void,
          ) => {
            onData([]);
            return () => void 0;
          },
        );
      const onPaginatedUpdate = vi
        .fn()
        .mockImplementation(
          (
            _query: unknown,
            _args: unknown,
            _opts: unknown,
            onData: (data: {
              results: unknown[];
              status: string;
              loadMore: () => boolean;
            }) => void,
          ) => {
            onData({results: [], status: 'Exhausted', loadMore: () => false});
            return () => void 0;
          },
        );
      convexMock.client.onUpdate = onUpdate;
      convexMock.onUpdate = onUpdate;
      convexMock.client.onPaginatedUpdate_experimental = onPaginatedUpdate;
      convexMock.onPaginatedUpdate_experimental = onPaginatedUpdate;

      const activatedRouteMock = {
        queryParamMap: of(convertToParamMap({organizerId: FAKE_ORG_ID})),
        paramMap: of(convertToParamMap({})),
        snapshot: {
          queryParamMap: {
            get: (key: string) => (key === 'organizerId' ? FAKE_ORG_ID : null),
          },
          paramMap: {
            get: () => null,
          },
        },
      };

      await TestBed.configureTestingModule({
        imports: [CommunityAdminComponent],
        providers: [
          provideRouter([{path: '**', children: []}]),
          {provide: AuthService, useValue: authMock},
          {provide: CONVEX, useValue: convexMock},
          {provide: BraDialogService, useValue: {create: vi.fn()}},
          {provide: CommunityContextService, useValue: ctxMock},
          {
            provide: CommunitiesService,
            useValue: {
              get: vi.fn().mockResolvedValue({name: 'Test Community'}),
              getAdminBySlugOrId: vi
                .fn()
                .mockResolvedValue({_id: FAKE_ORG_ID, name: 'Test Community'}),
            },
          },
          {provide: ActivatedRoute, useValue: activatedRouteMock},
        ],
      }).compileComponents();

      const fixture = TestBed.createComponent(CommunityAdminComponent);
      await fixture.whenStable();

      expect(ctxMock.selectCommunity).toHaveBeenCalledWith(FAKE_ORG_ID);
    });

    it('does not call router.navigate synchronously during construction when organizerId is present', async () => {
      const ctxMock = makeCommunityContextMock({
        selectedId: FAKE_ORG_ID,
        selectedName: 'Test Community',
      });

      const authMock = {
        userRole: vi.fn(() => 'root_admin'),
        logout: vi.fn(),
        currentUser: vi.fn(() => ({_id: 'user-1' as Id<'users'>})),
      };

      const convexMock: MockConvexClient = createMockConvexClient();
      const onUpdate = vi
        .fn()
        .mockImplementation(
          (
            _query: unknown,
            _args: unknown,
            onData: (data: unknown[]) => void,
          ) => {
            onData([]);
            return () => void 0;
          },
        );
      const onPaginatedUpdate = vi
        .fn()
        .mockImplementation(
          (
            _query: unknown,
            _args: unknown,
            _opts: unknown,
            onData: (data: {
              results: unknown[];
              status: string;
              loadMore: () => boolean;
            }) => void,
          ) => {
            onData({results: [], status: 'Exhausted', loadMore: () => false});
            return () => void 0;
          },
        );
      convexMock.client.onUpdate = onUpdate;
      convexMock.onUpdate = onUpdate;
      convexMock.client.onPaginatedUpdate_experimental = onPaginatedUpdate;
      convexMock.onPaginatedUpdate_experimental = onPaginatedUpdate;

      const activatedRouteMock = {
        queryParamMap: of(convertToParamMap({organizerId: FAKE_ORG_ID})),
        paramMap: of(convertToParamMap({})),
        snapshot: {
          queryParamMap: {
            get: (key: string) => (key === 'organizerId' ? FAKE_ORG_ID : null),
          },
          paramMap: {
            get: () => null,
          },
        },
      };

      await TestBed.configureTestingModule({
        imports: [CommunityAdminComponent],
        providers: [
          provideRouter([{path: '**', children: []}]),
          {provide: AuthService, useValue: authMock},
          {provide: CONVEX, useValue: convexMock},
          {provide: BraDialogService, useValue: {create: vi.fn()}},
          {provide: CommunityContextService, useValue: ctxMock},
          {
            provide: CommunitiesService,
            useValue: {
              get: vi.fn().mockResolvedValue({name: 'Test Community'}),
              getAdminBySlugOrId: vi
                .fn()
                .mockResolvedValue({_id: FAKE_ORG_ID, name: 'Test Community'}),
            },
          },
          {provide: ActivatedRoute, useValue: activatedRouteMock},
        ],
      }).compileComponents();

      const routerNavigateSpy = vi.spyOn(TestBed.inject(Router), 'navigate');

      // Create the component — if navigate were called synchronously in the
      // constructor it would fire before detectChanges().
      TestBed.createComponent(CommunityAdminComponent);

      // navigate must NOT have been called synchronously during construction.
      expect(routerNavigateSpy).not.toHaveBeenCalled();
    });
  });

  describe('BRA-406: unresolved ?community slug', () => {
    it('renders communities-load-error instead of community-not-found when getAdminBySlugOrId rejects', async () => {
      const queryParamMap$ = new BehaviorSubject(convertToParamMap({}));
      const {harness, fixture, communitiesServiceMock} = await setup({
        queryParamMap$,
        selectedId: null,
        spyOnNavigate: false,
      });
      communitiesServiceMock.getAdminBySlugOrId.mockRejectedValueOnce(
        new Error('Network offline'),
      );

      queryParamMap$.next(convertToParamMap({community: 'network-fail-slug'}));
      await fixture.whenStable();

      expect(await harness.getCommunitiesLoadError()).toContain(
        'UNABLE TO LOAD COMMUNITIES',
      );
      expect(await harness.getUnresolvedCommunityError()).toBeNull();
      expect(await harness.getCustomHeaderText()).toContain('Unable to load');
    });

    it('suppresses admin override banner and preserves ?community= in tab links while resolving and unresolved', async () => {
      const lookupDeferred = createDeferred<{
        _id: Id<'organizers'>;
        name: string;
        slug?: string | null;
      } | null>();
      const queryParamMap$ = new BehaviorSubject(convertToParamMap({}));
      const {harness, fixture} = await setup({
        queryParamMap$,
        selectedId: FAKE_ORG_ID,
        userRole: 'root_admin',
        isMemberOf: false,
        getAdminBySlugOrId: vi.fn(() => lookupDeferred.promise),
        spyOnNavigate: false,
      });

      await fixture.whenStable();

      // Active root-admin override banner is visible before an unresolved ?community= transition.
      expect(await harness.hasOverrideBanner()).toBe(true);

      // Start resolving ?community=revoked-slug: banner hides and tab links preserve pending param.
      queryParamMap$.next(convertToParamMap({community: 'revoked-slug'}));
      await fixture.whenStable();

      expect(fixture.componentInstance.isResolvingCommunityParam()).toBe(true);
      expect(await harness.hasOverrideBanner()).toBe(false);
      expect(fixture.componentInstance.tabQueryParams()).toEqual({
        community: 'revoked-slug',
      });

      // Lookup settles null: unresolved error card renders, banner stays hidden, tab links retain unresolved param.
      lookupDeferred.resolve(null);
      await fixture.whenStable();

      expect(await harness.getUnresolvedCommunityError()).not.toBeNull();
      expect(await harness.hasOverrideBanner()).toBe(false);
      expect(fixture.componentInstance.tabQueryParams()).toEqual({
        community: 'revoked-slug',
      });
    });

    it('ignores stale settlement during an ABA ?community= param transition', async () => {
      const orgA = 'org-aba-a' as Id<'organizers'>;
      const orgB = 'org-aba-b' as Id<'organizers'>;
      let resolveFirstA!: (
        v: {_id: Id<'organizers'>; name: string} | null,
      ) => void;
      let resolveSecondA!: (
        v: {_id: Id<'organizers'>; name: string} | null,
      ) => void;
      let callCountA = 0;

      const queryParamMap$ = new BehaviorSubject(convertToParamMap({}));
      const getAdminBySlugOrId = vi.fn(
        (
          slugOrId: string,
        ): Promise<{_id: Id<'organizers'>; name: string} | null> => {
          if (slugOrId === 'slug-a') {
            callCountA += 1;
            return new Promise((resolve) => {
              if (callCountA === 1) resolveFirstA = resolve;
              else resolveSecondA = resolve;
            });
          }
          return Promise.resolve({_id: orgB, name: 'Org B'});
        },
      );
      const {fixture, ctxMock} = await setup({
        queryParamMap$,
        selectedId: orgB,
        communities: [orgA, orgB],
        getAdminBySlugOrId,
        spyOnNavigate: false,
      });

      // A (req #1 in flight) -> B -> A (req #2 in flight)
      queryParamMap$.next(convertToParamMap({community: 'slug-a'}));
      await fixture.whenStable();
      queryParamMap$.next(convertToParamMap({community: 'slug-b'}));
      await fixture.whenStable();
      queryParamMap$.next(convertToParamMap({community: 'slug-a'}));
      await fixture.whenStable();

      // Stale req #1 settles with null — must NOT clear isResolvingCommunityParam or show error.
      resolveFirstA(null);
      await Promise.resolve();
      await fixture.whenStable();

      expect(fixture.componentInstance.isResolvingCommunityParam()).toBe(true);
      expect(fixture.componentInstance.unresolvedCommunitySlug()).toBeNull();

      // Current req #2 settles with orgA.
      resolveSecondA({_id: orgA, name: 'Org A'});
      await fixture.whenStable();

      expect(fixture.componentInstance.isResolvingCommunityParam()).toBe(false);
      expect(ctxMock.selectCommunity).toHaveBeenCalledWith(orgA);
    });

    it('resolves ID-shaped ?community= through backend even when it matches selectedCommunityId', async () => {
      const orgA = 'org-id-a' as Id<'organizers'>;
      const orgB = 'org-id-b' as Id<'organizers'>;
      const queryParamMap$ = new BehaviorSubject(convertToParamMap({}));
      const {fixture, ctxMock, communitiesServiceMock} = await setup({
        queryParamMap$,
        selectedId: orgA,
        communities: [orgA, orgB],
        resolvedSlugs: {[orgA]: 'org-a-slug'},
        spyOnNavigate: false,
      });

      // Backend slug-first lookup resolves orgB whose slug equals orgA's ID.
      communitiesServiceMock.getAdminBySlugOrId.mockResolvedValueOnce({
        _id: orgB,
        name: 'Org B',
        slug: orgA,
      });

      queryParamMap$.next(convertToParamMap({community: orgA}));
      await fixture.whenStable();

      expect(communitiesServiceMock.getAdminBySlugOrId).toHaveBeenCalledWith(
        orgA,
      );
      expect(ctxMock.selectCommunity).toHaveBeenCalledWith(orgB);
    });
  });

  describe('real CommunityContextService integration (async race & live revocation)', () => {
    async function setupWithRealContext(options: {
      queryParams?: Record<string, string | null>;
      resolvedAdminCommunity: {
        _id: Id<'organizers'>;
        name: string;
        slug: string;
      } | null;
      communitiesById: Record<
        string,
        {_id: Id<'organizers'>; name: string; slug: string; status: string}
      >;
    }) {
      let emitMyCommunities: ((ids: Id<'organizers'>[]) => void) | null = null;
      const convexMock: MockConvexClient = createMockConvexClient();
      const onUpdate = vi
        .fn()
        .mockImplementation(
          (
            queryRef: unknown,
            args: Record<string, unknown>,
            onData: (data: unknown) => void,
          ) => {
            if (
              functionReferenceMatches(
                queryRef,
                api.communities.admins.getMyAdminContext,
              )
            ) {
              emitMyCommunities = (ids) =>
                onData({userId: 'admin-1', communityIds: ids});
              return () => void 0;
            }
            if (
              functionReferenceMatches(queryRef, api.communities.public.get)
            ) {
              const id = typeof args['id'] === 'string' ? args['id'] : '';
              emitAsync(() => onData(options.communitiesById[id] ?? null));
              return () => void 0;
            }
            if (
              functionReferenceMatches(
                queryRef,
                api.communities.admins.isMemberOf,
              )
            ) {
              emitAsync(() => onData(true));
              return () => void 0;
            }
            emitAsync(() => onData([]));
            return () => void 0;
          },
        );
      const onPaginatedUpdate = vi
        .fn()
        .mockImplementation(
          (
            _q: unknown,
            _a: unknown,
            _o: unknown,
            onData: (d: {
              results: unknown[];
              status: string;
              loadMore: () => boolean;
            }) => void,
          ) => {
            onData({results: [], status: 'Exhausted', loadMore: () => false});
            return () => void 0;
          },
        );
      convexMock.onUpdate = onUpdate;
      convexMock.client.onUpdate = onUpdate;
      convexMock.onPaginatedUpdate_experimental = onPaginatedUpdate;
      convexMock.client.onPaginatedUpdate_experimental = onPaginatedUpdate;

      const communitiesServiceMock = {
        get: vi.fn(),
        getAdminBySlugOrId: vi
          .fn()
          .mockResolvedValue(options.resolvedAdminCommunity),
      };

      const activatedRouteMock = createActivatedRouteMock(
        options.queryParams ?? {},
      );

      await TestBed.configureTestingModule({
        imports: [CommunityAdminComponent],
        providers: [
          provideRouter([{path: '**', children: []}]),
          CommunityContextService,
          {
            provide: AuthService,
            useValue: {
              userRole: vi.fn(() => 'community_admin'),
              logout: vi.fn(),
              user: vi.fn(() => ({_id: 'user-1' as Id<'users'>})),
              currentUser: vi.fn(() => ({_id: 'user-1' as Id<'users'>})),
            },
          },
          {provide: CONVEX, useValue: convexMock},
          {provide: BraDialogService, useValue: {create: vi.fn()}},
          {provide: CommunitiesService, useValue: communitiesServiceMock},
          {provide: ActivatedRoute, useValue: activatedRouteMock},
        ],
      }).compileComponents();

      const router = TestBed.inject(Router);
      vi.spyOn(router, 'navigate').mockResolvedValue(true);

      const fixture = TestBed.createComponent(CommunityAdminComponent);
      await fixture.whenStable();

      const harness = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        CommunityAdminHarness,
      );
      const ctx = TestBed.inject(CommunityContextService);

      return {
        fixture,
        harness,
        ctx,
        emitMyCommunities: (ids: Id<'organizers'>[]) => {
          emitMyCommunities?.(ids);
        },
      };
    }

    it('handles getAdminBySlugOrId settling before getMyAdminContext and recovers on live role revocation', async () => {
      const orgA = 'org-a' as Id<'organizers'>;
      const orgB = 'org-b' as Id<'organizers'>;
      const toastWarningSpy = vi.spyOn(toast, 'warning');
      const {fixture, harness, ctx, emitMyCommunities} =
        await setupWithRealContext({
          queryParams: {community: 'org-a-slug'},
          resolvedAdminCommunity: {
            _id: orgA,
            name: 'Org A',
            slug: 'org-a-slug',
          },
          communitiesById: {
            [orgA]: {
              _id: orgA,
              name: 'Org A',
              slug: 'org-a-slug',
              status: 'published',
            },
            [orgB]: {
              _id: orgB,
              name: 'Org B',
              slug: 'org-b-slug',
              status: 'draft',
            },
          },
        });

      // getAdminBySlugOrId already resolved, but getMyAdminContext has not emitted yet.
      expect(await harness.hasLoadingState()).toBe(true);
      expect(ctx.selectedCommunityId()).toBeNull();

      // getMyAdminContext arrives with [orgB, orgA] — explicit ?community=org-a-slug wins.
      emitMyCommunities([orgB, orgA]);
      await fixture.whenStable();

      expect(await harness.hasLoadingState()).toBe(false);
      expect(await harness.getUnresolvedCommunityError()).toBeNull();
      expect(ctx.selectedCommunityId()).toBe(orgA);
      expect(toastWarningSpy).not.toHaveBeenCalled();

      // Live role revocation: orgA is removed from getMyAdminContext.
      emitMyCommunities([orgB]);
      await fixture.whenStable();

      expect(ctx.selectedCommunityId()).toBe(orgB);
      // Pinned ?community= shows the not-found error card instead of firing the unpinned toast.
      expect(toastWarningSpy).not.toHaveBeenCalled();
      const errorText = await harness.getUnresolvedCommunityError();
      expect(errorText).toContain('org-a-slug');
      // Single-community admin recovery button displays community name, not raw Convex ID.
      expect(errorText).toContain('Org B');
      expect(errorText).not.toContain(orgB);

      // Clicking the pick button switches cleanly back to orgB and clears the error card.
      await harness.pickUnresolvedCommunity(0);
      await fixture.whenStable();

      expect(await harness.getUnresolvedCommunityError()).toBeNull();
      expect(ctx.selectedCommunityId()).toBe(orgB);
    });

    it('warns via toast when live revocation drops the active community without a pinned ?community= param', async () => {
      const orgA = 'org-unpinned-a' as Id<'organizers'>;
      const orgB = 'org-unpinned-b' as Id<'organizers'>;
      const orgC = 'org-unpinned-c' as Id<'organizers'>;
      const toastWarningSpy = vi.spyOn(toast, 'warning');
      const {fixture, ctx, emitMyCommunities} = await setupWithRealContext({
        queryParams: {},
        resolvedAdminCommunity: null,
        communitiesById: {
          [orgA]: {
            _id: orgA,
            name: 'Alpha Crew',
            slug: 'alpha-crew',
            status: 'published',
          },
          [orgB]: {
            _id: orgB,
            name: 'Beta Crew',
            slug: 'beta-crew',
            status: 'published',
          },
          [orgC]: {
            _id: orgC,
            name: 'Gamma Crew',
            slug: 'gamma-crew',
            status: 'published',
          },
        },
      });

      // Initial load must NOT trigger a revocation warning toast.
      emitMyCommunities([orgA, orgB, orgC]);
      await fixture.whenStable();
      expect(ctx.selectedCommunityId()).toBe(orgA);
      expect(toastWarningSpy).not.toHaveBeenCalled();

      // Revoke orgA when its display name is resolved -> toast includes community name.
      ctx.setResolvedNames(new Map([[orgA, 'Alpha Crew']]));
      emitMyCommunities([orgB, orgC]);
      await fixture.whenStable();

      expect(ctx.selectedCommunityId()).toBe(orgB);
      expect(toastWarningSpy).toHaveBeenCalledWith(
        'Your admin access to Alpha Crew was removed.',
      );

      // Revoke orgB when its display name is NOT resolved -> toast uses fallback copy.
      toastWarningSpy.mockClear();
      ctx.setResolvedNames(new Map());
      emitMyCommunities([orgC]);
      await fixture.whenStable();

      expect(ctx.selectedCommunityId()).toBe(orgC);
      expect(toastWarningSpy).toHaveBeenCalledWith(
        'Your admin access to the previous community was removed.',
      );
    });

    it('shows header skeleton instead of list[0] name while ?community= is resolving', async () => {
      const deferred = createDeferred<{
        _id: Id<'organizers'>;
        name: string;
        slug: string;
      } | null>();
      const queryParamMap$ = new BehaviorSubject(convertToParamMap({}));
      const {fixture, harness} = await setup({
        queryParamMap$,
        selectedId: FAKE_ORG_ID,
        selectedName: 'Fallback Org',
        getAdminBySlugOrId: vi.fn(() => deferred.promise),
        spyOnNavigate: false,
      });

      queryParamMap$.next(convertToParamMap({community: 'revoked-org-slug'}));
      await fixture.whenStable();

      expect(fixture.componentInstance.isResolvingCommunityParam()).toBe(true);
      expect(fixture.componentInstance.tabQueryParams()).toEqual({
        community: 'revoked-org-slug',
      });
      expect(await harness.getCustomHeaderText()).not.toContain('Fallback Org');

      deferred.resolve(null);
      await fixture.whenStable();

      expect(await harness.getCustomHeaderText()).toContain(
        'Community not found',
      );
    });
  });
});

describe('CommunityAdminComponent Convex auth gate (real CommunityContextService)', () => {
  async function setupAuthGate(tab = 'pending') {
    let communityId = FAKE_ORG_ID;
    let adminUserId = 'admin-1';
    let failAccess = false;
    let hasAccess = true;
    let heldContext: (() => void)[] | null = null;
    const queryParamMap$ = new BehaviorSubject(convertToParamMap({}));
    const getAdminBySlugOrId = vi.fn().mockResolvedValue(null);
    const sessionUserId = signal<string | null>('user-1');
    const authFailed = signal(false);
    const retryConvexAuth = vi.fn(() => authFailed.set(false));
    const active = new Map<string, number>();
    const subscribeCount = new Map<string, number>();
    const track = (name: string) => {
      subscribeCount.set(name, (subscribeCount.get(name) ?? 0) + 1);
      active.set(name, (active.get(name) ?? 0) + 1);
      return () => active.set(name, (active.get(name) ?? 1) - 1);
    };

    const convexMock: MockConvexClient = createMockConvexClient();
    const onUpdate = vi
      .fn()
      .mockImplementation(
        (
          query: unknown,
          _args: unknown,
          onData: (data: unknown) => void,
          onError: (err: Error) => void,
        ) => {
          if (
            functionReferenceMatches(
              query,
              api.communities.admins.getMyAdminContext,
            )
          ) {
            const emit = () => {
              if (failAccess) onError(new Error('offline'));
              else
                onData({
                  userId: adminUserId,
                  communityIds: hasAccess ? [communityId] : [],
                });
            };
            if (heldContext) heldContext.push(emit);
            else emitAsync(emit);
            return track('getMyAdminContext');
          }
          if (
            functionReferenceMatches(query, api.communities.admins.isMemberOf)
          ) {
            emitAsync(() => onData(true));
            return track('isMemberOf');
          }
          if (
            functionReferenceMatches(query, api.communities.profile.getAdmin)
          ) {
            emitAsync(() =>
              onData({
                _id: communityId,
                name: 'Test Community',
                email: 'test@example.com',
                logoUrl: 'https://example.com/logo.png',
                vettingQuestions: [],
              }),
            );
            return track('profile.getAdmin');
          }
          if (functionReferenceMatches(query, api.communities.public.get)) {
            emitAsync(() =>
              onData({_id: communityId, name: 'Test Community', slug: 'test'}),
            );
            return track('public.get');
          }
          emitAsync(() => onData([]));
          return () => void 0;
        },
      );
    const onPaginatedUpdate = vi
      .fn()
      .mockImplementation(
        (
          _query: unknown,
          _args: unknown,
          _opts: unknown,
          onData: (data: {
            results: unknown[];
            status: string;
            loadMore: () => boolean;
          }) => void,
        ) => {
          onData({results: [], status: 'Exhausted', loadMore: () => false});
          return () => void 0;
        },
      );
    convexMock.client.onUpdate = onUpdate;
    convexMock.onUpdate = onUpdate;
    convexMock.client.onPaginatedUpdate_experimental = onPaginatedUpdate;
    convexMock.onPaginatedUpdate_experimental = onPaginatedUpdate;

    const convexAuthReady = signal(true);
    await TestBed.configureTestingModule({
      imports: [CommunityAdminComponent],
      providers: [
        provideRouter([{path: '**', children: []}]),
        {
          provide: AuthService,
          useValue: {
            sessionUserId,
            retryConvexAuth,
            userRole: vi.fn(() => 'community_admin'),
            logout: vi.fn(),
            currentUser: vi.fn(() => ({_id: 'user-1' as Id<'users'>})),
          },
        },
        {provide: CONVEX, useValue: convexMock},
        {provide: BraDialogService, useValue: {create: vi.fn()}},
        CommunityContextService,
        {
          provide: CommunitiesService,
          useValue: {
            get: vi.fn(),
            getAdminBySlugOrId,
          },
        },
        {
          provide: ActivatedRoute,
          useValue: createActivatedRouteMock({}, {}, queryParamMap$),
        },
        {provide: CONVEX_AUTH_FAILED, useValue: authFailed},
        {provide: CONVEX_AUTH_READY, useValue: convexAuthReady},
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(CommunityAdminComponent);
    fixture.componentRef.setInput('tab', tab);
    await fixture.whenStable();
    await fixture.whenStable();

    const ctx = TestBed.inject(CommunityContextService);
    const loader = TestbedHarnessEnvironment.loader(fixture);
    return {
      fixture,
      ctx,
      active,
      subscribeCount,
      convexAuthReady,
      sessionUserId,
      authFailed,
      retryConvexAuth,
      harness: await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        CommunityAdminHarness,
      ),
      settings: () => loader.getHarness(CommunityAdminSettingsHarness),
      setAdminUserId: (id: string) => {
        adminUserId = id;
      },
      setAccessError: (failed: boolean) => {
        failAccess = failed;
      },
      revokeAccess: () => {
        hasAccess = false;
      },
      holdContext: () => {
        heldContext = [];
      },
      releaseContext: () => {
        const pending = heldContext ?? [];
        heldContext = null;
        pending.forEach((emit) => emit());
      },
      getAdminBySlugOrId,
      pin: (community: string) =>
        queryParamMap$.next(convertToParamMap({community})),
      setCommunity: (id: Id<'organizers'>) => {
        communityId = id;
      },
    };
  }

  it('keeps profile, logo and vetting edits guarded through a failed refresh and retry', async () => {
    const {
      fixture,
      ctx,
      active,
      convexAuthReady,
      authFailed,
      retryConvexAuth,
      harness,
      settings,
    } = await setupAuthGate('settings');
    const form = await settings();
    await form.setProfileName('Unsaved edits');
    expect(await form.isLogoVisible()).toBe(true);
    await form.removeLogo();
    await form.clickAddQuestion();

    convexAuthReady.set(false);
    await fixture.whenStable();
    expect(await harness.hasLoadingState()).toBe(true);
    expect(ctx.selectedCommunityId()).toBeNull();
    expect(active.get('profile.getAdmin')).toBe(0);
    expect(fixture.componentInstance.isDirty()).toBe(true);

    authFailed.set(true);
    await fixture.whenStable();
    expect(await harness.hasLoadingState()).toBe(false);
    expect(await harness.getCommunitiesLoadError()).toContain(
      "couldn't verify your session",
    );
    expect(fixture.componentInstance.isDirty()).toBe(true);
    await harness.retryCommunityLoad();
    expect(retryConvexAuth).toHaveBeenCalledOnce();
    expect(await harness.hasLoadingState()).toBe(true);
    expect(active.get('profile.getAdmin')).toBe(0);

    convexAuthReady.set(true);
    await fixture.whenStable();
    const restored = await settings();
    expect(await harness.getCommunitiesLoadError()).toBeNull();
    expect(active.get('profile.getAdmin')).toBe(1);
    expect(await restored.getProfileName()).toBe('Unsaved edits');
    expect(await restored.isLogoVisible()).toBe(false);
    expect(await restored.getVettingQuestionCount()).toBe(1);
    expect(fixture.componentInstance.isDirty()).toBe(true);
  });

  it('does not reveal edits to a different Convex caller with the same cached session and community', async () => {
    const {fixture, settings, convexAuthReady, setAdminUserId, sessionUserId} =
      await setupAuthGate('settings');
    const form = await settings();
    await form.setProfileName('Private draft');
    await form.removeLogo();
    await form.clickAddQuestion();
    convexAuthReady.set(false);
    await fixture.whenStable();
    expect(await form.isSuspended()).toBe(true);
    setAdminUserId('admin-2');
    convexAuthReady.set(true);
    await fixture.whenStable();

    expect(sessionUserId()).toBe('user-1');
    const fresh = await settings();
    expect(await fresh.getProfileName()).toBe('Test Community');
    expect(await fresh.isLogoVisible()).toBe(true);
    expect(await fresh.getVettingQuestionCount()).toBe(0);
    expect(fixture.componentInstance.isDirty()).toBe(false);
  });

  it('resolves only the latest pinned slug after auth returns', async () => {
    const {fixture, convexAuthReady, pin, getAdminBySlugOrId, harness, ctx} =
      await setupAuthGate();
    convexAuthReady.set(false);
    await fixture.whenStable();
    pin('first');
    await fixture.whenStable();
    pin('latest');
    await fixture.whenStable();
    expect(fixture.componentInstance.tabQueryParams()).toEqual({
      community: 'latest',
    });
    fixture.componentRef.setInput('tab', 'events');
    await fixture.whenStable();
    expect(fixture.componentInstance.tabQueryParams()).toEqual({
      community: 'latest',
    });
    expect(getAdminBySlugOrId).not.toHaveBeenCalled();
    getAdminBySlugOrId.mockResolvedValue({_id: FAKE_ORG_ID});
    convexAuthReady.set(true);
    await fixture.whenStable();
    expect(getAdminBySlugOrId).toHaveBeenCalledExactlyOnceWith('latest');
    expect(await harness.getCommunitiesLoadError()).toBeNull();
    expect(ctx.selectedCommunityId()).toBe(FAKE_ORG_ID);
  });

  it('keeps the pinned community in tab links when the lookup resolves before the admin context', async () => {
    const {
      fixture,
      convexAuthReady,
      pin,
      getAdminBySlugOrId,
      holdContext,
      releaseContext,
      ctx,
    } = await setupAuthGate();
    convexAuthReady.set(false);
    await fixture.whenStable();
    pin('latest');
    await fixture.whenStable();
    holdContext();
    getAdminBySlugOrId.mockResolvedValue({_id: FAKE_ORG_ID});
    convexAuthReady.set(true);
    await fixture.whenStable();
    expect(getAdminBySlugOrId).toHaveBeenCalledExactlyOnceWith('latest');
    expect(ctx.isLoaded()).toBe(false);
    expect(fixture.componentInstance.tabQueryParams()).toEqual({
      community: 'latest',
    });
    releaseContext();
    await fixture.whenStable();
    expect(ctx.selectedCommunityId()).toBe(FAKE_ORG_ID);
    expect(fixture.componentInstance.tabQueryParams()).not.toBeNull();
  });

  it('discards a stale lookup failure and checks the same pinned URL again after reconnection', async () => {
    const {
      fixture,
      convexAuthReady,
      pin,
      getAdminBySlugOrId,
      harness,
      settings,
    } = await setupAuthGate('settings');
    const form = await settings();
    await form.setProfileName('Private draft');
    const old = createDeferred<null>();
    getAdminBySlugOrId
      .mockReturnValueOnce(old.promise)
      .mockResolvedValue({_id: FAKE_ORG_ID});
    pin('same');
    await fixture.whenStable();
    expect(await form.isSuspended()).toBe(true);
    convexAuthReady.set(false);
    await fixture.whenStable();
    old.reject(new Error('no longer authenticated'));
    await fixture.whenStable();
    convexAuthReady.set(true);
    await fixture.whenStable();
    expect(getAdminBySlugOrId.mock.calls).toEqual([['same'], ['same']]);
    expect(await harness.getCommunitiesLoadError()).toBeNull();
    expect(await (await settings()).getProfileName()).toBe('Private draft');
  });

  it('drops the dirty guard on confirmed revocation even when the pinned lookup fails', async () => {
    const {
      fixture,
      convexAuthReady,
      pin,
      getAdminBySlugOrId,
      settings,
      revokeAccess,
      ctx,
      harness,
    } = await setupAuthGate('settings');
    await (await settings()).setProfileName('Private draft');
    convexAuthReady.set(false);
    await fixture.whenStable();
    expect(fixture.componentInstance.isDirty()).toBe(true);
    pin('test');
    revokeAccess();
    getAdminBySlugOrId.mockRejectedValue(new Error('Lookup failed'));
    convexAuthReady.set(true);
    await fixture.whenStable();
    expect(ctx.isLoaded()).toBe(true);
    expect(ctx.communities()).toEqual([]);
    expect(await harness.getCommunitiesLoadError()).toContain(
      'UNABLE TO LOAD COMMUNITIES',
    );
    expect(fixture.componentInstance.isDirty()).toBe(false);
  });

  it.each(['restored', 'revoked'])(
    'keeps a draft guarded after failed access revalidation until access is %s',
    async (access) => {
      const {
        fixture,
        convexAuthReady,
        setAccessError,
        revokeAccess,
        harness,
        settings,
        active,
      } = await setupAuthGate('settings');
      const form = await settings();
      await form.setProfileName('Private draft');
      convexAuthReady.set(false);
      await fixture.whenStable();
      setAccessError(true);
      convexAuthReady.set(true);
      await fixture.whenStable();
      expect(await harness.getCommunitiesLoadError()).toContain(
        'UNABLE TO LOAD COMMUNITIES',
      );
      expect(await form.isSuspended()).toBe(true);
      expect(fixture.componentInstance.isDirty()).toBe(true);
      expect(active.get('profile.getAdmin')).toBe(0);

      setAccessError(false);
      if (access === 'revoked') revokeAccess();
      await harness.retryCommunityLoad();
      await fixture.whenStable();
      expect(await harness.getCommunitiesLoadError()).toBeNull();
      if (access === 'revoked') {
        expect(await harness.hasEmptyState()).toBe(true);
        expect(fixture.componentInstance.isDirty()).toBe(false);
      } else {
        expect(await form.isSuspended()).toBe(false);
        expect(await form.getProfileName()).toBe('Private draft');
        expect(fixture.componentInstance.isDirty()).toBe(true);
      }
    },
  );

  it.each(['user', 'community'])(
    'discards settings drafts when the %s changes during reconnection',
    async (change) => {
      const {fixture, convexAuthReady, sessionUserId, setCommunity, settings} =
        await setupAuthGate('settings');
      const form = await settings();
      await form.setProfileName('Private edit');
      await form.removeLogo();
      await form.clickAddQuestion();
      convexAuthReady.set(false);
      await fixture.whenStable();
      if (change === 'user') sessionUserId.set('user-2');
      else setCommunity('org-other' as Id<'organizers'>);
      convexAuthReady.set(true);
      await fixture.whenStable();
      const fresh = await settings();
      expect(await fresh.getProfileName()).toBe('Test Community');
      expect(await fresh.isLogoVisible()).toBe(true);
      expect(await fresh.getVettingQuestionCount()).toBe(0);
      expect(fixture.componentInstance.isDirty()).toBe(false);
    },
  );

  it('drops isMemberOf and public.get when Convex auth is lost with a community selected, and resumes once confirmed', async () => {
    const {fixture, ctx, active, subscribeCount, convexAuthReady} =
      await setupAuthGate();
    expect(ctx.selectedCommunityId()).toBe(FAKE_ORG_ID);
    expect(active.get('isMemberOf')).toBe(1);
    expect(active.get('public.get')).toBeGreaterThanOrEqual(1);

    convexAuthReady.set(false);
    await fixture.whenStable();

    expect(active.get('getMyAdminContext')).toBe(0);
    expect(active.get('isMemberOf')).toBe(0);
    expect(active.get('public.get')).toBe(0);

    convexAuthReady.set(true);
    await fixture.whenStable();
    await fixture.whenStable();

    expect(subscribeCount.get('isMemberOf')).toBe(2);
    expect(active.get('isMemberOf')).toBe(1);
    expect(active.get('public.get')).toBeGreaterThanOrEqual(1);
    expect(ctx.selectedCommunityId()).toBe(FAKE_ORG_ID);
  });
});
