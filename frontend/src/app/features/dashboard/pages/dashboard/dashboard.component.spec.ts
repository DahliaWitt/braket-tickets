import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {DashboardComponent} from './dashboard.component';
import {DashboardComponentHarness} from './dashboard.component.harness';
import {AuthService} from '@/core/services/auth.service';
import {
  DashboardDataService,
  type EventAvailability,
} from '@/features/dashboard/services/dashboard-data.service';
import {
  DashboardPageDataService,
  type DashboardApproval,
  type DashboardApplication,
} from '@/features/dashboard/services/dashboard-page-data.service';
import {provideRouter} from '@angular/router';
import {signal} from '@angular/core';
import {IMAGE_LOADER} from '@angular/common';
import {createBraketImageLoader} from '@/core/image-loader/braket-image-loader';
import {type UpcomingEvent} from '@/core/models/event.types';
import {type Community} from '@/core/services/communities.service';
import {vi, beforeAll, describe, it, expect, beforeEach} from 'vitest';
import type {Id} from '@convex/_generated/dataModel';
import type {CommunityPublicationStatus} from '@shared/domain/community-publication-status';

// ---------------------------------------------------------------------------
// Mock data
// ---------------------------------------------------------------------------

const ORG_ID_A = 'org-a' as Id<'organizers'>;
const ORG_ID_B = 'org-b' as Id<'organizers'>;
const applicationId = (id: string) => id as Id<'applications'>;

const mockEvent: UpcomingEvent = {
  _id: '1' as Id<'events'>,
  _creationTime: 123,
  totalTickets: 100,
  title: 'Test Event',
  date: '2024-12-25',
  location: 'Cyber City',
  description: 'A test event',
  ticketTiers: [
    {
      id: 'regular',
      name: 'Regular',
      pricing: {kind: 'fixed', priceCents: 5000},
    },
  ],
  status: 'published',
  organizerId: ORG_ID_A,
  visibility: 'private',
} as never;

const mockPublicEvent: UpcomingEvent = {
  _id: '2' as Id<'events'>,
  _creationTime: 124,
  totalTickets: 200,
  title: 'Public Party',
  date: '2024-12-30',
  location: 'Open Square',
  description: 'A public event',
  ticketTiers: [
    {
      id: 'regular',
      name: 'Regular',
      pricing: {kind: 'fixed', priceCents: 3000},
    },
  ],
  status: 'published',
  organizerId: ORG_ID_B,
  visibility: 'public',
} as never;

const mockViewableEvent: UpcomingEvent = {
  _id: '3' as Id<'events'>,
  _creationTime: 125,
  totalTickets: 50,
  title: 'Viewable Event',
  date: '2024-12-31',
  location: 'Gallery',
  description: 'A viewable event',
  ticketTiers: [
    {
      id: 'regular',
      name: 'Regular',
      pricing: {kind: 'fixed', priceCents: 4000},
    },
  ],
  status: 'published',
  organizerId: ORG_ID_B,
  visibility: 'public_viewable',
} as never;

interface PublicCommunity {
  _id: Id<'organizers'>;
  name: string;
  status: CommunityPublicationStatus;
  description?: string;
  slug?: string;
  logoUrl?: string;
}

const mockApprovals: DashboardApproval[] = [
  {
    organizerId: ORG_ID_A,
    organizerName: 'Underground Collective',
    source: 'direct',
  },
];

const mockPublicCommunities: PublicCommunity[] = [
  {
    _id: ORG_ID_A,
    name: 'Underground Collective',
    status: 'published',
    description: 'A community',
  },
  {
    _id: ORG_ID_B,
    name: 'Open Events',
    status: 'published',
    description: 'Public events',
  },
];

const mockPublicCommunitiesWithDraft: PublicCommunity[] = [
  {
    _id: ORG_ID_A,
    name: 'Underground Collective',
    status: 'published',
    description: 'A community',
  },
  {
    _id: ORG_ID_B,
    name: 'Open Events',
    status: 'draft',
    description: 'Public events',
  },
];

// ---------------------------------------------------------------------------
// Signals for DashboardDataService mock
// ---------------------------------------------------------------------------

const applicationStatusSignal = signal<string | null>(null);
const applicationReasonSignal = signal<string | null>(null);
const eventsSignal = signal<UpcomingEvent[]>([mockEvent]);
const communitiesSignal = signal<Community[]>([]);
const eventAvailabilitySignal = signal<Record<string, EventAvailability>>({});
const isLoadingSignal = signal(false);
const hasLoadErrorSignal = signal(false);
const approvalsSignal = signal<DashboardApproval[]>([]);
const approvalsLoadingSignal = signal(false);
const myApplicationsSignal = signal<typeof myApplicationsData>([]);
const myApplicationsLoadingSignal = signal(false);
const publicCommunitiesSignal = signal<PublicCommunity[]>([]);

const dashboardDataMock = {
  dashboardResource: {
    reload: vi.fn(),
  },
  applicationStatus: applicationStatusSignal,
  applicationReason: applicationReasonSignal,
  events: eventsSignal,
  communities: communitiesSignal,
  eventAvailability: eventAvailabilitySignal,
  isLoading: isLoadingSignal,
  hasLoadError: hasLoadErrorSignal,
};

const dashboardPageDataMock = {
  approvals: approvalsSignal,
  approvalsLoading: approvalsLoadingSignal,
  myApplications: myApplicationsSignal,
  myApplicationsLoading: myApplicationsLoadingSignal,
  publicCommunities: publicCommunitiesSignal,
};

const userSignal = signal({_id: '123', name: 'testuser'});
const userRoleSignal = signal('user');

const authSettledSignal = signal(true);
const authServiceMock = {
  user: userSignal,
  userRole: userRoleSignal,
  authSettled: authSettledSignal,
  isCommunityAdmin: signal(false),
  isScannerStaff: signal(false),
  isScannerStaffLoading: signal(false),
  isSyncingUser: signal(false),
  logout: vi.fn(),
};

