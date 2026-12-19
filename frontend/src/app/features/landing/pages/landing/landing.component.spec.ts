import '../../../../../test-setup';
import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {manualChangeDetection} from '@angular/cdk/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {LandingComponent} from './landing.component';
import {LandingComponentHarness} from './landing.component.harness';
import {AuthService} from '@/core/services/auth.service';
import {PublicCommunitiesService} from '@/core/services/public-communities.service';
import {PublicEventsService} from '@/core/services/public-events.service';
import {CONVEX} from 'convex-angular';
import type {PublicEventCard} from '@shared/contracts/public-event';
import {Router, provideRouter} from '@angular/router';
import {signal} from '@angular/core';
import {vi, describe, it, expect} from 'vitest';
import {
  createMockConvexClient,
  type MockConvexClient,
} from '@/testing/mock-types';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface MockEvent {
  _id: string;
  title: string;
  date: string;
  ticketTiers: PublicEventCard['ticketTiers'];
  totalTickets: number;
  soldCount: number;
  posterUrl: string | null;
  location?: string;
  description?: string;
  visibility?: 'public' | 'public_viewable' | 'private';
}

interface MockCommunity {
  _id: string;
  name: string;
  description: string | null;
  website: string | null;
  logoUrl: string | null;
  slug?: string;
}

interface ConvexMockData {
  communities?: MockCommunity[];
  events?: MockEvent[];
}

function makeEvent(
  overrides: Partial<MockEvent> & {_id: string; title: string},
): MockEvent {
  return {
    date: new Date(2030, 5, 15).toISOString(),
    ticketTiers: [
      {
        id: 'regular',
        name: 'Regular',
        pricing: {kind: 'fixed', priceCents: 2000},
      },
    ],
    totalTickets: 100,
    soldCount: 0,
    posterUrl: null,
    ...overrides,
  };
}

function makeConvexMock({
  communities = [],
}: Omit<ConvexMockData, 'events'> = {}): MockConvexClient {
  const convexMock = createMockConvexClient();
  const onUpdate = vi
    .fn()
    .mockImplementation(
      (_query: unknown, _args: unknown, onData: (data: unknown) => void) => {
        void communities;
        onData([]);
        return () => void 0;
      },
    );

  convexMock.onUpdate = onUpdate;
  convexMock.client.onUpdate = onUpdate;
  convexMock.mutation = vi.fn().mockResolvedValue(null);
  return convexMock;
}

async function configure(
  communities: MockCommunity[] = [],
  events: MockEvent[] = [],
  listUpcoming?: ReturnType<typeof vi.fn>,
) {
  const authServiceSpy = {isAuthenticated: signal(false)};
  const convexMock = makeConvexMock({communities});
  const publicCommunitiesServiceMock = {
    listDirectory: vi.fn().mockResolvedValue(communities),
    getBySlug: vi.fn().mockResolvedValue(null),
  };
  const publicEventsServiceMock = {
    listUpcoming: listUpcoming ?? vi.fn().mockResolvedValue(events),
  };

  await TestBed.configureTestingModule({
    imports: [LandingComponent],
    providers: [
      provideRouter([]),
      {provide: AuthService, useValue: authServiceSpy},
      {
        provide: PublicCommunitiesService,
        useValue: publicCommunitiesServiceMock,
      },
      {provide: PublicEventsService, useValue: publicEventsServiceMock},
      {provide: CONVEX, useValue: convexMock},
    ],
  }).compileComponents();

  const router = TestBed.inject(Router);
  vi.spyOn(router, 'navigate');

  const fixture: ComponentFixture<LandingComponent> =
    TestBed.createComponent(LandingComponent);

  return {
    fixture,
    component: fixture.componentInstance,
    authServiceSpy,
    convexMock,
    publicCommunitiesServiceMock,
    router,
  };
}

