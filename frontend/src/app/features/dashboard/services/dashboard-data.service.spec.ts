import {TestBed} from '@angular/core/testing';
import {signal} from '@angular/core';
import {vi, describe, it, expect, beforeEach} from 'vitest';
import {
  DashboardDataService,
  type EventAvailability,
} from '@/features/dashboard/services/dashboard-data.service';
import {AuthService} from '@/core/services/auth.service';
import {type Community} from '@/core/services/communities.service';
import {CONVEX} from 'convex-angular';
import {api} from '@convex/_generated/api';
import {
  getFunctionName,
  type FunctionArgs,
  type FunctionReference,
} from 'convex/server';
import {
  createMockConvexClient,
  type MockConvexClient,
} from '@/testing/mock-types';
import {type UserModel} from '@/testing/user-model';
import {type UpcomingEvent} from '@/core/models/event.types';
import {type MyApplication} from '@/features/vetting/models/application.model';
import {type Id} from '@convex/_generated/dataModel';

// The Convex `api` proxy returns a fresh reference object on every property
// access, so identity comparison never holds. Compare by stable function name.
const BATCH_AVAILABILITY_NAME = getFunctionName(
  api.events.public.getBatchAvailability,
);
const isBatchAvailabilityQuery = (query: unknown): boolean =>
  getFunctionName(query as FunctionReference<'query'>) ===
  BATCH_AVAILABILITY_NAME;

const APPLICATION = getFunctionName(
  api.communities.applications.getMyApplication,
);
const EVENTS = getFunctionName(api.events.public.upcoming);
const COMMUNITIES = getFunctionName(api.communities.list.list);