let approvalsData: DashboardApproval[] = [];
let myApplicationsData: DashboardApplication[] = [];
let publicCommunitiesData: PublicCommunity[] = [];

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('DashboardComponent', () => {
  let fixture: ComponentFixture<DashboardComponent>;
  let harness: DashboardComponentHarness;

  beforeAll(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  });

  function setup(options?: {
    approvals?: DashboardApproval[];
    myApplications?: typeof myApplicationsData;
    publicCommunities?: PublicCommunity[];
    events?: UpcomingEvent[];
    applicationStatus?: string | null;
    eventAvailability?: Record<string, EventAvailability>;
    hasLoadError?: boolean;
  }) {
    // Configure data before TestBed creation (effects fire during component init)
    approvalsData = options?.approvals ?? [];
    myApplicationsData = options?.myApplications ?? [];
    publicCommunitiesData = options?.publicCommunities ?? [];
    applicationStatusSignal.set(options?.applicationStatus ?? null);
    applicationReasonSignal.set(null);
    eventsSignal.set(options?.events ?? [mockEvent]);
    communitiesSignal.set([]);
    eventAvailabilitySignal.set(options?.eventAvailability ?? {});
    isLoadingSignal.set(false);
    authSettledSignal.set(true);
    hasLoadErrorSignal.set(options?.hasLoadError ?? false);
    approvalsSignal.set(approvalsData);
    approvalsLoadingSignal.set(false);
    myApplicationsSignal.set(myApplicationsData);
    myApplicationsLoadingSignal.set(false);
    publicCommunitiesSignal.set(publicCommunitiesData);
    userRoleSignal.set('user');
  }

  async function createComponent(): Promise<void> {
    TestBed.configureTestingModule({
      imports: [DashboardComponent],
      providers: [
        provideRouter([{path: '**', children: []}]),
        {provide: AuthService, useValue: authServiceMock},
        {provide: DashboardDataService, useValue: dashboardDataMock},
        // NgOptimizedImage requires a loader when templates use ngSrcset.
        // Use the real loader (passthrough on non-Cloudflare origins) so the
        // spec stays locked to production behavior.
        {
          provide: IMAGE_LOADER,
          useFactory: () => createBraketImageLoader('http://localhost'),
        },
      ],
    });
    TestBed.overrideComponent(DashboardComponent, {
      set: {
        providers: [
          {provide: DashboardPageDataService, useValue: dashboardPageDataMock},
        ],
      },
    });
    await TestBed.compileComponents();

    fixture = TestBed.createComponent(DashboardComponent);
    await fixture.whenStable();

    harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      DashboardComponentHarness,
    );
  }

  function purchaseAccessFor(
    events: Pick<UpcomingEvent, '_id'>[],
  ): Record<string, EventAvailability> {
    return Object.fromEntries(
      events.map((event) => [
        event._id,
        {
          isSoldOut: false,
          userTicketCount: 0,
          ticketSalesStatus: 'active' as const,
          purchaseAccess: {allowed: true, source: 'direct' as const},
        },
      ]),
    );
  }

  beforeEach(() => {
    // Reset TestBed between tests so the Convex client mock call counter resets
    TestBed.resetTestingModule();
  });

  // -----------------------------------------------------------------------
  // New user state (no community relationships)
  // -----------------------------------------------------------------------
  describe('new user state', () => {
    it('should detect new user when no approvals and no application', async () => {
      setup({approvals: [], applicationStatus: null});
      await createComponent();
      expect(fixture.componentInstance.isNewUser()).toBe(true);
    });

    it('should show "find your people" heading for new users', async () => {
      setup({
        approvals: [],
        applicationStatus: null,
        publicCommunities: mockPublicCommunities,
      });
      await createComponent();

      const heading = await harness.getNewUserHeading();
      expect(heading).toBe('find your people');
    });

    it('should render public communities directory for new users', async () => {
      setup({
        approvals: [],
        applicationStatus: null,
        publicCommunities: mockPublicCommunities,
      });
      await createComponent();

      const el = fixture.nativeElement as HTMLElement;
      expect(el.textContent).toContain('Underground Collective');
      expect(el.textContent).toContain('Open Events');
    });

    it('should only show apply links for published communities', async () => {
      setup({
        approvals: [],
        applicationStatus: null,
        publicCommunities: mockPublicCommunitiesWithDraft,
      });
      await createComponent();

      expect(await harness.getApplyLinkCount()).toBe(1);
    });

    it('should not be new user when approvals exist', async () => {
      setup({approvals: mockApprovals});
      await createComponent();
      expect(fixture.componentInstance.isNewUser()).toBe(false);
    });

    it('should not be new user when pending application exists', async () => {
      setup({
        approvals: [],
        myApplications: [
          {
            _id: applicationId('app-1'),
            _creationTime: 100,
            organizerId: ORG_ID_A,
            organizerName: 'Underground Collective',
            status: 'pending',
          },
        ],
      });
      await createComponent();
      expect(fixture.componentInstance.isNewUser()).toBe(false);
    });
  });

  // -----------------------------------------------------------------------
  // Community grid (vetted user)
  // -----------------------------------------------------------------------
  describe('community grid', () => {
    it('should render community cells when approvals exist', async () => {
      setup({approvals: mockApprovals});
      await createComponent();

      const count = await harness.getCommunityCells();
      expect(count).toBe(1);
    });

    it('should display organizer name in community cell', async () => {
      setup({approvals: mockApprovals});
      await createComponent();

      const text = await harness.getCommunityCellText(0);
      expect(text).toBeTruthy();
      expect(text).toContain('Underground Collective');
    });

    it('should render multiple community cells', async () => {
      const multiApprovals: DashboardApproval[] = [
        {organizerId: ORG_ID_A, organizerName: 'Community A', source: 'direct'},
        {
          organizerId: ORG_ID_B,
          organizerName: 'Community B',
          source: 'shared',
          viaOrganizerId: ORG_ID_A,
          viaOrganizerName: 'Community A',
        },
      ];
      setup({approvals: multiApprovals});
      await createComponent();

      const count = await harness.getCommunityCells();
      expect(count).toBe(2);
    });

    it('should show "via" text for shared approvals', async () => {
      const sharedApprovals: DashboardApproval[] = [
        {
          organizerId: ORG_ID_B,
          organizerName: 'Shared Community',
          source: 'shared',
          viaOrganizerId: ORG_ID_A,
          viaOrganizerName: 'Origin Community',
        },
      ];
      setup({approvals: sharedApprovals});
      await createComponent();

      const text = await harness.getCommunityCellText(0);
      expect(text).toContain('via Origin Community');
    });

    it('should cap visible communities to 6 and show "Show All" button', async () => {
      const manyApprovals: DashboardApproval[] = Array.from(
        {length: 8},
        (_, i) => ({
          organizerId: `org-${i}` as Id<'organizers'>,
          organizerName: `Community ${i}`,
          source: 'direct' as const,
        }),
      );
      setup({approvals: manyApprovals});
      await createComponent();

      const count = await harness.getCommunityCells();
      expect(count).toBe(6);
      expect(fixture.componentInstance.hasMoreCommunities()).toBe(true);
    });

    it('should show only one card per community after re-submission (rejected then pending)', async () => {
      // Simulate re-submission: getMyApplications returns newest first (pending before rejected)
      setup({
        approvals: [],
        myApplications: [
          {
            _id: applicationId('app-pending'),
            _creationTime: 200,
            organizerId: ORG_ID_A,
            organizerName: 'Underground Collective',
            status: 'pending',
          },
          {
            _id: applicationId('app-rejected'),
            _creationTime: 100,
            organizerId: ORG_ID_A,
            organizerName: 'Underground Collective',
            status: 'rejected',
            reason: 'Incomplete answers',
          },
        ],
      });
      await createComponent();

      const entries = fixture.componentInstance.communityGridEntries();
      expect(entries.length).toBe(1);
      expect(entries[0].status).toBe('pending');
    });

    it('shows rejected applications as a home-page resubmit action', async () => {
      setup({
        approvals: [],
        publicCommunities: [
          {
            _id: ORG_ID_A,
            name: 'Underground Collective',
            status: 'published',
            slug: 'underground-collective',
          },
        ],
        myApplications: [
          {
            _id: applicationId('app-rejected'),
            _creationTime: 100,
            organizerId: ORG_ID_A,
            organizerName: 'Underground Collective',
            organizerSlug: 'underground-collective',
            organizerStatus: 'published',
            status: 'rejected',
            denyReason: 'Tell us a little more about who invited you.',
          },
        ],
      });
      await createComponent();

      expect(await harness.getResubmitStripText()).toContain(
        'Underground Collective needs another pass',
      );
      expect(await harness.getResubmitStripText()).toContain(
        'Tell us a little more',
      );
      expect(await harness.getResubmitCtaHref()).toBe(
        '/vetting/underground-collective',
      );
      expect(await harness.getCommunityResubmitHrefs()).toEqual([
        '/vetting/underground-collective',
      ]);
    });

    it('does not offer resubmission when the community is not published', async () => {
      setup({
        approvals: [],
        publicCommunities: [
          {
            _id: ORG_ID_A,
            name: 'Underground Collective',
            status: 'draft',
          },
        ],
        myApplications: [
          {
            _id: applicationId('app-rejected'),
            _creationTime: 100,
            organizerId: ORG_ID_A,
            organizerName: 'Underground Collective',
            organizerStatus: 'draft',
            status: 'rejected',
          },
        ],
      });
      await createComponent();

      expect(await harness.getResubmitStripText()).toContain(
        'Applications paused',
      );
      expect(await harness.getResubmitCtaHref()).toBeNull();
      expect(await harness.getCommunityResubmitHrefs()).toEqual([]);
    });
  });

  // -----------------------------------------------------------------------
  // Events section
  // -----------------------------------------------------------------------
  describe('events section', () => {
    it('should render events section when accessible events exist', async () => {
      setup({
        approvals: mockApprovals,
        events: [mockEvent],
        eventAvailability: purchaseAccessFor([mockEvent]),
      });
      await createComponent();

      const hasEvents = await harness.hasEventsSection();
      expect(hasEvents).toBe(true);
    });

    it('should display event titles in the events section', async () => {
      setup({
        approvals: mockApprovals,
        events: [mockEvent],
        eventAvailability: purchaseAccessFor([mockEvent]),
      });
      await createComponent();

      const titles = await harness.getVisibleEventTitles();
      expect(titles).toContain('Test Event');
    });

    it('should show earliest accessible event first', async () => {
      const laterEvent: UpcomingEvent = {
        ...mockEvent,
        _id: '10' as Id<'events'>,
        title: 'Later Event',
        date: '2025-06-01',
      };
      const earlierEvent: UpcomingEvent = {
        ...mockEvent,
        _id: '11' as Id<'events'>,
        title: 'Earlier Event',
        date: '2024-01-01',
      };
      setup({
        approvals: mockApprovals,
        events: [laterEvent, earlierEvent],
        eventAvailability: purchaseAccessFor([laterEvent, earlierEvent]),
      });
      await createComponent();

      expect(fixture.componentInstance.visibleEvents()[0]?.title).toBe(
        'Earlier Event',
      );
    });

    it('should render the poster with a decorative ambient-fill backdrop', async () => {
      const posterEvent: UpcomingEvent = {
        ...mockEvent,
        posterUrl: 'https://example.com/poster.jpg',
      };
      setup({
        approvals: mockApprovals,
        events: [posterEvent],
        eventAvailability: purchaseAccessFor([posterEvent]),
      });
      await createComponent();

      expect(await harness.getPosterCount()).toBe(1);
      expect(await harness.getPosterBackdropCount()).toBe(1);
      expect(await harness.posterBackdropsAreDecorative()).toBe(true);
    });

    it('should size the poster frame from the measured image ratio', async () => {
      const posterEvent: UpcomingEvent = {
        ...mockEvent,
        posterUrl: 'https://example.com/poster.jpg',
      };
      setup({
        approvals: mockApprovals,
        events: [posterEvent],
        eventAvailability: purchaseAccessFor([posterEvent]),
      });
      await createComponent();
      const component = fixture.componentInstance;

      expect(await harness.getPosterFrameCount()).toBe(1);
      // 4:5 flyer default until the image reports its natural size
      expect(component.posterAspectRatio(posterEvent._id)).toBeCloseTo(4 / 5);

      const loadEvent = {
        target: {naturalWidth: 1600, naturalHeight: 900},
      } as unknown as Event;
      component.onPosterLoad(posterEvent._id, loadEvent);
      expect(component.posterAspectRatio(posterEvent._id)).toBeCloseTo(
        1600 / 900,
      );
    });

    it('should clamp hostile poster dimensions to the supported ratio range', async () => {
      const posterEvent: UpcomingEvent = {
        ...mockEvent,
        posterUrl: 'https://example.com/poster.jpg',
      };
      setup({
        approvals: mockApprovals,
        events: [posterEvent],
        eventAvailability: purchaseAccessFor([posterEvent]),
      });
      await createComponent();
      const component = fixture.componentInstance;

      // Extreme portrait sliver (1x10000) clamps to the 9:16 floor
      component.onPosterLoad(posterEvent._id, {
        target: {naturalWidth: 1, naturalHeight: 10000},
      } as unknown as Event);
      expect(component.posterAspectRatio(posterEvent._id)).toBeCloseTo(9 / 16);

      // Extreme landscape strip (10000x1) clamps to the 2.5:1 ceiling
      component.onPosterLoad(posterEvent._id, {
        target: {naturalWidth: 10000, naturalHeight: 1},
      } as unknown as Event);
      expect(component.posterAspectRatio(posterEvent._id)).toBeCloseTo(5 / 2);
    });

    it('should keep the default ratio when the image reports no size', async () => {
      const posterEvent: UpcomingEvent = {
        ...mockEvent,
        posterUrl: 'https://example.com/poster.jpg',
      };
      setup({
        approvals: mockApprovals,
        events: [posterEvent],
        eventAvailability: purchaseAccessFor([posterEvent]),
      });
      await createComponent();
      const component = fixture.componentInstance;

      const loadEvent = {
        target: {naturalWidth: 0, naturalHeight: 0},
      } as unknown as Event;
      component.onPosterLoad(posterEvent._id, loadEvent);
      expect(component.posterAspectRatio(posterEvent._id)).toBeCloseTo(4 / 5);
    });

    it('should render no poster layers when the event has no poster', async () => {
      setup({
        approvals: mockApprovals,
        events: [mockEvent],
        eventAvailability: purchaseAccessFor([mockEvent]),
      });
      await createComponent();

      expect(await harness.getPosterCount()).toBe(0);
      expect(await harness.getPosterBackdropCount()).toBe(0);
    });

    it('should show no events section when backend returns no viewable events', async () => {
      setup({approvals: mockApprovals, events: []});
      await createComponent();

      const hasEvents = await harness.hasEventsSection();
      expect(hasEvents).toBe(false);
    });

    it('should show "Get Tickets" CTA when user can purchase event', async () => {
      setup({
        approvals: mockApprovals,
        events: [mockEvent],
        applicationStatus: 'approved',
        eventAvailability: {
          '1': {
            isSoldOut: false,
            userTicketCount: 0,
            ticketSalesStatus: 'active',
            purchaseAccess: {allowed: true, source: 'direct'},
          },
        },
      });
      await createComponent();

      const hasCta = await harness.hasGetTicketsCta();
      expect(hasCta).toBe(true);
    });

    it('should not show "Get Tickets" CTA when user cannot purchase', async () => {
      setup({
        approvals: mockApprovals,
        events: [mockEvent],
        applicationStatus: null,
      });
      await createComponent();

      const hasCta = await harness.hasGetTicketsCta();
      expect(hasCta).toBe(false);
    });

    it('should link Get Tickets CTA with buy=true when user can purchase', async () => {
      setup({
        approvals: mockApprovals,
        events: [mockEvent],
        applicationStatus: 'approved',
        eventAvailability: {
          '1': {
            isSoldOut: false,
            userTicketCount: 0,
            ticketSalesStatus: 'active',
            purchaseAccess: {allowed: true, source: 'direct'},
          },
        },
      });
      await createComponent();

      const hrefs = await harness.getGetTicketsHrefs();
      expect(hrefs).toContain('/events/1?buy=true');
    });

    it('should not render Get Tickets CTA when event is sold out', async () => {
      setup({
        approvals: mockApprovals,
        events: [mockEvent],
        eventAvailability: {
          '1': {
            isSoldOut: true,
            userTicketCount: 0,
            ticketSalesStatus: 'active',
            purchaseAccess: {allowed: true, source: 'direct'},
          },
        },
      });
      await createComponent();

      expect(await harness.hasGetTicketsCta()).toBe(false);
      expect(await harness.getGetTicketsHrefs()).toEqual([]);
    });

    it('should render "View Event" as a real link when the event is not purchasable', async () => {
      setup({
        approvals: mockApprovals,
        events: [mockEvent],
        eventAvailability: {
          '1': {
            isSoldOut: true,
            userTicketCount: 0,
            ticketSalesStatus: 'active',
            purchaseAccess: {allowed: true, source: 'direct'},
          },
        },
      });
      await createComponent();

      expect(await harness.hasGetTicketsCta()).toBe(false);
      expect(await harness.getViewEventHrefs()).toEqual(['/events/1']);
    });

    it('should not render the "View Event" fallback when the event is purchasable', async () => {
      setup({
        approvals: mockApprovals,
        events: [mockEvent],
        eventAvailability: purchaseAccessFor([mockEvent]),
      });
      await createComponent();

      expect(await harness.hasGetTicketsCta()).toBe(true);
      expect(await harness.getViewEventHrefs()).toEqual([]);
    });

    it('should render a lock badge on vetting-required event posters instead of dimming the card', async () => {
      // Viewable (vetting-required) events render in the new-user branch.
      setup({
        approvals: [],
        myApplications: [],
        events: [mockViewableEvent],
        eventAvailability: {
          [mockViewableEvent._id]: {
            isSoldOut: false,
            userTicketCount: 0,
            ticketSalesStatus: 'active',
            purchaseAccess: {allowed: false},
          },
        },
      });
      await createComponent();

      expect(await harness.getVettingLockCount()).toBe(1);
    });

    it('shows a "no flyer yet" placeholder for teaser events without a poster', async () => {
      setup({
        approvals: [],
        myApplications: [],
        events: [mockPublicEvent, mockViewableEvent],
        eventAvailability: {
          [mockViewableEvent._id]: {
            isSoldOut: false,
            userTicketCount: 0,
            ticketSalesStatus: 'active',
            purchaseAccess: {allowed: false},
          },
        },
      });
      await createComponent();

      // One public teaser card and one vetting-required teaser card, neither with a poster.
      expect(await harness.getPosterFallbackCount()).toBe(2);
    });

    it('does not show the placeholder when teaser events have a poster', async () => {
      setup({
        approvals: [],
        myApplications: [],
        events: [
          {...mockPublicEvent, posterUrl: 'https://example.com/public.jpg'},
          {...mockViewableEvent, posterUrl: 'https://example.com/gated.jpg'},
        ],
        eventAvailability: {
          [mockViewableEvent._id]: {
            isSoldOut: false,
            userTicketCount: 0,
            ticketSalesStatus: 'active',
            purchaseAccess: {allowed: false},
          },
        },
      });
      await createComponent();

      expect(await harness.getPosterFallbackCount()).toBe(0);
    });

    it('should hide events when availability is unavailable', async () => {
      setup({
        approvals: mockApprovals,
        events: [mockEvent],
        eventAvailability: {},
      });
      await createComponent();

      expect(fixture.componentInstance.accessibleEvents()).toEqual([]);
      expect(await harness.hasEventsSection()).toBe(false);
      expect(await harness.hasGetTicketsCta()).toBe(false);
    });

    it('should keep public events from rejected organizers because backend access allows open access', async () => {
      setup({
        approvals: [],
        myApplications: [
          {
            _id: applicationId('app-rejected'),
            _creationTime: 1,
            organizerId: ORG_ID_B,
            organizerName: 'Open Events',
            status: 'rejected',
            reason: 'Incomplete answers',
          },
        ],
        events: [mockPublicEvent],
        eventAvailability: {
          [mockPublicEvent._id]: {
            isSoldOut: false,
            userTicketCount: 0,
            ticketSalesStatus: 'active',
            purchaseAccess: {allowed: true, source: 'open_access'},
          },
        },
      });
      await createComponent();

      expect(fixture.componentInstance.accessibleEvents()).toEqual([
        mockPublicEvent,
      ]);
      expect(fixture.componentInstance.visibleEvents()[0]).toEqual(
        mockPublicEvent,
      );
      expect(await harness.hasEventsSection()).toBe(true);
      expect(await harness.hasGetTicketsCta()).toBe(true);
    });
  });

  // -----------------------------------------------------------------------
  // Computed signal values
  // -----------------------------------------------------------------------
  describe('computed signals', () => {
    it('accessibleEvents should include events from approved orgs', async () => {
      setup({
        approvals: mockApprovals,
        events: [mockEvent],
        eventAvailability: purchaseAccessFor([mockEvent]),
      });
      await createComponent();

      const accessible = fixture.componentInstance.accessibleEvents();
      expect(accessible.length).toBe(1);
      expect(accessible[0].title).toBe('Test Event');
    });

    it('accessibleEvents should include public events regardless of approval', async () => {
      setup({
        approvals: [],
        events: [mockPublicEvent],
        applicationStatus: 'pending',
        eventAvailability: purchaseAccessFor([mockPublicEvent]),
      });
      await createComponent();

      const accessible = fixture.componentInstance.accessibleEvents();
      expect(accessible.length).toBe(1);
      expect(accessible[0].title).toBe('Public Party');
    });

    it('accessibleEvents should keep private events returned by the backend access filter', async () => {
      const foreignPrivateEvent: UpcomingEvent = {
        ...mockEvent,
        _id: '30' as Id<'events'>,
        organizerId: ORG_ID_B,
        visibility: 'private',
      } as never;
      setup({
        approvals: mockApprovals,
        events: [foreignPrivateEvent],
        eventAvailability: purchaseAccessFor([foreignPrivateEvent]),
      });
      await createComponent();

      expect(fixture.componentInstance.accessibleEvents()).toEqual([
        foreignPrivateEvent,
      ]);
    });

    it('accessibleEvents should sort approved-community events before open-access events', async () => {
      const approvedEvent: UpcomingEvent = {
        ...mockEvent,
        _id: 'e-approved' as Id<'events'>,
        title: 'Approved Later',
        date: '2024-06-01',
        organizerId: ORG_ID_A,
      };
      const openAccessEvent: UpcomingEvent = {
        ...mockEvent,
        _id: 'e-open' as Id<'events'>,
        title: 'Open Earlier',
        date: '2024-01-01',
        organizerId: ORG_ID_B,
        visibility: 'public',
      } as never;
      setup({
        approvals: mockApprovals,
        events: [openAccessEvent, approvedEvent],
        eventAvailability: {
          [approvedEvent._id]: {
            isSoldOut: false,
            userTicketCount: 0,
            ticketSalesStatus: 'active',
            purchaseAccess: {allowed: true, source: 'direct'},
          },
          [openAccessEvent._id]: {
            isSoldOut: false,
            userTicketCount: 0,
            ticketSalesStatus: 'active',
            purchaseAccess: {allowed: true, source: 'open_access'},
          },
        },
      });
      await createComponent();

      const accessible = fixture.componentInstance.accessibleEvents();
      expect(accessible[0].title).toBe('Approved Later');
      expect(accessible[1].title).toBe('Open Earlier');
    });

    it('accessibleEvents should sort by date within the same access group', async () => {
      const earlier: UpcomingEvent = {
        ...mockEvent,
        _id: 'e-early' as Id<'events'>,
        title: 'Earlier',
        date: '2024-01-01',
      };
      const later: UpcomingEvent = {
        ...mockEvent,
        _id: 'e-late' as Id<'events'>,
        title: 'Later',
        date: '2024-06-01',
      };
      setup({
        approvals: mockApprovals,
        events: [later, earlier],
        eventAvailability: purchaseAccessFor([later, earlier]),
      });
      await createComponent();

      const accessible = fixture.componentInstance.accessibleEvents();
      expect(accessible[0].title).toBe('Earlier');
      expect(accessible[1].title).toBe('Later');
    });

    it('visibleEvents should return up to 4 accessible events', async () => {
      const events: UpcomingEvent[] = Array.from(
        {length: 6},
        (_, i) =>
          ({
            ...mockEvent,
            _id: `e${i}` as Id<'events'>,
            title: `Event ${i}`,
            date: `2024-0${i + 1}-01`,
          }) as never,
      );
      setup({
        approvals: mockApprovals,
        events,
        eventAvailability: purchaseAccessFor(events),
      });
      await createComponent();

      const visible = fixture.componentInstance.visibleEvents();
      expect(visible.length).toBe(4);
      expect(visible[0].title).toBe('Event 0');
      expect(visible[3].title).toBe('Event 3');
    });

    it('publicEvents should include only public-visibility events', async () => {
      setup({
        approvals: [],
        events: [mockEvent, mockPublicEvent],
        applicationStatus: 'pending',
      });
      await createComponent();

      const pub = fixture.componentInstance.publicEvents();
      expect(pub.length).toBe(1);
      expect(pub[0].title).toBe('Public Party');
    });

    it('viewableEvents should include public_viewable events not from approved orgs', async () => {
      setup({
        approvals: mockApprovals,
        events: [mockViewableEvent],
        applicationStatus: 'pending',
        eventAvailability: {
          [mockViewableEvent._id]: {
            isSoldOut: false,
            userTicketCount: 0,
            ticketSalesStatus: 'active',
            purchaseAccess: {allowed: false},
          },
        },
      });
      await createComponent();

      const viewable = fixture.componentInstance.viewableEvents();
      expect(viewable.length).toBe(1);
      expect(viewable[0].title).toBe('Viewable Event');
    });

    it('viewableEvents should exclude public_viewable events with backend purchase access', async () => {
      const viewableFromApprovedOrg: UpcomingEvent = {
        ...mockViewableEvent,
        organizerId: ORG_ID_B,
      };
      setup({
        approvals: [],
        events: [viewableFromApprovedOrg],
        eventAvailability: purchaseAccessFor([viewableFromApprovedOrg]),
      });
      await createComponent();

      expect(fixture.componentInstance.viewableEvents().length).toBe(0);
      expect(fixture.componentInstance.accessibleEvents()).toEqual([
        viewableFromApprovedOrg,
      ]);
    });

    it('showBrowseAll should be true when more than 4 accessible events', async () => {
      const events: UpcomingEvent[] = Array.from(
        {length: 5},
        (_, i) =>
          ({
            ...mockEvent,
            _id: `e${i}` as Id<'events'>,
            title: `Event ${i}`,
            date: `2024-0${i + 1}-01`,
          }) as never,
      );
      setup({
        approvals: mockApprovals,
        events,
        eventAvailability: purchaseAccessFor(events),
      });
      await createComponent();

      expect(fixture.componentInstance.showBrowseAll()).toBe(true);
    });

    it('showBrowseAll should be false when 4 or fewer accessible events', async () => {
      setup({
        approvals: mockApprovals,
        events: [mockEvent],
        eventAvailability: purchaseAccessFor([mockEvent]),
      });
      await createComponent();

      expect(fixture.componentInstance.showBrowseAll()).toBe(false);
    });
  });

  // -----------------------------------------------------------------------
  // Ticket purchasing
  // -----------------------------------------------------------------------
  describe('ticket purchasing', () => {
    const activeAvailability = {
      [mockEvent._id]: {
        isSoldOut: false,
        userTicketCount: 0,
        ticketSalesStatus: 'active' as const,
        purchaseAccess: {allowed: true, source: 'direct' as const},
      },
    };

    it('should allow ticket purchase when user is approved for the event organizer', async () => {
      setup({approvals: mockApprovals, eventAvailability: activeAvailability});
      await createComponent();

      expect(fixture.componentInstance.dashboardEvents()[0]?.canPurchase).toBe(
        true,
      );
    });

    it('should allow ticket purchase for platform admins without community approval', async () => {
      setup({approvals: [], eventAvailability: activeAvailability});
      userRoleSignal.set('root_admin');
      await createComponent();

      expect(fixture.componentInstance.dashboardEvents()[0]?.canPurchase).toBe(
        true,
      );
    });

    it('should not allow ticket purchase when sales are paused', async () => {
      setup({
        approvals: mockApprovals,
        eventAvailability: {
          [mockEvent._id]: {
            isSoldOut: false,
            userTicketCount: 0,
            ticketSalesStatus: 'paused',
            purchaseAccess: {allowed: true, source: 'direct'},
          },
        },
      });
      await createComponent();

      expect(fixture.componentInstance.dashboardEvents()[0]?.canPurchase).toBe(
        false,
      );
    });

    it('should not allow ticket purchase when sales have ended', async () => {
      setup({
        approvals: mockApprovals,
        eventAvailability: {
          [mockEvent._id]: {
            isSoldOut: false,
            userTicketCount: 0,
            ticketSalesStatus: 'ended',
            purchaseAccess: {allowed: true, source: 'direct'},
          },
        },
      });
      await createComponent();

      expect(fixture.componentInstance.dashboardEvents()[0]?.canPurchase).toBe(
        false,
      );
    });

    it('should not allow ticket purchase when the per-user limit is reached', async () => {
      setup({
        approvals: mockApprovals,
        eventAvailability: {
          [mockEvent._id]: {
            isSoldOut: false,
            userTicketCount: 4,
            ticketSalesStatus: 'active',
            purchaseAccess: {allowed: true, source: 'direct'},
          },
        },
      });
      await createComponent();

      expect(fixture.componentInstance.dashboardEvents()[0]?.canPurchase).toBe(
        false,
      );
    });

    it('should not allow ticket purchase when user lacks community access', async () => {
      setup({
        approvals: [],
        eventAvailability: {
          [mockEvent._id]: {
            isSoldOut: false,
            userTicketCount: 0,
            ticketSalesStatus: 'active',
            purchaseAccess: {allowed: false},
          },
        },
      });
      await createComponent();

      expect(fixture.componentInstance.dashboardEvents()[0]?.canPurchase).toBe(
        false,
      );
    });
  });

  // -----------------------------------------------------------------------
  // Loading state
  // -----------------------------------------------------------------------
  describe('price headline', () => {
    it('skips tiers the batch availability reports sold out', async () => {
      const event = {
        ...mockEvent,
        ticketTiers: [
          {
            id: 'early',
            name: 'Early',
            pricing: {kind: 'fixed', priceCents: 2000},
          },
          {
            id: 'door',
            name: 'Door',
            pricing: {kind: 'fixed', priceCents: 3500},
          },
        ],
      } as never as UpcomingEvent;
      const availability = purchaseAccessFor([event]);
      setup({
        approvals: mockApprovals,
        events: [event],
        eventAvailability: {
          [event._id]: {...availability[event._id], soldOutTierIds: ['early']},
        },
      });
      await createComponent();

      expect(
        fixture.componentInstance.priceSummary(event).unitAmountCents,
      ).toBe(3500);
    });

    const membersTiers = [
      {
        id: 'members',
        name: 'Members',
        pricing: {kind: 'fixed' as const, priceCents: 1000},
        visibility: 'public_viewable' as const,
      },
      {
        id: 'door',
        name: 'Door',
        pricing: {kind: 'fixed' as const, priceCents: 3500},
      },
    ];

    it('skips tiers the batch availability reports locked to this viewer', async () => {
      const event = {
        ...mockEvent,
        visibility: 'public',
        ticketTiers: membersTiers,
      } as never as UpcomingEvent;
      const availability = purchaseAccessFor([event]);
      setup({
        approvals: mockApprovals,
        events: [event],
        eventAvailability: {
          [event._id]: {...availability[event._id], lockedTierIds: ['members']},
        },
      });
      await createComponent();

      expect(fixture.componentInstance.priceSummary(event)).toMatchObject({
        primaryText: '$35',
        unitAmountCents: 3500,
      });
    });

    it('shows the vetted-only tier price to a vetted member', async () => {
      const event = {
        ...mockEvent,
        visibility: 'public',
        ticketTiers: membersTiers,
      } as never as UpcomingEvent;
      const availability = purchaseAccessFor([event]);
      setup({
        approvals: mockApprovals,
        events: [event],
        eventAvailability: {
          [event._id]: {...availability[event._id], lockedTierIds: []},
        },
      });
      await createComponent();

      expect(fixture.componentInstance.priceSummary(event).primaryText).toBe(
        '$10',
      );
    });

    it('treats vetted-only tiers as locked until availability arrives', async () => {
      const event = {
        ...mockEvent,
        visibility: 'public',
        ticketTiers: membersTiers,
      } as never as UpcomingEvent;
      setup({approvals: mockApprovals, events: [event]});
      await createComponent();

      expect(fixture.componentInstance.priceSummary(event).primaryText).toBe(
        '$35',
      );
    });

    it('says vetted only and offers no Get Tickets when every tier is locked', async () => {
      const event = {
        ...mockEvent,
        visibility: 'public',
        ticketTiers: [membersTiers[0]],
      } as never as UpcomingEvent;
      const availability = purchaseAccessFor([event]);
      setup({
        approvals: mockApprovals,
        events: [event],
        applicationStatus: 'approved',
        eventAvailability: {
          [event._id]: {...availability[event._id], lockedTierIds: ['members']},
        },
      });
      await createComponent();

      expect(fixture.componentInstance.priceSummary(event).primaryText).toBe(
        'Vetted only',
      );
      expect(await harness.hasGetTicketsCta()).toBe(false);
      expect(await harness.getViewEventHrefs()).toEqual(['/events/1']);
    });

    it('offers no Get Tickets when the viewer can see no tier', async () => {
      const event = {
        ...mockEvent,
        visibility: 'public',
        ticketTiers: [],
      } as never as UpcomingEvent;
      setup({
        approvals: mockApprovals,
        events: [event],
        applicationStatus: 'approved',
        eventAvailability: purchaseAccessFor([event]),
      });
      await createComponent();

      expect(fixture.componentInstance.priceSummary(event).primaryText).toBe(
        'No tickets on sale',
      );
      expect(await harness.hasGetTicketsCta()).toBe(false);
    });

    // With no locked tier on sale, the summary follows the rules from before
    // tier visibility: a stopped tier keeps its price, marked sales ended.
    it('keeps the price, marked sales ended, when the only visible tier is stopped', async () => {
      const event = {
        ...mockEvent,
        visibility: 'public',
        ticketTiers: [{...membersTiers[1], salesStopped: true}],
      } as never as UpcomingEvent;
      setup({
        approvals: mockApprovals,
        events: [event],
        applicationStatus: 'approved',
        eventAvailability: purchaseAccessFor([event]),
      });
      await createComponent();

      expect(fixture.componentInstance.priceSummary(event)).toMatchObject({
        primaryText: '$35',
        secondaryText: 'sales ended',
      });
    });

    // The card's sold-out state comes from the per-viewer `isSoldOut`, not
    // from the price summary, which keeps the first on-sale tier's price.
    it('offers no Get Tickets when availability says the visible tiers are sold out', async () => {
      const event = {
        ...mockEvent,
        visibility: 'public',
        ticketTiers: [membersTiers[1]],
      } as never as UpcomingEvent;
      const availability = purchaseAccessFor([event]);
      setup({
        approvals: mockApprovals,
        events: [event],
        applicationStatus: 'approved',
        eventAvailability: {
          [event._id]: {
            ...availability[event._id],
            isSoldOut: true,
            soldOutTierIds: ['door'],
          },
        },
      });
      await createComponent();

      expect(fixture.componentInstance.priceSummary(event).primaryText).toBe(
        '$35',
      );
      expect(await harness.hasGetTicketsCta()).toBe(false);
      expect(await harness.getViewEventHrefs()).toEqual(['/events/1']);
    });

    // A publicly viewable event already needs vetting to buy, so its card
    // prices exactly as it did before tier visibility existed.
    it('prices a publicly viewable event as before while availability is loading', async () => {
      const event = {
        ...mockEvent,
        visibility: 'public_viewable',
        ticketTiers: [
          {...membersTiers[0], visibility: 'private' as const},
          membersTiers[1],
        ],
      } as never as UpcomingEvent;
      setup({approvals: mockApprovals, events: [event]});
      await createComponent();

      expect(fixture.componentInstance.priceSummary(event).primaryText).toBe(
        '$10',
      );
    });
  });

  describe('loading state', () => {
    it('should show skeleton when approvals are loading', async () => {
      // When approvalsLoading is true, skeleton should render.
      // Since our mock fires onData immediately, approvalsLoading goes false.
      // Test the isLoading path from DashboardDataService instead.
      setup();
      isLoadingSignal.set(true);
      await createComponent();

      const el = fixture.nativeElement as HTMLElement;
      expect(el.querySelector('z-skeleton')).toBeTruthy();
    });

    it('should show skeleton during the optimistic activation window (auth not settled)', async () => {
      // Route admitted on a cached credential: resources idle (isLoading
      // false, empty data), auth not yet settled. Must render the skeleton,
      // never an empty dashboard.
      setup();
      authSettledSignal.set(false);
      await createComponent();

      expect(await harness.hasLoadingSkeleton()).toBe(true);
    });
  });

  // -----------------------------------------------------------------------
  // Error state
  // -----------------------------------------------------------------------
  describe('error state', () => {
    it('should show error state when hasLoadError is true', async () => {
      setup({hasLoadError: true});
      await createComponent();

      const hasError = await harness.hasErrorState();
      expect(hasError).toBe(true);
    });

    it('should display correct error heading', async () => {
      setup({hasLoadError: true});
      await createComponent();

      const heading = await harness.getErrorStateHeading();
      expect(heading).toContain('hit a snag');
    });

    it('should show "Try Again" button in error state', async () => {
      setup({hasLoadError: true});
      await createComponent();

      const hasTryAgain = await harness.hasTryAgainButton();
      expect(hasTryAgain).toBe(true);
    });

    it('should not show error state when loading', async () => {
      setup();
      isLoadingSignal.set(true);
      await createComponent();

      const hasError = await harness.hasErrorState();
      expect(hasError).toBe(false);
    });

    it('should not show error state on successful load', async () => {
      setup({approvals: mockApprovals});
      await createComponent();

      const hasError = await harness.hasErrorState();
      expect(hasError).toBe(false);
    });
  });

  // -----------------------------------------------------------------------
  // Discover more section
  // -----------------------------------------------------------------------
  describe('discover more section', () => {
    const ORG_ID_C = 'org-c' as Id<'organizers'>;
    const ORG_ID_D = 'org-d' as Id<'organizers'>;
    const ORG_ID_E = 'org-e' as Id<'organizers'>;

    it('should show discover section when there are unapplied published communities', async () => {
      setup({
        approvals: mockApprovals, // approved for ORG_ID_A
        publicCommunities: mockPublicCommunities, // ORG_ID_A + ORG_ID_B both published
      });
      await createComponent();

      const hasSection = await harness.hasDiscoverSection();
      expect(hasSection).toBe(true);
    });

    it('should show up to 3 undiscovered communities', async () => {
      const manyPublicCommunities: PublicCommunity[] = [
        {_id: ORG_ID_A, name: 'Already Approved', status: 'published'},
        {_id: ORG_ID_B, name: 'Community B', status: 'published'},
        {_id: ORG_ID_C, name: 'Community C', status: 'published'},
        {_id: ORG_ID_D, name: 'Community D', status: 'published'},
        {_id: ORG_ID_E, name: 'Community E', status: 'published'},
      ];
      setup({
        approvals: mockApprovals, // approved for ORG_ID_A only
        publicCommunities: manyPublicCommunities,
      });
      await createComponent();

      const count = await harness.getDiscoverCommunityCount();
      expect(count).toBe(3);
    });

    it('should hide discover section when all communities are applied to', async () => {
      const allApprovals = [
        {
          organizerId: ORG_ID_A,
          organizerName: 'Underground Collective',
          source: 'direct' as const,
        },
        {
          organizerId: ORG_ID_B,
          organizerName: 'Open Events',
          source: 'direct' as const,
        },
      ];
      setup({
        approvals: allApprovals,
        publicCommunities: mockPublicCommunities, // both ORG_ID_A and ORG_ID_B
      });
      await createComponent();

      const hasSection = await harness.hasDiscoverSection();
      expect(hasSection).toBe(false);
    });

    it('should not show discover section for new users (isNewUser)', async () => {
      setup({
        approvals: [],
        myApplications: [],
        publicCommunities: mockPublicCommunities,
      });
      await createComponent();

      const hasSection = await harness.hasDiscoverSection();
      expect(hasSection).toBe(false);
    });

    it('should exclude draft communities from discover list', async () => {
      setup({
        approvals: mockApprovals, // approved for ORG_ID_A
        publicCommunities: mockPublicCommunitiesWithDraft, // ORG_ID_A published, ORG_ID_B draft
      });
      await createComponent();

      const hasSection = await harness.hasDiscoverSection();
      expect(hasSection).toBe(false);
    });

    it('should exclude communities with pending applications from discover list', async () => {
      setup({
        approvals: mockApprovals, // approved for ORG_ID_A
        myApplications: [
          {
            _id: applicationId('app-1'),
            _creationTime: 100,
            organizerId: ORG_ID_B,
            organizerName: 'Open Events',
            status: 'pending',
          },
        ],
        publicCommunities: mockPublicCommunities, // ORG_ID_A + ORG_ID_B
      });
      await createComponent();

      // Both communities are either approved or pending — nothing left to discover
      const hasSection = await harness.hasDiscoverSection();
      expect(hasSection).toBe(false);
    });
  });

  // -----------------------------------------------------------------------
  // Empty event state (vetted user, no events)
  // -----------------------------------------------------------------------
  describe('empty event state', () => {
    it('should show empty message when vetted user has no accessible events', async () => {
      setup({approvals: mockApprovals, events: []});
      await createComponent();

      const el = fixture.nativeElement as HTMLElement;
      expect(el.textContent).toContain('nothing on the calendar yet');
    });

    it('should NOT show empty message when vetted user has exactly one accessible event', async () => {
      setup({
        approvals: mockApprovals,
        events: [mockEvent],
        eventAvailability: purchaseAccessFor([mockEvent]),
      });
      await createComponent();

      const el = fixture.nativeElement as HTMLElement;
      expect(await harness.hasEventsSection()).toBe(true);
      expect(el.textContent).not.toContain('nothing on the calendar yet');
    });

    it('should show empty message when events exist but none are accessible', async () => {
      setup({
        approvals: mockApprovals,
        events: [mockEvent],
        eventAvailability: {},
      });
      await createComponent();

      const el = fixture.nativeElement as HTMLElement;
      expect(el.textContent).toContain('nothing on the calendar yet');
    });
  });
});