async function setup(
  communities: MockCommunity[] = [],
  events: MockEvent[] = [],
  listUpcoming?: ReturnType<typeof vi.fn>,
) {
  const base = await configure(communities, events, listUpcoming);
  await base.fixture.whenStable();
  const landingHarness = await TestbedHarnessEnvironment.harnessForFixture(
    base.fixture,
    LandingComponentHarness,
  );

  return {
    ...base,
    landingHarness,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('LandingComponent', () => {
  it('should navigate to login when login is requested', async () => {
    const {component, router} = await setup();
    component.login();
    expect(router.navigate).toHaveBeenCalledWith(['/login']);
  });

  // -----------------------------------------------------------------------
  // Computed signals
  // -----------------------------------------------------------------------

  describe('computed signals', () => {
    it('visibleEvents() returns up to 4 events', async () => {
      const events = [
        makeEvent({_id: 'evt-1', title: 'First'}),
        makeEvent({_id: 'evt-2', title: 'Second'}),
        makeEvent({_id: 'evt-3', title: 'Third'}),
        makeEvent({_id: 'evt-4', title: 'Fourth'}),
        makeEvent({_id: 'evt-5', title: 'Fifth'}),
      ];

      const {component} = await setup([], events);
      expect(component.visibleEvents().length).toBe(4);
      expect(component.visibleEvents()[0]).toEqual(events[0]);
      expect(component.visibleEvents()[3]).toEqual(events[3]);
    });

    it('visibleEvents() returns empty array when no events', async () => {
      const {component} = await setup([], []);
      expect(component.visibleEvents().length).toBe(0);
    });

    it('shows sign-in pricing copy for public-viewable events before auth', async () => {
      const events = [
        makeEvent({
          _id: 'evt-viewable',
          title: 'Viewable Event',
          visibility: 'public_viewable',
        }),
      ];

      const {landingHarness} = await setup([], events);
      const eventsText = await landingHarness.getEventsText();
      expect(eventsText).toContain('Sign in for pricing');
      expect(eventsText).not.toContain('$20');
    });

    it("shows the first tier's price for public events", async () => {
      const events = [
        makeEvent({
          _id: 'evt-tiers',
          title: 'Tiered Event',
          visibility: 'public',
          ticketTiers: [
            {
              id: 'tier_a',
              name: 'Sliding scale',
              pricing: {kind: 'range', minCents: 1500, maxCents: 4000},
            },
            {
              id: 'tier_b',
              name: 'Door',
              pricing: {kind: 'fixed', priceCents: 500},
            },
          ],
        }),
      ];

      const {landingHarness} = await setup([], events);
      const eventsText = await landingHarness.getEventsText();
      expect(eventsText).toContain('$15-$40');
      expect(eventsText).not.toContain('Sign in for pricing');
    });

    it('never headlines a vetted-only tier for a signed-out visitor', async () => {
      const events = [
        makeEvent({
          _id: 'evt-members',
          title: 'Members Night',
          visibility: 'public',
          ticketTiers: [
            {
              id: 'members',
              name: 'Members',
              pricing: {kind: 'fixed', priceCents: 500},
              visibility: 'public_viewable',
            },
            {
              id: 'door',
              name: 'Door',
              pricing: {kind: 'fixed', priceCents: 2500},
            },
          ],
        }),
      ];

      const {landingHarness} = await setup([], events);
      const eventsText = await landingHarness.getEventsText();
      expect(eventsText).toContain('$25');
      expect(eventsText).not.toContain('$5');
    });

    it('says vetted only when every tier a visitor sees is vetted-only', async () => {
      const events = [
        makeEvent({
          _id: 'evt-members-only',
          title: 'Members Only Night',
          visibility: 'public',
          ticketTiers: [
            {
              id: 'members',
              name: 'Members',
              pricing: {kind: 'fixed', priceCents: 500},
              visibility: 'public_viewable',
            },
          ],
        }),
      ];

      const {landingHarness} = await setup([], events);
      const eventsText = await landingHarness.getEventsText();
      expect(eventsText).toContain('Vetted only');
      expect(eventsText).not.toContain('$5');
    });

    it('says no tickets are on sale when every tier is hidden', async () => {
      const events = [
        makeEvent({
          _id: 'evt-hidden',
          title: 'Hidden Tiers Night',
          visibility: 'public',
          ticketTiers: [],
        }),
      ];

      const {landingHarness} = await setup([], events);
      const eventsText = await landingHarness.getEventsText();
      expect(eventsText).toContain('No tickets on sale');
      expect(eventsText).not.toContain('$0');
    });

    // With no locked tier on sale, the card prices as before tier
    // visibility: a stopped tier keeps its price headline.
    it('keeps the price when the only tier a visitor sees is stopped', async () => {
      const events = [
        makeEvent({
          _id: 'evt-stopped',
          title: 'Stopped Night',
          visibility: 'public',
          ticketTiers: [
            {
              id: 'door',
              name: 'Door',
              pricing: {kind: 'fixed', priceCents: 2500},
              salesStopped: true,
            },
          ],
        }),
      ];

      const {landingHarness} = await setup([], events);
      const eventsText = await landingHarness.getEventsText();
      expect(eventsText).toContain('$25');
      expect(eventsText).not.toContain('Sales ended');
    });

    // A publicly viewable event already needs vetting to buy, so its card
    // prices exactly as before tier visibility: no tier is singled out.
    it('prices a publicly viewable event as before for a signed-in visitor', async () => {
      const events = [
        makeEvent({
          _id: 'evt-viewable-tiers',
          title: 'Viewable Tiers Night',
          visibility: 'public_viewable',
          ticketTiers: [
            {
              id: 'members',
              name: 'Members',
              pricing: {kind: 'fixed', priceCents: 500},
              visibility: 'private',
            },
            {
              id: 'door',
              name: 'Door',
              pricing: {kind: 'fixed', priceCents: 2500},
            },
          ],
        }),
      ];

      const base = await configure([], events);
      base.authServiceSpy.isAuthenticated.set(true);
      await base.fixture.whenStable();
      const landingHarness = await TestbedHarnessEnvironment.harnessForFixture(
        base.fixture,
        LandingComponentHarness,
      );
      const eventsText = await landingHarness.getEventsText();
      expect(eventsText).toContain('$5');
      expect(eventsText).not.toContain('Vetted only');
    });
  });

  // -----------------------------------------------------------------------
  // Events query states
  // -----------------------------------------------------------------------

  describe('events query states', () => {
    it('shows skeleton rows while events are loading and does not center the hero', async () => {
      // The resource loader never resolves, so Angular keeps a PendingTask
      // open — whenStable() would hang. Bypass stabilization for the harness.
      const listUpcoming = vi.fn().mockReturnValue(new Promise(() => void 0));
      const {fixture, component} = await configure([], [], listUpcoming);
      // Render once by hand: whenStable() would wait on the pending resource.
      fixture.detectChanges();

      await manualChangeDetection(async () => {
        const landingHarness =
          await TestbedHarnessEnvironment.harnessForFixture(
            fixture,
            LandingComponentHarness,
          );
        expect(await landingHarness.hasEventsLoadingSection()).toBe(true);
        expect(await landingHarness.getEventsSkeletonCount()).toBeGreaterThan(
          0,
        );
        expect(await landingHarness.hasEventsSection()).toBe(false);
        expect(await landingHarness.hasEventsErrorSection()).toBe(false);
        expect(component.shouldCenter()).toBe(false);
      });
    });

    it('shows a fallback line instead of an invisible outage when the fetch fails', async () => {
      const listUpcoming = vi.fn().mockRejectedValue(new Error('outage'));
      const {landingHarness, component} = await setup([], [], listUpcoming);

      expect(await landingHarness.hasEventsErrorSection()).toBe(true);
      expect(await landingHarness.getEventsErrorText()).toContain(
        "events aren't loading right now",
      );
      expect(await landingHarness.hasEventsSection()).toBe(false);
      expect(await landingHarness.hasEventsLoadingSection()).toBe(false);
      expect(component.shouldCenter()).toBe(false);
    });

    it('renders events without skeleton or error once settled with data', async () => {
      const events = [makeEvent({_id: 'evt-1', title: 'Settled Event'})];
      const {landingHarness, component} = await setup([], events);

      expect(await landingHarness.hasEventsSection()).toBe(true);
      expect(await landingHarness.hasEventsLoadingSection()).toBe(false);
      expect(await landingHarness.hasEventsErrorSection()).toBe(false);
      expect(component.shouldCenter()).toBe(false);
    });

    it('centers the hero only when settled and empty', async () => {
      const {landingHarness, component} = await setup([], []);

      expect(await landingHarness.hasEventsSection()).toBe(false);
      expect(await landingHarness.hasEventsLoadingSection()).toBe(false);
      expect(await landingHarness.hasEventsErrorSection()).toBe(false);
      expect(component.shouldCenter()).toBe(true);
    });
  });

  // -----------------------------------------------------------------------
  // Events section
  // -----------------------------------------------------------------------

  describe('events section', () => {
    it('is NOT visible when no public events', async () => {
      const {landingHarness} = await setup([], []);
      expect(await landingHarness.hasEventsSection()).toBe(false);
    });

    it('IS visible when public events exist', async () => {
      const events = [
        makeEvent({
          _id: 'evt-1',
          title: 'Queer Rave',
          posterUrl: 'https://example.com/poster.jpg',
        }),
      ];

      const {landingHarness} = await setup([], events);
      expect(await landingHarness.hasEventsSection()).toBe(true);
    });
  });

  // -----------------------------------------------------------------------
  // Browse all link
  // -----------------------------------------------------------------------

  describe('browse all events link', () => {
    it('is NOT shown when 4 or fewer events', async () => {
      const events = [
        makeEvent({_id: 'evt-1', title: 'A'}),
        makeEvent({_id: 'evt-2', title: 'B'}),
        makeEvent({_id: 'evt-3', title: 'C'}),
        makeEvent({_id: 'evt-4', title: 'D'}),
      ];

      const {landingHarness} = await setup([], events);
      expect(await landingHarness.hasBrowseAllLink()).toBe(false);
    });

    it('IS shown when more than 4 events', async () => {
      const events = [
        makeEvent({_id: 'evt-1', title: 'A'}),
        makeEvent({_id: 'evt-2', title: 'B'}),
        makeEvent({_id: 'evt-3', title: 'C'}),
        makeEvent({_id: 'evt-4', title: 'D'}),
        makeEvent({_id: 'evt-5', title: 'E'}),
      ];

      const {landingHarness} = await setup([], events);
      expect(await landingHarness.hasBrowseAllLink()).toBe(true);
    });
  });

  // -----------------------------------------------------------------------
  // Communities section
  // -----------------------------------------------------------------------

  describe('communities section', () => {
    it('is NOT visible when no public communities', async () => {
      const {landingHarness} = await setup([]);
      expect(await landingHarness.hasCommunitiesSection()).toBe(false);
    });

    it('IS visible when public communities exist', async () => {
      const communities: MockCommunity[] = [
        {
          _id: 'org-1',
          name: 'Queer Collective',
          description: 'A space for everyone',
          website: 'https://example.com',
          logoUrl: null,
          slug: 'queer-collective',
        },
      ];

      const {landingHarness} = await setup(communities);
      expect(await landingHarness.hasCommunitiesSection()).toBe(true);
    });
  });

  // -----------------------------------------------------------------------
  // Accessibility — WCAG 2.5.3 Label in Name
  // -----------------------------------------------------------------------

  describe('accessible names', () => {
    it('does not override visible text with mismatched aria-labels on interactive controls', async () => {
      const communities: MockCommunity[] = [
        {
          _id: 'org-1',
          name: 'Queer Collective',
          description: 'A space for everyone',
          website: 'https://example.com',
          logoUrl: null,
          slug: 'queer-collective',
        },
      ];
      const events = [makeEvent({_id: 'evt-1', title: 'Queer Rave'})];

      const {landingHarness} = await setup(communities, events);

      expect(await landingHarness.getLoginButtonText()).toBe(
        'log in / sign up',
      );
      expect(await landingHarness.getLoginButtonAriaLabel()).toBeNull();
      expect(await landingHarness.getEventLinkAriaLabels()).toEqual([null]);
      expect(await landingHarness.getCommunityLinkAriaLabels()).toEqual([null]);
    });
  });
});
