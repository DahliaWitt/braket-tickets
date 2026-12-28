import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {ConvexError} from 'convex/values';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {AdminMembersTableComponent} from './members-table.component';
import {AdminMembersTableHarness} from './members-table.component.harness';
import {
  MembersService,
  type MemberWithApplication,
} from '@/features/admin/services/members.service';
import {ApplicationsService} from '@/features/vetting/services/applications.service';
import {AuthService} from '@/core/services/auth.service';
import {CONVEX} from 'convex-angular';
import {BraDialogService} from '@ui/components/composites/dialog/dialog.service';
import {vi, type Mock} from 'vitest';
import {type BraDialogOptions} from '@ui/components/composites/dialog/dialog.component';
import {
  signal,
  computed,
  type Signal,
  type WritableSignal,
} from '@angular/core';
import {type Id, type Doc} from '@convex/_generated/dataModel';
import {api} from '@convex/_generated/api';
import {
  createMockConvexClient,
  type MockConvexClient,
} from '../../../../../testing/mock-types';
import {functionReferenceMatches} from '@/testing/convex-reference-matchers';
import {toast} from 'ngx-sonner';

async function getHarness(
  fix: ComponentFixture<AdminMembersTableComponent>,
): Promise<AdminMembersTableHarness> {
  return TestbedHarnessEnvironment.harnessForFixture(
    fix,
    AdminMembersTableHarness,
  );
}

const TEST_ORGANIZER_ID = 'org1' as Id<'organizers'>;

function setOrganizerInput(
  fix: ComponentFixture<AdminMembersTableComponent>,
  organizerId: Id<'organizers'> = TEST_ORGANIZER_ID,
): void {
  fix.componentRef.setInput('organizerId', organizerId);
}

type MockMembersService = Pick<MembersService, 'revokeMembership'>;
type MockApplicationsService = Pick<
  ApplicationsService,
  'approve' | 'reject' | 'revoke'
>;
interface MockAuthService {
  user: Signal<Doc<'users'> | undefined>;
  currentUser: Signal<Doc<'users'> | null>;
}
interface MockDialogService {
  create: ReturnType<typeof vi.fn>;
}