describe('DashboardDataService', () => {
  let service: DashboardDataService;
  let authServiceMock: {
    user: ReturnType<typeof signal<UserModel | null>>;
  };
  // What each core subscription delivers; an Error goes to its error channel.
  let coreResults: Record<string, unknown>;
  let convexClientMock: MockConvexClient;

  // Availability results keyed by sorted eventIds join, mirroring the live
  // getBatchAvailability subscription: onUpdate receives the WHOLE chunk map
  // (eventId -> availability), so seed the full per-chunk map here.
  let availabilityByKey: Record<
    string,
    Record<string, EventAvailability | null>
  >;

  const mockUser: UserModel = {
    _id: 'user-1' as Id<'users'>,
    _creationTime: Date.now(),
    name: 'Test User',
    email: 'test@example.com',
  };

  const makeUpcomingEvent = (overrides: {
    _id: Id<'events'>;
    title: string;
    date: string;
    priceCents: number;
    totalTickets: number;
  }): UpcomingEvent => {
    const {priceCents, ...fields} = overrides;
    return {
      _creationTime: Date.now(),
      status: 'published',
      organizerId: 'org-1' as Id<'organizers'>,
      posterUrl: null,
      visibility: 'public',
      ticketTiers: [
        {id: 'regular', name: 'Regular', pricing: {kind: 'fixed', priceCents}},
      ],
      ...fields,
    };
  };
  const mockEvents: UpcomingEvent[] = [
    makeUpcomingEvent({
      _id: 'event-1' as Id<'events'>,
      title: 'Event 1',
      date: '2024-06-01T18:00:00Z',
      priceCents: 1000,
      totalTickets: 100,
    }),
    makeUpcomingEvent({
      _id: 'event-2' as Id<'events'>,
      title: 'Event 2',
      date: '2024-07-01T20:00:00Z',
      priceCents: 2000,
      totalTickets: 50,
    }),
  ];

  const mockCommunities: Community[] = [
    {
      _id: 'org-1' as Id<'organizers'>,
      _creationTime: Date.now(),
      name: 'Test Community',
      email: 'community@example.com',
      logoUrl: undefined,
      isPublicDirectory: true,
    },
  ];

  const mockApplication: MyApplication = {
    _id: 'app-1' as Id<'applications'>,
    _creationTime: Date.now(),
    userId: 'user-1' as Id<'users'>,
    status: 'approved',
    answers: {},
  };

  const mockBatchAvailability: Record<string, EventAvailability | null> = {
    'event-1': {
      isSoldOut: false,
      soldOutTierIds: [],
      tierRemaining: {},
      userTicketCount: 2,
      ticketSalesStatus: 'active',
      purchaseAccess: {allowed: true, source: 'direct'},
    },
    'event-2': {
      isSoldOut: true,
      soldOutTierIds: [],
      tierRemaining: {},
      userTicketCount: 0,
      ticketSalesStatus: 'ended',
      purchaseAccess: {allowed: false},
    },
  };

  function emitCoreResult(
    query: unknown,
    onData: (value: unknown) => void,
    onError?: (err: Error) => void,
  ): void {
    const result =
      coreResults[getFunctionName(query as FunctionReference<'query'>)];
    if (result instanceof Error) onError?.(result);
    else onData(result);
  }

  beforeEach(() => {
    authServiceMock = {
      user: signal<UserModel | null>(null),
    };

    coreResults = {
      [APPLICATION]: mockApplication,
      [EVENTS]: mockEvents,
      [COMMUNITIES]: mockCommunities,
    };

    // Default availability wiring: the batch subscription resolves per-chunk
    // using the sorted-eventIds key. Two events -> key 'event-1,event-2'.
    availabilityByKey = {'event-1,event-2': mockBatchAvailability};

    convexClientMock = createMockConvexClient();
    // Emissions are deferred to a microtask: injectQueries registers a
    // subscription in its active-key map only after onUpdate() returns, so a
    // synchronous emission is dropped by its staleness guard (the real client
    // never emits synchronously either).
    convexClientMock.onUpdate = vi.fn(
      (
        query: unknown,
        args: unknown,
        onData: (value: unknown) => void,
        onError?: (err: Error) => void,
      ) => {
        queueMicrotask(() => {
          if (!isBatchAvailabilityQuery(query)) {
            emitCoreResult(query, onData, onError);
            return;
          }
          const {eventIds} = args as {eventIds: string[]};
          onData(availabilityByKey[[...eventIds].sort().join(',')] ?? {});
        });
        return () => void 0;
      },
    );
    convexClientMock.client.onUpdate = convexClientMock.onUpdate;

    TestBed.configureTestingModule({
      providers: [
        DashboardDataService,
        {provide: AuthService, useValue: authServiceMock},
        {provide: CONVEX, useValue: convexClientMock},
      ],
    });

    service = TestBed.inject(DashboardDataService);
  });

  describe('core subscriptions', () => {
    describe('when user is not logged in', () => {
      it('returns empty dashboard data without subscribing', () => {
        TestBed.tick();

        expect(service.data()).toEqual({
          applicationStatus: null,
          applicationReason: null,
          events: [],
          communities: [],
        });
        expect(service.eventAvailability()).toEqual({});
        expect(service.isLoading()).toBe(false);
        expect(convexClientMock.onUpdate).not.toHaveBeenCalled();
      });
    });

    describe('when user is logged in', () => {
      beforeEach(() => {
        authServiceMock.user.set(mockUser);
      });

      it('should subscribe to batch availability for all events', async () => {
        await vi.waitFor(() => {
          TestBed.tick();
          const call: unknown[] | undefined =
            convexClientMock.onUpdate.mock.calls.find(([q]: unknown[]) =>
              isBatchAvailabilityQuery(q),
            );
          expect(call).toBeDefined();
          const args = call![1] as FunctionArgs<
            typeof api.events.public.getBatchAvailability
          >;
          expect(args.eventIds).toEqual(['event-1', 'event-2']);
          expect(typeof args.now).toBe('number');
        });
      });

      it('should not subscribe to batch availability when there are no events', async () => {
        coreResults[EVENTS] = [];

        await vi.waitFor(() => {
          TestBed.tick();
          expect(service.data()?.events).toEqual([]);
        });

        // Definitions collapse to {} for an empty event set, so no
        // availability subscription is ever opened.
        expect(
          convexClientMock.onUpdate.mock.calls.some(([q]: unknown[]) =>
            isBatchAvailabilityQuery(q),
          ),
        ).toBe(false);
      });
    });
  });

  describe('data aggregation', () => {
    beforeEach(() => {
      authServiceMock.user.set(mockUser);
    });

    it('should aggregate application status correctly', async () => {
      TestBed.tick();

      await vi.waitFor(() => {
        const data = service.data();
        expect(data?.applicationStatus).toBe('approved');
      });
    });

    it('should handle null application status', async () => {
      coreResults[APPLICATION] = null;

      TestBed.tick();

      await vi.waitFor(() => {
        expect(service.data()).toBeDefined();
        expect(service.data()?.applicationStatus).toBeNull();
      });
    });

    it('should prefer denyReason over legacy reason for applicationReason', async () => {
      coreResults[APPLICATION] = {
        ...mockApplication,
        status: 'rejected',
        denyReason: 'New deny reason',
        reason: 'Legacy reason',
      };

      TestBed.tick();

      await vi.waitFor(() => {
        const data = service.data();
        expect(data?.applicationReason).toBe('New deny reason');
      });
    });

    it('should fall back to legacy reason when denyReason is absent', async () => {
      coreResults[APPLICATION] = {
        ...mockApplication,
        status: 'rejected',
        reason: 'Legacy reason',
      };

      TestBed.tick();

      await vi.waitFor(() => {
        const data = service.data();
        expect(data?.applicationReason).toBe('Legacy reason');
      });
    });

    it('should aggregate events correctly', async () => {
      TestBed.tick();

      await vi.waitFor(() => {
        const data = service.data();
        expect(data?.events).toHaveLength(2);
        expect(data?.events[0].title).toBe('Event 1');
      });
    });

    it('should aggregate communities correctly', async () => {
      TestBed.tick();

      await vi.waitFor(() => {
        const data = service.data();
        expect(data?.communities).toHaveLength(1);
        expect(data?.communities[0].name).toBe('Test Community');
      });
    });

    it('should map event availability with default values', async () => {
      // Single event -> chunk key is just 'event-1'. Missing userTicketCount /
      // ticketSalesStatus must default to 0 / 'active' in the merged map.
      availabilityByKey = {
        'event-1': {
          'event-1': {
            isSoldOut: false,
            soldOutTierIds: [],
            tierRemaining: {},
            userTicketCount: undefined,
            ticketSalesStatus: undefined as unknown as 'active',
            purchaseAccess: {allowed: true, source: 'direct'},
          },
        },
      };
      coreResults[EVENTS] = [mockEvents[0]];

      await vi.waitFor(() => {
        TestBed.tick();
        const availability = service.eventAvailability()['event-1'];
        expect(availability?.userTicketCount).toBe(0);
        expect(availability?.ticketSalesStatus).toBe('active');
      });
    });

    it('keeps the tiers each event reports sold out', async () => {
      availabilityByKey = {
        'event-1': {
          'event-1': {
            isSoldOut: false,
            soldOutTierIds: ['early'],
            tierRemaining: {},
            ticketSalesStatus: 'active',
            purchaseAccess: {allowed: true, source: 'direct'},
          },
        },
      };
      coreResults[EVENTS] = [mockEvents[0]];

      await vi.waitFor(() => {
        TestBed.tick();
        expect(service.eventAvailability()['event-1']?.soldOutTierIds).toEqual([
          'early',
        ]);
      });
    });
  });

  describe('availability error handling', () => {
    beforeEach(() => {
      authServiceMock.user.set(mockUser);
    });

    it('should degrade gracefully when a batch availability chunk errors', async () => {
      const consoleSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

      // Drive the availability subscription into its error channel while the
      // rest of the dashboard resolves normally.
      convexClientMock.onUpdate = vi.fn(
        (
          query: unknown,
          _args: unknown,
          onData: (value: unknown) => void,
          onError?: (err: Error) => void,
        ) => {
          // Deferred past onUpdate's return so injectQueries' staleness guard
          // (registration happens after onUpdate) accepts the emission.
          queueMicrotask(() => {
            if (isBatchAvailabilityQuery(query)) {
              onError?.(new Error('Network error'));
              return;
            }
            emitCoreResult(query, onData, onError);
          });
          return () => void 0;
        },
      );
      convexClientMock.client.onUpdate = convexClientMock.onUpdate;

      await vi.waitFor(() => {
        TestBed.tick();
        // Core dashboard data still renders...
        expect(service.events()).toHaveLength(2);
        // ...while the errored chunk simply drops out of the map.
        expect(service.eventAvailability()).toEqual({});
      });

      // An availability failure must not hang the loading skeleton.
      expect(service.isLoading()).toBe(false);
      // Availability errors are swallowed, so they are not a load error.
      expect(service.hasLoadError()).toBe(false);

      expect(consoleSpy).toHaveBeenCalledWith(
        '%c[ERROR]%c Failed to load event availabilities',
        'color: #ff4444; font-weight: bold',
        'color: inherit',
        expect.any(Error),
      );

      consoleSpy.mockRestore();
    });

    it('should skip null availability entries', async () => {
      availabilityByKey = {
        'event-1,event-2': {
          'event-1': {
            isSoldOut: false,
            soldOutTierIds: [],
            tierRemaining: {},
            userTicketCount: 1,
            ticketSalesStatus: 'active',
            purchaseAccess: {allowed: true, source: 'direct'},
          },
          'event-2': null,
        },
      };

      await vi.waitFor(() => {
        TestBed.tick();
        expect(service.eventAvailability()['event-1']).toBeDefined();
        expect(service.eventAvailability()['event-2']).toBeUndefined();
      });
    });
  });

  describe('convenience computed signals', () => {
    beforeEach(() => {
      authServiceMock.user.set(mockUser);
    });

    it('should return default values when data is null', () => {
      // Before any data is loaded, computed signals should return defaults
      authServiceMock.user.set(null);

      expect(service.applicationStatus()).toBeNull();
      expect(service.events()).toEqual([]);
      expect(service.communities()).toEqual([]);
      expect(service.eventAvailability()).toEqual({});
    });
  });

  describe('isLoading signal', () => {
    it('should stay true while an availability chunk awaits its first result', async () => {
      // Capture but never invoke onData so the chunk stays pending.
      let deliver: ((value: unknown) => void) | undefined;
      convexClientMock.onUpdate = vi.fn(
        (query: unknown, _args: unknown, onData: (value: unknown) => void) => {
          if (isBatchAvailabilityQuery(query)) {
            deliver = onData;
            return () => void 0;
          }
          queueMicrotask(() => emitCoreResult(query, onData));
          return () => void 0;
        },
      );
      convexClientMock.client.onUpdate = convexClientMock.onUpdate;

      authServiceMock.user.set(mockUser);

      // Core queries resolve and the pending availability chunk keeps loading true.
      await vi.waitFor(() => {
        TestBed.tick();
        expect(service.events()).toHaveLength(2);
        expect(deliver).toBeDefined();
        expect(service.isLoading()).toBe(true);
      });

      // First availability result arrives -> loading resolves.
      deliver!(mockBatchAvailability);

      await vi.waitFor(() => {
        TestBed.tick();
        expect(service.isLoading()).toBe(false);
      });
    });

    it('stays false when listed events change later', async () => {
      const start = Date.now();
      const now = vi.spyOn(Date, 'now').mockReturnValue(start);
      const deliver = new Map<string, (value: unknown) => void>();
      convexClientMock.onUpdate = vi.fn(
        (query: unknown, _args: unknown, onData: (value: unknown) => void) => {
          deliver.set(
            getFunctionName(query as FunctionReference<'query'>),
            onData,
          );
          return () => void 0;
        },
      );
      convexClientMock.client.onUpdate = convexClientMock.onUpdate;
      authServiceMock.user.set(mockUser);
      TestBed.tick();
      for (const name of [APPLICATION, EVENTS, COMMUNITIES]) {
        deliver.get(name)!(coreResults[name]);
      }
      TestBed.tick();
      deliver.get(BATCH_AVAILABILITY_NAME)!(mockBatchAvailability);
      TestBed.tick();
      expect(service.isLoading()).toBe(false);

      now.mockReturnValue(start + 2 * 60_000);
      deliver.get(EVENTS)!([
        {...mockEvents[0], title: 'Renamed'},
        mockEvents[1],
      ]);
      TestBed.tick();
      expect(service.events()[0].title).toBe('Renamed');
      expect(service.isLoading()).toBe(false);

      // A newly listed event loads its availability behind the current page.
      deliver.get(EVENTS)!([
        ...mockEvents,
        {...mockEvents[0], _id: 'event-3' as Id<'events'>},
      ]);
      TestBed.tick();
      expect(service.events()).toHaveLength(3);
      expect(service.isLoading()).toBe(false);

      // So does the first event after the list was empty.
      deliver.get(EVENTS)!([]);
      TestBed.tick();
      deliver.get(EVENTS)!([mockEvents[0]]);
      TestBed.tick();
      expect(service.events()).toHaveLength(1);
      expect(service.isLoading()).toBe(false);
      now.mockRestore();
    });
  });

  describe('hasLoadError signal', () => {
    it('should return safe defaults for all computed signals when in error state', async () => {
      coreResults[EVENTS] = new Error('Network failure');
      authServiceMock.user.set(mockUser);
      TestBed.tick();

      await vi.waitFor(() => {
        expect(service.hasLoadError()).toBe(true);
      });

      // All computed signals must return safe defaults — not throw
      expect(service.applicationStatus()).toBeNull();
      expect(service.applicationReason()).toBeNull();
      expect(service.events()).toEqual([]);
      expect(service.communities()).toEqual([]);
      expect(service.eventAvailability()).toEqual({});
    });
  });
});
