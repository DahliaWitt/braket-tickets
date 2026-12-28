import '../../../../../test-setup';
import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {AdminApplicationsTableComponent} from './applications-table.component';
import {AdminApplicationsTableHarness} from './applications-table.component.harness';
import {EmptyStateComponentHarness} from '@ui/components/primitives/empty-state/empty-state.component.harness';
import {ApplicationsService} from '@/features/vetting/services/applications.service';
import {AuthService} from '@/core/services/auth.service';
import {CONVEX} from 'convex-angular';
import {BraDialogService} from '@ui/components/composites/dialog/dialog.service';
import type {BraDialogOptions} from '@ui/components/composites/dialog/dialog.component';
import {signal} from '@angular/core';
import {of} from 'rxjs';
import {type Application} from '@/features/vetting/models/application.model';
import {api} from '@convex/_generated/api';
import {type Id} from '@convex/_generated/dataModel';
import {ReasonDialogComponent} from '@/features/admin/components/reason-dialog/reason-dialog.component';
import {functionReferenceMatches} from '@/testing/convex-reference-matchers';
import {
  createMockConvexClient,
  type MockConvexClient,
} from '@/testing/mock-types';

import {vi} from 'vitest';

describe('AdminApplicationsTableComponent', () => {
  let component: AdminApplicationsTableComponent;
  let fixture: ComponentFixture<AdminApplicationsTableComponent>;
  let harness: AdminApplicationsTableHarness;

  interface ApplicationsServiceMock {
    approve: ReturnType<typeof vi.fn>;
    reject: ReturnType<typeof vi.fn>;
    reinstate: ReturnType<typeof vi.fn>;
  }

  interface AuthServiceMock {
    currentUser: ReturnType<typeof vi.fn>;
  }

  interface BraDialogMock {
    create: ReturnType<typeof vi.fn>;
  }

  let appsServiceMock: ApplicationsServiceMock;
  let convexClientMock: MockConvexClient;
  let authServiceMock: AuthServiceMock;
  let braDialogMock: BraDialogMock;
  let latestOnData:
    | ((page: {
        results: Application[];
        status: 'Exhausted' | 'CanLoadMore';
        loadMore: ReturnType<typeof vi.fn>;
      }) => void)
    | null = null;
  let defaultLoadMore: ReturnType<typeof vi.fn>;

  const appId = '1' as Id<'applications'>;
  const userId = 'u1' as Id<'users'>;
  const organizerId = 'org1' as Id<'organizers'>;
  const adminId = 'admin1' as Id<'users'>;

  const mockApps: Application[] = [
    {
      _id: appId,
      _creationTime: 123,
      userId,
      status: 'pending',
      answers: {
        referral: 'User2 referred me',
        custom_q1: 'Answer 1',
        custom_q2: true,
        unknown_q: 'Some other answer',
        source: 'web',
      },
      user: {
        _id: userId,
        name: 'User1',
        email: 'u1@test.com',
      } as Application['user'],
      processor: null,
      organizer: {
        _id: organizerId,
        name: 'Community 1',
        vettingQuestions: [
          {
            id: 'custom_q1',
            question: 'Custom Question 1',
            type: 'text',
            required: true,
          },
          {
            id: 'custom_q2',
            question: 'Custom Question 2',
            type: 'boolean',
            required: true,
          },
        ],
      } as Application['organizer'],
    },
  ];

  beforeEach(async () => {
    appsServiceMock = {
      approve: vi.fn().mockResolvedValue(undefined),
      reject: vi.fn().mockResolvedValue(undefined),
      reinstate: vi.fn().mockResolvedValue(null),
    };

    defaultLoadMore = vi.fn().mockReturnValue(false);
    const onPaginatedUpdate = vi
      .fn()
      .mockImplementation(
        (
          _query: unknown,
          _args: unknown,
          _options: unknown,
          onData: (page: {
            results: Application[];
            status: 'Exhausted' | 'CanLoadMore';
            loadMore: ReturnType<typeof vi.fn>;
          }) => void,
        ) => {
          latestOnData = onData;
          onData({
            results: mockApps,
            status: 'Exhausted',
            loadMore: defaultLoadMore,
          });
          return () => void 0;
        },
      );
    convexClientMock = createMockConvexClient();
    convexClientMock.client.onPaginatedUpdate_experimental = onPaginatedUpdate;
    convexClientMock.onPaginatedUpdate_experimental = onPaginatedUpdate;

    authServiceMock = {
      currentUser: vi.fn().mockReturnValue({_id: adminId}),
    };

    braDialogMock = {
      create: vi
        .fn()
        .mockImplementation((options: BraDialogOptions<unknown, unknown>) => {
          // Simulate 'OK' click if zOnOk is present, which triggers the logic
          // If zContent is ReasonDialogComponent, pass a mock instance with reason signal
          if (options.zOnOk) {
            if (options.zContent === ReasonDialogComponent) {
              const mockInstance = {reason: signal('')} as Pick<
                ReasonDialogComponent,
                'reason'
              >;
              (options.zOnOk as (result: unknown) => void)(mockInstance);
            } else {
              (options.zOnOk as (result: unknown) => void)(null);
            }
          }
          return {
            afterClosed$: of(true),
          };
        }),
    };

    await TestBed.configureTestingModule({
      imports: [AdminApplicationsTableComponent],
      providers: [
        {provide: ApplicationsService, useValue: appsServiceMock},
        {provide: CONVEX, useValue: convexClientMock},
        {provide: AuthService, useValue: authServiceMock},
        {provide: BraDialogService, useValue: braDialogMock},
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(AdminApplicationsTableComponent);
    component = fixture.componentInstance;
    // Set required input
    fixture.componentRef.setInput('tableType', 'pending');
    await fixture.whenStable();
    harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      AdminApplicationsTableHarness,
    );
  });

  it('shows the whole leading emoji as the avatar initial', async () => {
    latestOnData?.({
      results: [
        {
          ...mockApps[0],
          user: {
            ...mockApps[0].user,
            name: '👩‍🎤 Ziggy',
          } as Application['user'],
        },
      ],
      status: 'Exhausted',
      loadMore: defaultLoadMore,
    });
    await fixture.whenStable();

    expect((await harness.getRowTexts())[0]).toMatch(/^👩‍🎤\s+👩‍🎤 Ziggy/);
  });

  it('should open dialog and approve application', async () => {
    await component.updateStatus(mockApps[0], 'approved');
    await fixture.whenStable();

    expect(braDialogMock.create).toHaveBeenCalled();
    expect(appsServiceMock.approve).toHaveBeenCalledWith(appId);
  });

  it('guards against double-firing approve while the mutation is in flight', async () => {
    let resolveApprove!: (value: unknown) => void;
    const pendingApprove = new Promise((resolve) => {
      resolveApprove = resolve;
    });
    appsServiceMock.approve.mockReturnValue(pendingApprove);

    // The dialog mock auto-confirms synchronously, so the first call starts
    // the mutation and sets the row-pending guard.
    component.updateStatus(mockApps[0], 'approved');
    expect(component.isRowPending(mockApps[0])).toBe(true);
    expect(component.isActionPending(mockApps[0], 'approved')).toBe(true);

    // A second click on the same row must be swallowed by the guard.
    component.updateStatus(mockApps[0], 'approved');
    expect(braDialogMock.create).toHaveBeenCalledTimes(1);
    expect(appsServiceMock.approve).toHaveBeenCalledTimes(1);

    resolveApprove({});
    await fixture.whenStable();
    expect(component.isRowPending(mockApps[0])).toBe(false);
  });

  it('should open dialog and reject application without reason', async () => {
    await harness.clickRejectAtIndex(0);
    await fixture.whenStable();

    expect(braDialogMock.create).toHaveBeenCalled();
    expect(appsServiceMock.reject).toHaveBeenCalledWith(appId, undefined);
  });

  it('should pass reason to reject when reason dialog returns a value', async () => {
    braDialogMock.create.mockImplementationOnce(
      (options: BraDialogOptions<unknown, unknown>) => {
        if (options.zOnOk && options.zContent === ReasonDialogComponent) {
          const mockInstance = {reason: signal('Suspicious profile')} as Pick<
            ReasonDialogComponent,
            'reason'
          >;
          (options.zOnOk as (result: unknown) => void)(mockInstance);
        }
        return {afterClosed$: of(true)};
      },
    );

    await component.updateStatus(mockApps[0], 'rejected');
    await fixture.whenStable();

    expect(appsServiceMock.reject).toHaveBeenCalledWith(
      appId,
      'Suspicious profile',
    );
  });

  it('should NOT use ReasonDialogComponent when approving', async () => {
    await component.updateStatus(mockApps[0], 'approved');
    await fixture.whenStable();

    const callArg = braDialogMock.create.mock.calls[0][0] as BraDialogOptions<
      unknown,
      unknown
    >;
    expect(callArg.zContent).toBeUndefined();
  });

  it('should include organizerId in query args when input is set', async () => {
    fixture.componentRef.setInput('organizerId', organizerId);
    await fixture.whenStable();

    const allCalls =
      convexClientMock.client.onPaginatedUpdate_experimental.mock.calls;
    const listCalls = allCalls.filter((call: unknown[]) => {
      const args = call[1] as Record<string, unknown> | undefined;
      return args && typeof args === 'object' && 'status' in args;
    });
    const lastListCall = listCalls.at(-1);
    expect(lastListCall?.[1]).toMatchObject({organizerId, status: 'pending'});
  });

  it('shows load more button and requests the next page when clicked', async () => {
    const loadMoreSpy = vi.fn().mockReturnValue(true);
    latestOnData?.({
      results: mockApps,
      status: 'CanLoadMore',
      loadMore: loadMoreSpy,
    });
    await fixture.whenStable();

    expect(await harness.hasLoadMoreButton()).toBe(true);
    await harness.clickLoadMore();
    expect(loadMoreSpy).toHaveBeenCalledWith(25);
  });

  it('should correctly map dynamic answers using organizer questions', () => {
    const answers = component.getVettingAnswers(mockApps[0]);

    // Should find: Custom Question 1, Custom Question 2, referral, unknown_q
    // Should NOT find: source
    expect(answers.length).toBe(4);

    expect(answers.find((a) => a.label === 'Custom Question 1')?.value).toBe(
      'Answer 1',
    );
    expect(answers.find((a) => a.label === 'Custom Question 2')?.value).toBe(
      true,
    );
    expect(answers.find((a) => a.label === 'referral')?.value).toBe(
      'User2 referred me',
    ); // fallback to key as label since not in org vettingQuestions
    expect(answers.find((a) => a.label === 'unknown_q')?.value).toBe(
      'Some other answer',
    );
    expect(answers.find((a) => a.label === 'source')).toBeUndefined();
  });

  it('should show no-vetting-answers indicator when answers contain only source key', async () => {
    const sourceOnlyApp: Application = {
      _id: 'app-source' as Id<'applications'>,
      _creationTime: 789,
      userId,
      status: 'revoked',
      answers: {source: 'admin_grant'},
      user: null,
      processor: null,
      organizer: null,
    };

    convexClientMock.client.onPaginatedUpdate_experimental.mockImplementation(
      (
        _query: unknown,
        _args: unknown,
        _options: unknown,
        onData: (page: {
          results: Application[];
          status: 'Exhausted';
          loadMore: ReturnType<typeof vi.fn>;
        }) => void,
      ) => {
        onData({
          results: [sourceOnlyApp],
          status: 'Exhausted',
          loadMore: defaultLoadMore,
        });
        return () => void 0;
      },
    );

    fixture.componentRef.setInput('tableType', 'history');
    await fixture.whenStable();

    expect(await harness.getNoAnswersCount()).toBeGreaterThan(0);
  });

  it('should not show no-vetting-answers indicator when answers are provided', async () => {
    // mockApps[0] has answers; verifies the fallback is NOT shown for normal applications
    fixture.componentRef.setInput('tableType', 'pending');
    await fixture.whenStable();

    expect(await harness.getNoAnswersCount()).toBe(0);
  });

  it.each([
    ['pending', /pending/i],
    ['history', /history/i],
  ] as const)(
    'names the %s table in its empty state',
    async (tableType, expected) => {
      convexClientMock.client.onPaginatedUpdate_experimental.mockImplementation(
        (
          _query: unknown,
          _args: unknown,
          _options: unknown,
          onData: (page: {
            results: Application[];
            status: 'Exhausted';
            loadMore: ReturnType<typeof vi.fn>;
          }) => void,
        ) => {
          onData({
            results: [],
            status: 'Exhausted',
            loadMore: defaultLoadMore,
          });
          return () => void 0;
        },
      );

      // Fresh fixture so the query subscribes after the empty mock is in place.
      const emptyFixture = TestBed.createComponent(
        AdminApplicationsTableComponent,
      );
      emptyFixture.componentRef.setInput('tableType', tableType);
      await emptyFixture.whenStable();

      const emptyStates = await TestbedHarnessEnvironment.loader(
        emptyFixture,
      ).getAllHarnesses(EmptyStateComponentHarness);
      expect(emptyStates.length).toBeGreaterThan(0);
      for (const state of emptyStates) {
        expect(await state.getTitle()).toMatch(expected);
      }
    },
  );

  describe('search filtering', () => {
    const multiApps: Application[] = [
      {
        _id: 'app1' as Id<'applications'>,
        _creationTime: 100,
        userId: 'u1' as Id<'users'>,
        status: 'pending',
        answers: {},
        user: {
          _id: 'u1' as Id<'users'>,
          name: 'Alice Smith',
          email: 'alice@example.com',
        } as Application['user'],
        processor: null,
        organizer: null,
      },
      {
        _id: 'app2' as Id<'applications'>,
        _creationTime: 200,
        userId: 'u2' as Id<'users'>,
        status: 'pending',
        answers: {},
        user: {
          _id: 'u2' as Id<'users'>,
          name: 'Bob Jones',
          email: 'bob@test.org',
        } as Application['user'],
        processor: null,
        organizer: null,
      },
      {
        _id: 'app3' as Id<'applications'>,
        _creationTime: 300,
        userId: 'u3' as Id<'users'>,
        status: 'pending',
        answers: {},
        user: {
          _id: 'u3' as Id<'users'>,
          name: 'Charlie Brown',
          email: 'charlie@example.com',
        } as Application['user'],
        processor: null,
        organizer: null,
      },
    ];

    let searchResponse: {results: Application[]; searchCapped: boolean} = {
      results: [],
      searchCapped: false,
    };
    let lastSearchArgs: Record<string, unknown> | null = null;

    async function searchAndWait(value: string): Promise<void> {
      await harness.setSearchValue(value);
      await vi.advanceTimersByTimeAsync(300);
      fixture.detectChanges();
      await fixture.whenStable();
    }

    beforeEach(async () => {
      vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
      searchResponse = {results: [], searchCapped: false};
      lastSearchArgs = null;
      const onUpdate = vi.fn(
        (
          queryRef: unknown,
          args: Record<string, unknown>,
          onData: (value: unknown) => void,
        ) => {
          if (
            functionReferenceMatches(
              queryRef,
              api.communities.applications.search,
            )
          ) {
            lastSearchArgs = args;
            onData(searchResponse);
          }
          return () => void 0;
        },
      );
      convexClientMock.onUpdate = onUpdate;
      convexClientMock.client.onUpdate = onUpdate;
      const paginatedMock = vi.fn(
        (
          _query: unknown,
          _args: unknown,
          _options: unknown,
          onData: (page: {
            results: Application[];
            status: 'Exhausted' | 'CanLoadMore';
            loadMore: ReturnType<typeof vi.fn>;
          }) => void,
        ) => {
          latestOnData = onData;
          onData({
            results: multiApps,
            status: 'CanLoadMore',
            loadMore: defaultLoadMore,
          });
          return () => void 0;
        },
      );
      convexClientMock.onPaginatedUpdate_experimental = paginatedMock;
      convexClientMock.client.onPaginatedUpdate_experimental = paginatedMock;

      // Push multi-app data through the existing paginated subscription
      latestOnData?.({
        results: multiApps,
        status: 'CanLoadMore',
        loadMore: defaultLoadMore,
      });
      fixture.detectChanges();
      await fixture.whenStable();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('queries backend search across the full tab and hides load more', async () => {
      searchResponse = {results: [multiApps[1]], searchCapped: false};
      await searchAndWait('bob@test');

      expect(lastSearchArgs).toEqual({
        status: 'pending',
        searchTerm: 'bob@test',
      });
      expect(await harness.getRowCount()).toBe(1);
      expect(await harness.getNameAt(0)).toBe('Bob Jones');
      expect(await harness.hasLoadMoreButton()).toBe(false);
      expect(await harness.hasSearchCappedNotice()).toBe(false);
    });

    it('restores paginated applications when search is cleared', async () => {
      searchResponse = {results: [multiApps[0]], searchCapped: false};
      await searchAndWait('Alice');
      expect(await harness.getRowCount()).toBe(1);

      await searchAndWait('');
      expect(await harness.getRowCount()).toBe(3);
      expect(await harness.hasLoadMoreButton()).toBe(true);
    });

    it('shows the search-capped notice when backend search stops early', async () => {
      searchResponse = {results: [multiApps[0]], searchCapped: true};
      await searchAndWait('a');

      expect(await harness.hasSearchCappedNotice()).toBe(true);
      expect(await harness.getSearchCappedNoticeText()).toMatch(
        /fuller name or exact email/i,
      );
    });

    it('should show no-results empty state when search has no matches', async () => {
      searchResponse = {results: [], searchCapped: false};
      await searchAndWait('nonexistent');

      expect(await harness.getRowCount()).toBe(0);
      expect(await harness.hasNoResultsState()).toBe(true);
      const emptyText = await harness.getNoResultsText();
      expect(emptyText).toContain('no results for');
      expect(emptyText).toContain('nonexistent');
    });
  });

  describe('reinstate button', () => {
    const revokedApp: Application = {
      _id: 'app-revoked' as Id<'applications'>,
      _creationTime: 999,
      userId,
      status: 'revoked',
      answers: {},
      user: {
        _id: userId,
        name: 'RevokedUser',
        email: 'revoked@test.com',
      } as Application['user'],
      processor: null,
      organizer: null,
    };

    const approvedApp: Application = {
      _id: 'app-approved' as Id<'applications'>,
      _creationTime: 888,
      userId,
      status: 'approved',
      answers: {},
      user: {
        _id: userId,
        name: 'ApprovedUser',
        email: 'approved@test.com',
      } as Application['user'],
      processor: null,
      organizer: null,
    };

    async function setupWithApp(
      app: Application,
      tableType: 'pending' | 'history',
    ): Promise<AdminApplicationsTableHarness> {
      convexClientMock.client.onPaginatedUpdate_experimental.mockImplementation(
        (
          _query: unknown,
          _args: unknown,
          _options: unknown,
          onData: (page: {
            results: Application[];
            status: 'Exhausted';
            loadMore: ReturnType<typeof vi.fn>;
          }) => void,
        ) => {
          onData({
            results: [app],
            status: 'Exhausted',
            loadMore: defaultLoadMore,
          });
          return () => void 0;
        },
      );

      fixture.componentRef.setInput('tableType', tableType);
      await fixture.whenStable();

      return TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        AdminApplicationsTableHarness,
      );
    }

    it('should NOT show reinstate button for revoked apps in pending view', async () => {
      // Pending view filters out non-pending apps via mapHistoryApplications,
      // but even if a revoked app slipped through, tableType() === 'history' guard hides the button
      const harness = await setupWithApp(revokedApp, 'pending');
      expect(await harness.getReinstateButtonCount()).toBe(0);
    });

    it('should NOT show reinstate button for non-revoked apps in history view', async () => {
      const harness = await setupWithApp(approvedApp, 'history');
      expect(await harness.getReinstateButtonCount()).toBe(0);
    });

    it('should call reinstate service on confirmation', async () => {
      const harness = await setupWithApp(revokedApp, 'history');
      await harness.clickReinstateAtIndex(0);
      await fixture.whenStable();

      expect(appsServiceMock.reinstate).toHaveBeenCalledWith(
        revokedApp._id,
        undefined,
      );
    });

    it('should show status-specific conflict message for rejected newer app', async () => {
      appsServiceMock.reinstate.mockResolvedValueOnce({
        conflict: 'newer_application',
        newerStatus: 'rejected',
      });

      let callCount = 0;
      braDialogMock.create.mockImplementation(
        (options: BraDialogOptions<unknown, unknown>) => {
          callCount++;
          if (callCount === 1 && options.zOnOk) {
            (options.zOnOk as (result: unknown) => void)(null);
          }
          return {afterClosed$: of(false)};
        },
      );

      const harness = await setupWithApp(revokedApp, 'history');
      await harness.clickReinstateAtIndex(0);
      await fixture.whenStable();

      expect(braDialogMock.create).toHaveBeenCalledTimes(2);
      const secondCallArg = braDialogMock.create.mock
        .calls[1][0] as BraDialogOptions<unknown, unknown>;
      expect(secondCallArg.zDescription).toContain('rejected');
      expect(secondCallArg.zDescription).toContain('more recent decision');
    });

    it('should force reinstate when conflict dialog is confirmed', async () => {
      appsServiceMock.reinstate
        .mockResolvedValueOnce({
          conflict: 'newer_application',
          newerStatus: 'pending',
        })
        .mockResolvedValueOnce(null);

      braDialogMock.create.mockImplementation(
        (options: BraDialogOptions<unknown, unknown>) => {
          if (options.zOnOk) {
            (options.zOnOk as (result: unknown) => void)(null);
          }
          return {afterClosed$: of(true)};
        },
      );

      const harness = await setupWithApp(revokedApp, 'history');
      await harness.clickReinstateAtIndex(0);
      await fixture.whenStable();

      expect(appsServiceMock.reinstate).toHaveBeenCalledTimes(2);
      expect(appsServiceMock.reinstate).toHaveBeenLastCalledWith(
        revokedApp._id,
        true,
      );
    });
  });
});