describe('AdminMembersTableComponent', () => {
  let component: AdminMembersTableComponent;
  let fixture: ComponentFixture<AdminMembersTableComponent>;
  let mockMembersService: MockMembersService;
  let mockAppsService: MockApplicationsService;
  let mockAuthService: MockAuthService;
  let mockDialogService: MockDialogService;
  let mockConvexClient: MockConvexClient;
  let toastSuccessSpy: ReturnType<typeof vi.spyOn>;
  let toastErrorSpy: ReturnType<typeof vi.spyOn>;

  const mockMember: MemberWithApplication = {
    user: {
      _id: 'u1' as Id<'users'>,
      name: 'testuser',
      email: 'test@example.com',
      _creationTime: 1234567890,
    },
    application: {
      _id: 'a1' as Id<'applications'>,
      status: 'pending',
      answers: {},
      userId: 'u1' as Id<'users'>,
    } as Doc<'applications'>,
  };

  const mockApprovedMember: MemberWithApplication = {
    user: {
      _id: 'u2' as Id<'users'>,
      name: 'approved-member',
      email: 'trust@example.com',
      _creationTime: 1234567890,
    },
    application: {
      _id: 'a2' as Id<'applications'>,
      status: 'approved',
      answers: {},
      userId: 'u2' as Id<'users'>,
    } as Doc<'applications'>,
    communityAccessSource: 'approved_application',
  };

  const mockRejectedMember: MemberWithApplication = {
    user: {
      _id: 'u4' as Id<'users'>,
      name: 'rejected-user',
      email: 'rejected@example.com',
      _creationTime: 1234567890,
    },
    application: {
      _id: 'a4' as Id<'applications'>,
      status: 'rejected',
      answers: {},
      userId: 'u4' as Id<'users'>,
    } as Doc<'applications'>,
  };

  beforeEach(async () => {
    vi.restoreAllMocks();
    toastSuccessSpy = vi.spyOn(toast, 'success').mockImplementation(() => '');
    toastErrorSpy = vi.spyOn(toast, 'error').mockImplementation(() => '');

    mockMembersService = {
      revokeMembership: vi.fn().mockResolvedValue({}),
    };

    mockAppsService = {
      approve: vi.fn().mockResolvedValue({}),
      reject: vi.fn().mockResolvedValue({}),
      revoke: vi.fn().mockResolvedValue({}),
    };

    const userSignal: WritableSignal<Doc<'users'> | undefined> = signal({
      _id: 'admin1' as Id<'users'>,
      _creationTime: 1234567890,
    });
    mockAuthService = {
      user: userSignal,
      currentUser: computed(() => userSignal() ?? null),
    };

    mockDialogService = {
      create: vi.fn(),
    };

    const defaultLoadMore = vi.fn().mockReturnValue(false);
    const membersLoad = vi
      .fn()
      .mockImplementation(
        (_query, _args, _options, onData: (data: unknown) => void) => {
          onData({
            results: [mockMember, mockApprovedMember],
            status: 'Exhausted',
            loadMore: defaultLoadMore,
          });
          return () => {
            // unsubscribe noop
          };
        },
      );
    mockConvexClient = createMockConvexClient();
    mockConvexClient.client.onPaginatedUpdate_experimental = membersLoad;
    mockConvexClient.onPaginatedUpdate_experimental = membersLoad;

    await TestBed.configureTestingModule({
      imports: [AdminMembersTableComponent],
      providers: [
        {provide: MembersService, useValue: mockMembersService},
        {provide: ApplicationsService, useValue: mockAppsService},
        {provide: AuthService, useValue: mockAuthService},
        {provide: CONVEX, useValue: mockConvexClient},
        {provide: BraDialogService, useValue: mockDialogService},
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(AdminMembersTableComponent);
    component = fixture.componentInstance;
    setOrganizerInput(fixture);
    await fixture.whenStable();
  });

  it('requests ours source by default', async () => {
    const calls =
      mockConvexClient.client.onPaginatedUpdate_experimental.mock.calls;
    const lastCall = calls[calls.length - 1];
    expect(lastCall[1]).toMatchObject({
      organizerId: TEST_ORGANIZER_ID,
      source: 'ours',
    });
    expect(component.filteredMembers().length).toBe(1);
    expect(component.filteredMembers()[0].user._id).toBe(
      mockApprovedMember.user._id,
    );
  });

  it('shows empty state on shared tab when no trusted communities exist', async () => {
    const onUpdate = vi.fn(
      (queryRef: unknown, _args: unknown, onData: (value: unknown) => void) => {
        if (
          functionReferenceMatches(queryRef, api.communities.trust_links.list)
        ) {
          onData([]);
        }
        return () => undefined;
      },
    );
    mockConvexClient.onUpdate = onUpdate;
    mockConvexClient.client.onUpdate = onUpdate;

    component.setMemberFilter('shared');
    await fixture.whenStable();

    const harness = await getHarness(fixture);
    expect(await harness.getRowCount()).toBe(0);
    expect(await harness.getEmptyStateText()).toContain(
      'no trusted communities configured',
    );
  });

  it('lists shared members for the selected trusted community and lets admins switch trusted communities', async () => {
    const trustedOrgA = 'trusted-org-a' as Id<'organizers'>;
    const trustedOrgB = 'trusted-org-b' as Id<'organizers'>;
    const sharedMemberA: MemberWithApplication = {
      user: {
        _id: 'u3' as Id<'users'>,
        name: 'shared-user-a',
        email: 'shared-a@example.com',
        _creationTime: 1234567890,
      },
      application: null,
      communityAccessSource: 'shared',
      trustedViaOrganizerName: 'Partner Community A',
    };
    const sharedMemberB: MemberWithApplication = {
      user: {
        _id: 'u4' as Id<'users'>,
        name: 'shared-user-b',
        email: 'shared-b@example.com',
        _creationTime: 1234567890,
      },
      application: null,
      communityAccessSource: 'shared',
      trustedViaOrganizerName: 'Partner Community B',
    };

    const sharedConvexMock = createMockConvexClient();
    const onUpdate = vi.fn(
      (queryRef: unknown, _args: unknown, onData: (value: unknown) => void) => {
        if (
          functionReferenceMatches(queryRef, api.communities.trust_links.list)
        ) {
          onData([
            {
              direction: 'outgoing',
              trustingOrganizerId: TEST_ORGANIZER_ID,
              trustedOrganizerId: trustedOrgA,
              trustingOrganizerName: 'Host Community',
              trustedOrganizerName: 'Partner Community A',
              trustedMemberCount: 1,
            },
            {
              direction: 'outgoing',
              trustingOrganizerId: TEST_ORGANIZER_ID,
              trustedOrganizerId: trustedOrgB,
              trustingOrganizerName: 'Host Community',
              trustedOrganizerName: 'Partner Community B',
              trustedMemberCount: 1,
            },
          ]);
        }
        return () => undefined;
      },
    );
    const sharedLoad = vi
      .fn()
      .mockImplementation(
        (
          _query: unknown,
          args: {source?: string; trustedOrganizerId?: string},
          _options: unknown,
          onData: (data: unknown) => void,
        ) => {
          const results =
            args.source === 'shared'
              ? args.trustedOrganizerId === trustedOrgB
                ? [sharedMemberB]
                : [sharedMemberA]
              : [mockApprovedMember];
          onData({
            results,
            status: 'Exhausted',
            loadMore: vi.fn().mockReturnValue(false),
          });
          return () => undefined;
        },
      );
    sharedConvexMock.onUpdate = onUpdate;
    sharedConvexMock.client.onUpdate = onUpdate;
    sharedConvexMock.onPaginatedUpdate_experimental = sharedLoad;
    sharedConvexMock.client.onPaginatedUpdate_experimental = sharedLoad;

    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [AdminMembersTableComponent],
      providers: [
        {provide: MembersService, useValue: mockMembersService},
        {provide: ApplicationsService, useValue: mockAppsService},
        {provide: AuthService, useValue: mockAuthService},
        {provide: CONVEX, useValue: sharedConvexMock},
        {provide: BraDialogService, useValue: mockDialogService},
      ],
    }).compileComponents();

    const sharedFixture = TestBed.createComponent(AdminMembersTableComponent);
    const sharedComponent = sharedFixture.componentInstance;
    setOrganizerInput(sharedFixture);
    await sharedFixture.whenStable();

    sharedComponent.setMemberFilter('shared');
    await sharedFixture.whenStable();

    const sharedHarness = await TestbedHarnessEnvironment.harnessForFixture(
      sharedFixture,
      AdminMembersTableHarness,
    );
    expect(await sharedHarness.getFilterLabels()).toEqual(['OURS', 'SHARED']);
    expect(await sharedHarness.hasTrustedCommunitySelect()).toBe(true);
    expect(await sharedHarness.getNameAt(0)).toBe('shared-user-a');

    const managedViaText = await sharedHarness.getSharedManagedViaAt(0);
    expect(managedViaText).toContain('Managed via trusted community');
    expect(managedViaText).toContain('Partner Community A');
    expect(await sharedHarness.isRevokeMembershipHiddenAt(0)).toBe(true);

    await sharedHarness.selectTrustedCommunity(trustedOrgB);
    await sharedFixture.whenStable();
    expect(await sharedHarness.getNameAt(0)).toBe('shared-user-b');

    sharedComponent.revokeMembership(sharedMemberA);
    expect(mockDialogService.create).not.toHaveBeenCalled();
    expect(mockMembersService.revokeMembership).not.toHaveBeenCalled();
  });

  it.each([
    ['magic_link', 'MAGIC LINK'],
    ['direct_member', 'DIRECT MEMBER'],
  ] as const)('labels %s access as %s', (communityAccessSource, label) => {
    expect(
      component.getMemberStatusLabel({
        ...mockMember,
        application: null,
        communityAccessSource,
      }),
    ).toBe(label);
  });

  it('should pass organizerId to query when input is set', async () => {
    fixture.componentRef.setInput('organizerId', 'org42');
    await fixture.whenStable();

    const calls =
      mockConvexClient.client.onPaginatedUpdate_experimental.mock.calls;
    // The most recent call should include organizerId in args (args are resolved before being passed)
    const lastCall = calls[calls.length - 1];
    const resolvedArgs = lastCall[1] as Record<string, unknown>;
    expect(resolvedArgs).toMatchObject({organizerId: 'org42'});
  });

  describe('loadMore error handling', () => {
    it('should show error toast when loadMore fails', async () => {
      let onErrorCallback: ((error: Error) => unknown) | undefined;
      const loadMoreSpy = vi.fn().mockImplementation(() => {
        onErrorCallback?.(new Error('Network error'));
        return true;
      });

      const paginationConvexMock: MockConvexClient = createMockConvexClient();
      paginationConvexMock.client.onPaginatedUpdate_experimental = vi
        .fn()
        .mockImplementation(
          (
            _query,
            _args,
            _options,
            onData: (data: unknown) => void,
            onError: (error: Error) => unknown,
          ) => {
            onErrorCallback = onError;
            onData({
              results: [mockMember],
              status: 'CanLoadMore',
              loadMore: loadMoreSpy,
            });
            return () => {
              // unsubscribe noop
            };
          },
        );
      paginationConvexMock.onPaginatedUpdate_experimental =
        paginationConvexMock.client.onPaginatedUpdate_experimental;

      // Create a new component with pagination-enabled initial load
      const paginationMock = {
        revokeMembership: vi.fn(),
      };

      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [AdminMembersTableComponent],
        providers: [
          {provide: MembersService, useValue: paginationMock},
          {provide: ApplicationsService, useValue: mockAppsService},
          {provide: AuthService, useValue: mockAuthService},
          {provide: CONVEX, useValue: paginationConvexMock},
          {provide: BraDialogService, useValue: mockDialogService},
        ],
      }).compileComponents();

      const paginationFixture = TestBed.createComponent(
        AdminMembersTableComponent,
      );
      const paginationComponent = paginationFixture.componentInstance;
      setOrganizerInput(paginationFixture);

      // Wait for initial load (isDone: false, has cursor)
      await paginationFixture.whenStable();

      // Now loadMore should trigger the mocked pagination error callback
      paginationComponent.loadMore();

      expect(loadMoreSpy).toHaveBeenCalledWith(20);
      expect(toastErrorSpy).toHaveBeenCalledWith(
        expect.stringMatching(/failed to load more/i),
      );
    });
  });

  it('shows admin warning in revoke dialog for community admin members', async () => {
    const adminMember: MemberWithApplication = {
      ...mockApprovedMember,
      isCommunityAdmin: true,
    };

    await component.revokeMembership(adminMember);
    expect(mockDialogService.create).toHaveBeenCalled();
    const config = (mockDialogService.create as unknown as Mock).mock
      .calls[0][0] as BraDialogOptions<unknown, unknown>;
    expect(config.zDescription).toContain('community admin role');
  });

  it('shows standard description in revoke dialog for non-admin members', async () => {
    await component.revokeMembership(mockApprovedMember);
    expect(mockDialogService.create).toHaveBeenCalled();
    const config = (mockDialogService.create as unknown as Mock).mock
      .calls[0][0] as BraDialogOptions<unknown, unknown>;
    expect(config.zDescription).not.toContain('community admin role');
    expect(config.zDescription).toContain('ticket access');
  });

  it('should call revoke service when dialog confirmed', async () => {
    const mockReasonInstance = {reason: () => ''};
    (mockDialogService.create as unknown as Mock).mockImplementation(
      (config: {zOnOk: (instance: unknown) => void}) => {
        config.zOnOk(mockReasonInstance);
      },
    );

    await component.revokeMembership(mockApprovedMember);
    await fixture.whenStable();

    // When member has an application, only appsService.revoke is called
    // (it handles both application status and user flags atomically)
    expect(mockAppsService.revoke).toHaveBeenCalledWith('a2', undefined);
    expect(mockMembersService.revokeMembership).not.toHaveBeenCalled();
    expect(toastSuccessSpy).toHaveBeenCalledWith('membership revoked');
  });

  it('should pass reason to revoke when dialog returns a value', async () => {
    const mockReasonInstance = {reason: () => 'Violated community guidelines'};
    (mockDialogService.create as unknown as Mock).mockImplementation(
      (config: {zOnOk: (instance: unknown) => void}) => {
        config.zOnOk(mockReasonInstance);
      },
    );

    await component.revokeMembership(mockApprovedMember);
    await fixture.whenStable();

    expect(mockAppsService.revoke).toHaveBeenCalledWith(
      'a2',
      'Violated community guidelines',
    );
  });

  it('should pass organizerId to revokeMembership when member has no application', async () => {
    fixture.componentRef.setInput('organizerId', 'org1');
    await fixture.whenStable();

    const memberNoApp: MemberWithApplication = {
      user: {
        _id: 'u3' as Id<'users'>,
        name: 'noapp',
        email: 'no@app.com',
        _creationTime: 0,
      },
      application: null,
      communityAccessSource: 'direct_member',
    };

    (mockDialogService.create as unknown as Mock).mockImplementation(
      (config: {zOnOk: () => void}) => {
        config.zOnOk();
      },
    );

    await component.revokeMembership(memberNoApp);
    await fixture.whenStable();

    expect(mockMembersService.revokeMembership).toHaveBeenCalledWith(
      'u3',
      'org1',
    );
    expect(mockAppsService.revoke).not.toHaveBeenCalled();
  });

  it('shows LAST_ADMIN error toast when revoking the last community admin', async () => {
    (mockAppsService.revoke as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new ConvexError({code: 'LAST_ADMIN', message: 'last admin'}),
    );

    (mockDialogService.create as unknown as Mock).mockImplementation(
      (config: {zOnOk: (instance: unknown) => void}) => {
        config.zOnOk({reason: () => undefined});
      },
    );

    await component.revokeMembership(mockApprovedMember);
    await fixture.whenStable();

    expect(toastErrorSpy).toHaveBeenCalledWith(
      expect.stringMatching(/last community admin/i),
    );
  });

  it('shows generic error toast when revoke fails for non-LAST_ADMIN reason', async () => {
    (mockAppsService.revoke as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('network failure'),
    );

    (mockDialogService.create as unknown as Mock).mockImplementation(
      (config: {zOnOk: (instance: unknown) => void}) => {
        config.zOnOk({reason: () => undefined});
      },
    );

    await component.revokeMembership(mockApprovedMember);
    await fixture.whenStable();

    expect(toastErrorSpy).toHaveBeenCalledWith(
      expect.stringMatching(/failed to revoke/i),
    );
  });

  it('should approve application', async () => {
    await component.updateAppStatus(mockMember, 'approved');
    expect(mockAppsService.approve).toHaveBeenCalledWith('a1');
    expect(toastSuccessSpy).toHaveBeenCalledWith(
      expect.stringMatching(/approved/i),
    );
  });

  it('guards against double-firing approve while the mutation is in flight', async () => {
    let resolveApprove!: (value: unknown) => void;
    (mockAppsService.approve as unknown as Mock).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveApprove = resolve;
        }),
    );

    component.updateAppStatus(mockMember, 'approved');
    expect(component.isRowPending(mockMember)).toBe(true);
    expect(component.isActionPending(mockMember, 'approved')).toBe(true);

    // A second click on the same row is swallowed by the row-pending guard.
    component.updateAppStatus(mockMember, 'approved');
    expect(mockAppsService.approve).toHaveBeenCalledTimes(1);

    resolveApprove({});
    await fixture.whenStable();
    expect(component.isRowPending(mockMember)).toBe(false);
  });

  it('should reject application with reason dialog', async () => {
    const mockReasonInstance = {reason: () => 'Not eligible'};
    (mockDialogService.create as unknown as Mock).mockImplementation(
      (config: {zOnOk: (instance: unknown) => void}) => {
        config.zOnOk(mockReasonInstance);
      },
    );

    await component.updateAppStatus(mockMember, 'rejected');
    await fixture.whenStable();

    expect(mockDialogService.create).toHaveBeenCalled();
    const config = (mockDialogService.create as unknown as Mock).mock
      .calls[0][0] as BraDialogOptions<unknown, unknown>;
    expect(config.zData).toEqual({
      visibilityLabel: expect.stringMatching(
        /visible to the applicant/i,
      ) as string,
      reasonLabel: 'Deny reason',
      placeholder: expect.stringMatching(/optional/i) as string,
    });
    expect(mockAppsService.reject).toHaveBeenCalledWith('a1', 'Not eligible');
    expect(toastSuccessSpy).toHaveBeenCalledWith(
      expect.stringMatching(/rejected/i),
    );
  });

  it('should block invalid review transitions with a visible toast', async () => {
    await component.updateAppStatus(mockRejectedMember, 'approved');

    expect(mockAppsService.approve).not.toHaveBeenCalled();
    expect(mockDialogService.create).not.toHaveBeenCalled();
    expect(toastErrorSpy).toHaveBeenCalledWith(
      expect.stringMatching(/only pending/i),
    );
  });

  describe('DOM rendering via harness', () => {
    it('approved member: name, email, and APPROVED status badge are visible', async () => {
      const harness = await getHarness(fixture);
      await fixture.whenStable();

      const rowCount = await harness.getRowCount();
      expect(rowCount).toBe(1);

      // Find the approved member row by name
      const rows = await harness.getAllRows();
      const approvedRow = rows.find((r) => r.name === 'approved-member');
      expect(approvedRow).toBeDefined();
      expect(approvedRow?.email).toBe('trust@example.com');
      expect(approvedRow?.status).toBe('APPROVED');
    });

    it('labels the revoke action with the member name', async () => {
      const harness = await getHarness(fixture);
      await fixture.whenStable();

      expect(await harness.getActionAriaLabelsAt(0)).toContain(
        'Revoke membership for approved-member, trust@example.com, id U2',
      );
    });

    it('empty state: shows "NO MEMBERS FOUND" and zero rows when no members are returned', async () => {
      // Reconfigure convex to return empty results
      const emptyConvexMock = createMockConvexClient();
      const emptyLoad = vi
        .fn()
        .mockImplementation(
          (
            _query: unknown,
            _args: unknown,
            _options: unknown,
            onData: (data: unknown) => void,
          ) => {
            onData({
              results: [],
              status: 'Exhausted',
              loadMore: vi.fn().mockReturnValue(false),
            });
            return () => {
              // unsubscribe noop
            };
          },
        );
      emptyConvexMock.onPaginatedUpdate_experimental = emptyLoad;
      emptyConvexMock.client.onPaginatedUpdate_experimental = emptyLoad;

      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [AdminMembersTableComponent],
        providers: [
          {provide: MembersService, useValue: mockMembersService},
          {provide: ApplicationsService, useValue: mockAppsService},
          {provide: AuthService, useValue: mockAuthService},
          {provide: CONVEX, useValue: emptyConvexMock},
          {provide: BraDialogService, useValue: mockDialogService},
        ],
      }).compileComponents();

      const emptyFixture = TestBed.createComponent(AdminMembersTableComponent);
      setOrganizerInput(emptyFixture);
      await emptyFixture.whenStable();

      const harness = await TestbedHarnessEnvironment.harnessForFixture(
        emptyFixture,
        AdminMembersTableHarness,
      );

      expect(await harness.getRowCount()).toBe(0);
      expect(await harness.hasEmptyState()).toBe(true);
      expect(await harness.getEmptyStateText()).toContain('no members found');
    });

    it('rejected applicant: row is excluded from member-management rows', async () => {
      const rejectedConvexMock = createMockConvexClient();
      const rejectedLoad = vi
        .fn()
        .mockImplementation(
          (
            _query: unknown,
            _args: unknown,
            _options: unknown,
            onData: (data: unknown) => void,
          ) => {
            onData({
              results: [mockApprovedMember, mockRejectedMember],
              status: 'Exhausted',
              loadMore: vi.fn().mockReturnValue(false),
            });
            return () => {
              // unsubscribe noop
            };
          },
        );
      rejectedConvexMock.onPaginatedUpdate_experimental = rejectedLoad;
      rejectedConvexMock.client.onPaginatedUpdate_experimental = rejectedLoad;

      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [AdminMembersTableComponent],
        providers: [
          {provide: MembersService, useValue: mockMembersService},
          {provide: ApplicationsService, useValue: mockAppsService},
          {provide: AuthService, useValue: mockAuthService},
          {provide: CONVEX, useValue: rejectedConvexMock},
          {provide: BraDialogService, useValue: mockDialogService},
        ],
      }).compileComponents();

      const rejectedFixture = TestBed.createComponent(
        AdminMembersTableComponent,
      );
      setOrganizerInput(rejectedFixture);
      await rejectedFixture.whenStable();

      const harness = await TestbedHarnessEnvironment.harnessForFixture(
        rejectedFixture,
        AdminMembersTableHarness,
      );

      expect(await harness.getRowCount()).toBe(1);
      const rows = await harness.getAllRows();
      expect(rows[0].name).toBe('approved-member');
      expect(rows[0].email).toBe('trust@example.com');
      expect(rows[0].status).toBe('APPROVED');
    });

    it('does not show REVOKE MEMBERSHIP for the currently logged-in admin', async () => {
      // The current admin is 'admin1'; set up an approved member with that same id
      const selfMember: MemberWithApplication = {
        user: {
          _id: 'admin1' as Id<'users'>,
          name: 'current-admin',
          email: 'admin@example.com',
          _creationTime: 1234567890,
        },
        application: {
          _id: 'a99' as Id<'applications'>,
          status: 'approved',
          answers: {},
          userId: 'admin1' as Id<'users'>,
        } as Doc<'applications'>,
        communityAccessSource: 'approved_application',
      };

      const otherMember: MemberWithApplication = {
        user: {
          _id: 'u99' as Id<'users'>,
          name: 'other-member',
          email: 'other@example.com',
          _creationTime: 1234567890,
        },
        application: null,
        communityAccessSource: 'magic_link',
      };

      const selfConvexMock = createMockConvexClient();
      const selfLoad = vi
        .fn()
        .mockImplementation(
          (
            _query: unknown,
            _args: unknown,
            _options: unknown,
            onData: (data: unknown) => void,
          ) => {
            onData({
              results: [selfMember, otherMember],
              status: 'Exhausted',
              loadMore: vi.fn().mockReturnValue(false),
            });
            return () => {
              // unsubscribe noop
            };
          },
        );
      selfConvexMock.onPaginatedUpdate_experimental = selfLoad;
      selfConvexMock.client.onPaginatedUpdate_experimental = selfLoad;

      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [AdminMembersTableComponent],
        providers: [
          {provide: MembersService, useValue: mockMembersService},
          {provide: ApplicationsService, useValue: mockAppsService},
          {provide: AuthService, useValue: mockAuthService},
          {provide: CONVEX, useValue: selfConvexMock},
          {provide: BraDialogService, useValue: mockDialogService},
        ],
      }).compileComponents();

      const selfFixture = TestBed.createComponent(AdminMembersTableComponent);
      setOrganizerInput(selfFixture);
      await selfFixture.whenStable();

      const harness = await TestbedHarnessEnvironment.harnessForFixture(
        selfFixture,
        AdminMembersTableHarness,
      );

      // Row 0 is the current admin — REVOKE MEMBERSHIP must not appear
      expect(await harness.isRevokeMembershipHiddenAt(0)).toBe(true);
      // Row 1 is another member — REVOKE MEMBERSHIP must appear
      expect(await harness.isRevokeMembershipHiddenAt(1)).toBe(false);

      // A row with no available action shows a dash instead of an empty
      // cell, in both the desktop table and the mobile card.
      expect(await harness.hasNoActionsPlaceholderAt(0)).toBe(true);
      expect(await harness.hasNoActionsPlaceholderAt(1)).toBe(false);
      expect(await harness.getNoActionsPlaceholderCount()).toBe(2);
    });

    it('member without email: shows "No email" instead of blank cell', async () => {
      const noEmailMember: MemberWithApplication = {
        user: {
          _id: 'u5' as Id<'users'>,
          name: 'no-email-user',
          _creationTime: 1234567890,
        },
        application: null,
        communityAccessSource: 'magic_link',
      };

      const noEmailConvexMock = createMockConvexClient();
      const noEmailLoad = vi
        .fn()
        .mockImplementation(
          (
            _query: unknown,
            _args: unknown,
            _options: unknown,
            onData: (data: unknown) => void,
          ) => {
            onData({
              results: [noEmailMember],
              status: 'Exhausted',
              loadMore: vi.fn().mockReturnValue(false),
            });
            return () => {
              // unsubscribe noop
            };
          },
        );
      noEmailConvexMock.onPaginatedUpdate_experimental = noEmailLoad;
      noEmailConvexMock.client.onPaginatedUpdate_experimental = noEmailLoad;

      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [AdminMembersTableComponent],
        providers: [
          {provide: MembersService, useValue: mockMembersService},
          {provide: ApplicationsService, useValue: mockAppsService},
          {provide: AuthService, useValue: mockAuthService},
          {provide: CONVEX, useValue: noEmailConvexMock},
          {provide: BraDialogService, useValue: mockDialogService},
        ],
      }).compileComponents();

      const noEmailFixture = TestBed.createComponent(
        AdminMembersTableComponent,
      );
      setOrganizerInput(noEmailFixture);
      await noEmailFixture.whenStable();

      const harness = await TestbedHarnessEnvironment.harnessForFixture(
        noEmailFixture,
        AdminMembersTableHarness,
      );

      const rows = await harness.getAllRows();
      expect(rows[0].email).toBe('No email');
    });
  });

  describe('search filtering (server-side)', () => {
    let searchFixture: ComponentFixture<AdminMembersTableComponent>;
    let searchComponent: AdminMembersTableComponent;
    let searchHarness: AdminMembersTableHarness;
    let searchConvexMock: MockConvexClient;

    const alice: MemberWithApplication = {
      user: {
        _id: 'uAlice' as Id<'users'>,
        name: 'Alice Wonderland',
        email: 'alice@example.com',
        _creationTime: 1234567890,
      },
      application: null,
      communityAccessSource: 'approved_application',
    };

    const bob: MemberWithApplication = {
      user: {
        _id: 'uBob' as Id<'users'>,
        name: 'Bob Builder',
        email: 'bob@builder.org',
        _creationTime: 1234567890,
      },
      application: null,
      communityAccessSource: 'direct_member',
    };

    const charlie: MemberWithApplication = {
      user: {
        _id: 'uCharlie' as Id<'users'>,
        name: 'Charlie Shared',
        email: 'charlie@shared.com',
        _creationTime: 1234567890,
      },
      application: null,
      communityAccessSource: 'shared',
      trustedViaOrganizerName: 'Partner Org',
    };

    const directSearchMembers = [alice, bob];
    const sharedSearchMembers = [charlie];
    const trustedOrgId = 'trusted-org-1' as Id<'organizers'>;
    let searchCappedResponse = false;

    /** Simulates server-side browse + searchMembers queries in the mock. */
    function createResponsiveBrowseMock() {
      return vi
        .fn()
        .mockImplementation(
          (
            _query: unknown,
            args: {source?: 'ours' | 'shared'},
            _options: unknown,
            onData: (data: unknown) => void,
          ) => {
            onData({
              results:
                args.source === 'shared'
                  ? sharedSearchMembers
                  : directSearchMembers,
              status: 'Exhausted',
              loadMore: vi.fn().mockReturnValue(false),
            });
            return () => undefined;
          },
        );
    }

    function createResponsiveQueryMock() {
      return vi.fn().mockImplementation(
        (
          queryRef: unknown,
          args: {
            organizerId: string;
            search?: string;
            source?: 'ours' | 'shared';
            trustedOrganizerId?: string;
          },
          onData: (data: unknown) => void,
        ) => {
          if (
            functionReferenceMatches(queryRef, api.communities.trust_links.list)
          ) {
            onData([
              {
                direction: 'outgoing',
                trustingOrganizerId: TEST_ORGANIZER_ID,
                trustedOrganizerId: trustedOrgId,
                trustingOrganizerName: 'Host Community',
                trustedOrganizerName: 'Partner Org',
                trustedMemberCount: 1,
              },
            ]);
          } else if (
            functionReferenceMatches(queryRef, api.users.profile.searchMembers)
          ) {
            const pool =
              args.source === 'shared'
                ? sharedSearchMembers
                : directSearchMembers;
            const term = (args.search ?? '').toLowerCase();
            const results = pool.filter((m) => {
              const name = (
                (m.user as {name?: string}).name ?? ''
              ).toLowerCase();
              const email = (
                (m.user as {email?: string}).email ?? ''
              ).toLowerCase();
              return name.includes(term) || email.includes(term);
            });
            onData({results, searchCapped: searchCappedResponse});
          }
          return () => undefined;
        },
      );
    }

    /**
     * Types into the search input and waits for the 300ms debounce + Angular
     * stabilization so the server-side query fires with the new search arg.
     */
    async function searchAndWait(value: string) {
      await searchHarness.setSearchValue(value);
      await vi.advanceTimersByTimeAsync(300);
      // jsdom 31 schedules rAF via setTimeout (not setInterval), so zoneless CD
      // cannot auto-tick while setTimeout is faked; flush it explicitly.
      searchFixture.detectChanges();
      await searchFixture.whenStable();
    }

    beforeEach(async () => {
      vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
      searchCappedResponse = false;

      searchConvexMock = createMockConvexClient();
      const browseLoad = createResponsiveBrowseMock();
      const queryLoad = createResponsiveQueryMock();
      searchConvexMock.onPaginatedUpdate_experimental = browseLoad;
      searchConvexMock.client.onPaginatedUpdate_experimental = browseLoad;
      searchConvexMock.onUpdate = queryLoad;
      searchConvexMock.client.onUpdate = queryLoad;

      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [AdminMembersTableComponent],
        providers: [
          {provide: MembersService, useValue: mockMembersService},
          {provide: ApplicationsService, useValue: mockAppsService},
          {provide: AuthService, useValue: mockAuthService},
          {provide: CONVEX, useValue: searchConvexMock},
          {provide: BraDialogService, useValue: mockDialogService},
        ],
      }).compileComponents();

      searchFixture = TestBed.createComponent(AdminMembersTableComponent);
      searchComponent = searchFixture.componentInstance;
      setOrganizerInput(searchFixture);
      // Render synchronously: fake setTimeout leaves the zoneless scheduler on a
      // timer race that hangs on CI.
      searchFixture.detectChanges();
      await searchFixture.whenStable();

      searchHarness = await TestbedHarnessEnvironment.harnessForFixture(
        searchFixture,
        AdminMembersTableHarness,
      );
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('should pass search term to searchMembers query after debounce', async () => {
      await searchAndWait('Alice');

      const searchCalls = searchConvexMock.client.onUpdate.mock.calls.filter(
        (call) =>
          functionReferenceMatches(call[0], api.users.profile.searchMembers),
      );
      expect(searchCalls.length).toBeGreaterThan(0);
      const lastCall = searchCalls[searchCalls.length - 1];
      expect(lastCall[1]).toMatchObject({
        organizerId: TEST_ORGANIZER_ID,
        search: 'Alice',
        source: 'ours',
      });
    });

    it('should clear search and show paginated members again', async () => {
      await searchAndWait('Alice');
      expect(await searchHarness.getRowCount()).toBe(1);

      await searchAndWait('');
      expect(await searchHarness.getRowCount()).toBe(2);
    });

    it('should scope search to the active tab (ours vs shared)', async () => {
      await searchAndWait('Bob');
      expect(await searchHarness.getRowCount()).toBe(1);
      expect(await searchHarness.getNameAt(0)).toBe('Bob Builder');

      await searchAndWait('Charlie');
      expect(await searchHarness.getRowCount()).toBe(0);

      searchComponent.setMemberFilter('shared');
      searchFixture.detectChanges();
      await searchFixture.whenStable();
      expect(await searchHarness.getRowCount()).toBe(1);
      expect(await searchHarness.getNameAt(0)).toBe('Charlie Shared');
    });

    it('shows a loud narrow-your-search notice when searchCapped is true', async () => {
      searchCappedResponse = true;
      await searchAndWait('a');

      expect(await searchHarness.hasSearchCappedNotice()).toBe(true);
      expect(await searchHarness.getSearchCappedNoticeText()).toMatch(
        /fuller name or exact email/i,
      );
    });

    it('should show search-specific empty state when no results match', async () => {
      await searchAndWait('nonexistent');

      expect(await searchHarness.getRowCount()).toBe(0);
      expect(await searchHarness.hasEmptyState()).toBe(true);
      const emptyText = await searchHarness.getEmptyStateText();
      expect(emptyText).toContain('no results for');
      expect(emptyText).toContain('nonexistent');
    });
  });
});
