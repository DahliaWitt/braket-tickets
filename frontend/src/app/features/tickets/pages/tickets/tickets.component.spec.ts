import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {TicketsComponent} from './tickets.component';
import {PaymentService} from '@/features/tickets/services/payment.service';
import {AuthService} from '@/core/services/auth.service';
import {ResaleService} from '@/features/tickets/services/resale.service';
import {CONVEX} from 'convex-angular';
import {api} from '@convex/_generated/api';
import {
  getFunctionName,
  type FunctionArgs,
  type FunctionReference,
} from 'convex/server';
import {signal} from '@angular/core';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {ZardTicketsHarness} from './tickets.component.harness';
import {provideRouter} from '@angular/router';
import {vi, describe, it, expect, beforeEach} from 'vitest';
import {toast} from 'ngx-sonner';
import {BrowserPlatformService} from '@/core/services/browser-platform.service';
import {
  createMockConvexClient,
  type MockConvexClient,
} from '@/testing/mock-types';

// The Convex `api` proxy returns a fresh reference object on every property
// access, so identity comparison never holds. Compare by stable function name.
const BATCH_AVAILABILITY_NAME = getFunctionName(
  api.events.public.getBatchAvailability,
);
const isBatchAvailabilityQuery = (query: unknown): boolean =>
  getFunctionName(query as FunctionReference<'query'>) ===
  BATCH_AVAILABILITY_NAME;

describe('TicketsComponent', () => {
  let component: TicketsComponent;
  let fixture: ComponentFixture<TicketsComponent>;
  let harness: ZardTicketsHarness;

  // Mock signals for ticketsResource
  const ticketsValue = signal<unknown[] | undefined>([]);
  const ticketsIsLoading = signal(false);
  const ticketsError = signal<Error | undefined>(undefined);

  const paymentServiceMock = {
    getMyTickets: vi.fn().mockResolvedValue([]),
    getMyTicketPdf: vi
      .fn()
      .mockResolvedValue('data:application/pdf;base64,abc123'),
    ticketsResource: {
      value: ticketsValue,
      isLoading: ticketsIsLoading,
      error: ticketsError,
    },
    triggerRefresh: vi.fn(),
  };

  const authSettledSignal = signal(true);
  const authServiceMock = {
    user: signal({_id: 'U1', name: 'Test User'}),
    userRole: signal('user'),
    authSettled: authSettledSignal,
    isScannerStaff: signal(false),
    isCommunityAdmin: signal(false),
    logout: vi.fn(),
  };

  const resaleServiceMock = {
    listTicketForResale: vi.fn().mockResolvedValue('listing-1'),
    cancelResaleListing: vi.fn().mockResolvedValue(undefined),
  };

  let availabilityByKey: Record<string, Record<string, unknown>>;
  let resaleListingsByKey: Record<
    string,
    Record<string, {_id: string; ticketId: string; status: string}[]>
  >;

  const convexClientMock: MockConvexClient = createMockConvexClient();
  const browserPlatformMock = {
    navigateWithAnchor: vi.fn(),
    writeClipboardText: vi.fn().mockResolvedValue(undefined),
    focusElementById: vi.fn((id: string) => {
      document.getElementById(id)?.focus();
    }),
  };

  /** One event's batch availability, in the shape the server returns. */
  function makeAvailability(
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      isSoldOut: false,
      resaleAvailable: 0,
      resaleEnabled: true,
      purchaseAccess: {allowed: true},
      lockedTierIds: [],
      soldOutTierIds: [],
      tierRemaining: {},
      ...overrides,
    };
  }

  function makeTicket(overrides: Record<string, unknown> = {}) {
    return {
      _id: 'T1',
      _creationTime: Date.now(),
      eventId: 'E1',
      userId: 'U1',
      status: 'valid',
      tier: 'regular',
      resolvedEvent: {
        _id: 'E1',
        _creationTime: Date.now(),
        title: 'Test Event',
        date: '2026-06-01',
        resaleEnabled: true,
        resaleFeePct: 4.2,
        ticketTiers: [
          {
            id: 'regular',
            name: 'Regular',
            pricing: {kind: 'fixed', priceCents: 2500},
          },
        ],
      },
      resaleSellerSettlement: {
        sellerPaidAmount: 2500,
        resaleFeeCents: 105,
        sellerRefundAmount: 2395,
        lostProcessingFeeCents: 103,
      },
      ...overrides,
    };
  }

  beforeEach(async () => {
    // Reset signals and mocks
    ticketsValue.set([]);
    ticketsIsLoading.set(false);
    ticketsError.set(undefined);
    authSettledSignal.set(true);
    availabilityByKey = {};
    resaleListingsByKey = {};
    browserPlatformMock.writeClipboardText.mockResolvedValue(undefined);
    paymentServiceMock.getMyTicketPdf.mockResolvedValue(
      'data:application/pdf;base64,abc123',
    );
    vi.spyOn(toast, 'success').mockImplementation(() => '');
    vi.spyOn(toast, 'error').mockImplementation(() => '');

    convexClientMock.onUpdate = vi.fn(
      (query: unknown, args: unknown, onData: (value: unknown) => void) => {
        const eventIds = (args as {eventIds?: string[]} | undefined)?.eventIds;
        const source = isBatchAvailabilityQuery(query)
          ? availabilityByKey
          : resaleListingsByKey;
        // Emit on a microtask to mirror the real Convex client: injectQueries
        // registers the active subscription only after onUpdate returns, so a
        // synchronous first emission would be silently discarded.
        queueMicrotask(() => {
          if (!eventIds || eventIds.length === 0) {
            onData({});
            return;
          }
          const key = [...eventIds].sort().join(',');
          onData(source[key] ?? {});
        });
        return () => void 0;
      },
    );
    convexClientMock.client.onUpdate = convexClientMock.onUpdate;

    await TestBed.configureTestingModule({
      imports: [TicketsComponent],
      providers: [
        {provide: PaymentService, useValue: paymentServiceMock},
        {provide: AuthService, useValue: authServiceMock},
        {provide: ResaleService, useValue: resaleServiceMock},
        {provide: CONVEX, useValue: convexClientMock},
        {provide: BrowserPlatformService, useValue: browserPlatformMock},
        provideRouter([]),
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(TicketsComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
    harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      ZardTicketsHarness,
    );
  });

  it('should show empty state when no tickets are found', async () => {
    expect(await harness.getTicketCount()).toBe(0);
    expect(await harness.hasEmptyState()).toBe(true);
  });

  it('should show skeletons, not the empty state, during the optimistic activation window', async () => {
    // Route admitted on a cached credential: the tickets query has not
    // started (isLoading false, zero tickets) but auth has not settled.
    // Flashing "No tickets found" here would mislead a signed-in buyer.
    authSettledSignal.set(false);
    await fixture.whenStable();

    expect(await harness.hasEmptyState()).toBe(false);
    expect(await harness.hasLoadingSkeletons()).toBe(true);
  });

  it('should render ticket list when tickets are available', async () => {
    ticketsValue.set([
      makeTicket({_id: 'T1'}),
      makeTicket({_id: 'T2', eventId: 'E2'}),
    ]);
    await fixture.whenStable();

    expect(await harness.getTicketCount()).toBe(2);
    expect(await harness.hasEmptyState()).toBe(false);
  });

  it('should request availability with unique event IDs', async () => {
    ticketsValue.set([
      makeTicket({_id: 'T1', eventId: 'E1'}),
      makeTicket({_id: 'T2', eventId: 'E1'}),
      makeTicket({_id: 'T3', eventId: 'E2'}),
    ]);
    await fixture.whenStable();

    const call: unknown[] | undefined =
      convexClientMock.onUpdate.mock.calls.find(([q]: unknown[]) =>
        isBatchAvailabilityQuery(q),
      );
    expect(call).toBeDefined();
    const args = call![1] as FunctionArgs<
      typeof api.events.public.getBatchAvailability
    >;
    expect(args.eventIds).toEqual(['E1', 'E2']);
    expect(typeof args.now).toBe('number');
  });

  it('should copy ticket ID', () => {
    component.copyId('T1');
    expect(browserPlatformMock.writeClipboardText).toHaveBeenCalledWith('T1');
  });

  it('should show visible confirmation after copying ticket ID', async () => {
    component.copyId('T1');
    await fixture.whenStable();

    expect(toast.success).toHaveBeenCalledWith('Ticket ID copied.');
  });

  it('should show a visible error when copying ticket ID fails', async () => {
    browserPlatformMock.writeClipboardText.mockRejectedValueOnce(
      new Error('denied'),
    );

    component.copyId('T1');
    await fixture.whenStable();

    expect(toast.error).toHaveBeenCalledWith('Failed to copy ticket ID.');
  });

  it('should trigger ticket PDF download and show visible feedback', async () => {
    ticketsValue.set([makeTicket({_id: 'T1'})]);
    await fixture.whenStable();

    const card = await harness.getTicketCard(0);
    await card.clickDownloadPdf();
    await fixture.whenStable();

    expect(paymentServiceMock.getMyTicketPdf).toHaveBeenCalledWith('T1');
    expect(browserPlatformMock.navigateWithAnchor).toHaveBeenCalledWith(
      'data:application/pdf;base64,abc123',
      'ticket-T1.pdf',
    );
    expect(toast.success).toHaveBeenCalledWith('Ticket PDF download started.');
  });

  describe('resale - State B: eligible to list', () => {
    beforeEach(async () => {
      const key = 'E1';
      availabilityByKey[key] = {
        E1: makeAvailability(),
      };
      resaleListingsByKey[key] = {
        E1: [],
      };

      ticketsValue.set([makeTicket()]);
      await fixture.whenStable();
    });

    it('should show List for Resale button when resale is enabled', async () => {
      const card = await harness.getTicketCard(0);
      expect(await card.hasListForResaleButton()).toBe(true);
    });

    it('should not show cancel button when no listing exists', async () => {
      const card = await harness.getTicketCard(0);
      expect(await card.hasCancelListingButton()).toBe(false);
    });

    it('should open a confirmation flow before listing', async () => {
      const card = await harness.getTicketCard(0);
      await card.clickListForResale();
      await fixture.whenStable();

      expect(await card.hasResaleConfirmationPanel()).toBe(true);
      await card.waitForConfirmResaleListingFocus();
      expect(await card.isConfirmResaleListingFocused()).toBe(true);
      expect(resaleServiceMock.listTicketForResale).not.toHaveBeenCalled();
    });

    it('should disclose seller payout math before listing', async () => {
      const card = await harness.getTicketCard(0);
      await card.clickListForResale();
      await fixture.whenStable();

      const disclosure = await card.getResaleSellerDisclosureText();
      expect(disclosure).toContain('Original ticket price');
      expect(disclosure).toContain('$25');
      expect(disclosure).toContain('4.2%');
      expect(disclosure).toContain('$1.05');
      expect(disclosure).toContain('$23.95');
      expect(disclosure).not.toContain('$1.03');
      const disclosureNote = await card.getResaleSellerDisclosureNoteText();
      expect(disclosureNote).toContain('$1.03');
    });

    it('should block resale confirmation when payout math is unavailable', async () => {
      ticketsValue.set([makeTicket({resaleSellerSettlement: undefined})]);
      await fixture.whenStable();

      const card = await harness.getTicketCard(0);
      await card.clickListForResale();
      await fixture.whenStable();

      expect(await card.getResaleSellerDisclosureText()).toBeNull();
      const unavailableText =
        await card.getResaleSellerDisclosureUnavailableText();
      expect(unavailableText).toContain("We can't calculate the resale payout");
      expect(await card.isConfirmResaleListingDisabled()).toBe(true);
      await card.clickConfirmResaleListing();
      await fixture.whenStable();
      expect(resaleServiceMock.listTicketForResale).not.toHaveBeenCalled();
    });

    it('should close the confirmation flow without listing', async () => {
      const card = await harness.getTicketCard(0);
      await card.clickListForResale();
      await fixture.whenStable();

      await card.clickCancelResaleFlow();
      await fixture.whenStable();

      expect(await card.hasResaleConfirmationPanel()).toBe(false);
      expect(resaleServiceMock.listTicketForResale).not.toHaveBeenCalled();
    });

    it('should call resaleService.listTicketForResale after confirmation', async () => {
      const card = await harness.getTicketCard(0);
      await card.clickListForResale();
      await fixture.whenStable();

      await card.clickConfirmResaleListing();
      await fixture.whenStable();

      expect(resaleServiceMock.listTicketForResale).toHaveBeenCalledWith('T1');
    });

    it('should show listed state immediately after successful confirmation', async () => {
      const card = await harness.getTicketCard(0);
      await card.clickListForResale();
      await fixture.whenStable();

      await card.clickConfirmResaleListing();
      await fixture.whenStable();

      expect(await card.getStatusBadgeText()).toBe('LISTED');
      expect(await card.hasListForResaleButton()).toBe(false);
      expect(await card.hasCancelListingButton()).toBe(true);
    });

    it('should rely on realtime query updates instead of manual refresh', async () => {
      const card = await harness.getTicketCard(0);
      await card.clickListForResale();
      await fixture.whenStable();

      await card.clickConfirmResaleListing();
      await fixture.whenStable();
      expect(paymentServiceMock.triggerRefresh).not.toHaveBeenCalled();
    });

    it('should disable other resale entry buttons while a listing is in flight', async () => {
      let resolveListing!: (listingId: string) => void;
      resaleServiceMock.listTicketForResale.mockReturnValueOnce(
        new Promise<string>((resolve) => {
          resolveListing = resolve;
        }),
      );
      ticketsValue.set([
        makeTicket({_id: 'T1', eventId: 'E1'}),
        makeTicket({
          _id: 'T2',
          eventId: 'E2',
          resolvedEvent: {
            _id: 'E2',
            _creationTime: Date.now(),
            title: 'Second Event',
            date: '2026-06-02',
            resaleEnabled: true,
          },
        }),
      ]);
      await fixture.whenStable();

      const firstCard = await harness.getTicketCard(0);
      const secondCard = await harness.getTicketCard(1);
      await firstCard.clickListForResale();
      await fixture.whenStable();
      await firstCard.clickConfirmResaleListing();
      await fixture.whenStable();

      expect(await secondCard.isListForResaleDisabled()).toBe(true);

      resolveListing('listing-1');
      await fixture.whenStable();
    });
  });

  describe('resale - listed ticket banners', () => {
    const OPEN = 'tier_open00000001';
    const MEMBERS = 'tier_members00001';
    const SECRET = 'tier_secret000001';
    const GUEST_LIST = 'tier_guestlist001';

    function listedTicket(
      tier: string,
      eventVisibility = 'public',
    ): Record<string, unknown> {
      return makeTicket({
        tier,
        resolvedEvent: {
          _id: 'E1',
          _creationTime: Date.now(),
          title: 'Test Event',
          date: '2026-06-01',
          visibility: eventVisibility,
          resaleEnabled: true,
          resaleFeePct: 4.2,
          ticketTiers: [
            // Open and Secret have limits, so the server lists them in
            // `soldOutTierIds` once they are gone. Members and Guest list
            // have none and never appear in the per-tier lists.
            {
              id: OPEN,
              name: 'Open',
              pricing: {kind: 'fixed', priceCents: 1500},
              limit: 50,
            },
            {
              id: MEMBERS,
              name: 'Members',
              visibility: 'public_viewable',
              pricing: {kind: 'fixed', priceCents: 1000},
            },
            {
              id: SECRET,
              name: 'Secret',
              visibility: 'private',
              pricing: {kind: 'fixed', priceCents: 1000},
              limit: 10,
            },
            {
              id: GUEST_LIST,
              name: 'Guest list',
              visibility: 'private',
              pricing: {kind: 'fixed', priceCents: 0},
            },
          ],
        },
      });
    }

    async function render(
      ticket: Record<string, unknown>,
      availability: Record<string, unknown>,
    ): Promise<Awaited<ReturnType<typeof harness.getTicketCard>>> {
      availabilityByKey['E1'] = {E1: makeAvailability(availability)};
      resaleListingsByKey['E1'] = {
        E1: [{_id: 'L1', ticketId: 'T1', status: 'listed'}],
      };
      ticketsValue.set([ticket]);
      await fixture.whenStable();
      await fixture.whenStable();
      return harness.getTicketCard(0);
    }

    it('tells a seller who sees every tier their ticket is purchasable once the event sells out', async () => {
      const card = await render(listedTicket(OPEN), {
        isSoldOut: true,
        resaleAvailable: 3,
        soldOutTierIds: [OPEN, SECRET],
      });

      expect(await card.hasAvailableBanner()).toBe(true);
      expect(await card.hasQueuedBanner()).toBe(false);
      expect(await card.getResaleQueueCountText()).toBe('3 listings in queue');
    });

    it('keeps the listing queued while the event is not sold out for the seller', async () => {
      const card = await render(listedTicket(OPEN), {resaleAvailable: 1});

      expect(await card.hasAvailableBanner()).toBe(false);
      expect(await card.hasQueuedBanner()).toBe(true);
      expect(await card.getQueuedBannerText()).toBe(
        'Your ticket is queued for resale. A buyer can pick it up once the event sells out for them.',
      );
      expect(await card.getResaleQueueCountText()).toBe('1 listing in queue');
    });

    it('tells an unvetted seller their unrestricted ticket is purchasable when only a hidden tier has stock', async () => {
      // D4: the event is sold out for buyers who cannot see the hidden tier,
      // and they may buy the Open rate, so resale checkout serves them.
      const card = await render(listedTicket(OPEN), {
        isSoldOut: true,
        resaleAvailable: 1,
        soldOutTierIds: [OPEN],
      });

      expect(await card.hasAvailableBanner()).toBe(true);
      expect(await card.getResaleQueueCountText()).toBe('1 listing in queue');
    });

    it('does not promise buyers for a ticket in a tier locked for the seller', async () => {
      // Only vetted buyers can take a Members ticket, and the event is sold
      // out for them only once every tier is.
      const card = await render(listedTicket(MEMBERS), {
        isSoldOut: true,
        lockedTierIds: [MEMBERS],
        soldOutTierIds: [OPEN],
      });

      expect(await card.hasAvailableBanner()).toBe(false);
      expect(await card.hasQueuedBanner()).toBe(true);
      expect(await card.getResaleQueueCountText()).toBeNull();
    });

    it('does not promise buyers for a ticket in a tier hidden from the seller', async () => {
      const card = await render(listedTicket(SECRET), {
        isSoldOut: true,
        resaleAvailable: 2,
        lockedTierIds: [MEMBERS],
        soldOutTierIds: [OPEN, MEMBERS],
      });

      expect(await card.hasAvailableBanner()).toBe(false);
      expect(await card.hasQueuedBanner()).toBe(true);
      // The count leaves out tiers the seller cannot buy, their own included.
      expect(await card.getResaleQueueCountText()).toBeNull();
    });

    it('tells a vetted seller their vetted-only ticket is purchasable when the event sells out', async () => {
      const card = await render(listedTicket(SECRET), {
        isSoldOut: true,
        resaleAvailable: 1,
        soldOutTierIds: [OPEN, SECRET],
      });

      expect(await card.hasAvailableBanner()).toBe(true);
      expect(await card.getResaleQueueCountText()).toBe('1 listing in queue');
    });

    it('stays cautious about a hidden tier with no limit, which no per-tier list can confirm', async () => {
      // Availability cannot show whether the seller sees an unlimited hidden
      // tier, so the banner under-promises rather than claim buyers exist.
      const card = await render(listedTicket(GUEST_LIST), {
        isSoldOut: true,
        resaleAvailable: 1,
        soldOutTierIds: [OPEN, SECRET],
      });

      expect(await card.hasAvailableBanner()).toBe(false);
      expect(await card.hasQueuedBanner()).toBe(true);
      expect(await card.getResaleQueueCountText()).toBeNull();
    });

    it('knows a seller can buy a vetted-only tier everyone sees, without per-tier counts', async () => {
      // Members has no limit, so it is in neither per-tier list. A tier
      // everyone sees is locked or buyable, and this one is not locked.
      const card = await render(listedTicket(MEMBERS), {
        isSoldOut: true,
        resaleAvailable: 1,
        soldOutTierIds: [OPEN],
      });

      expect(await card.hasAvailableBanner()).toBe(true);
      expect(await card.getResaleQueueCountText()).toBe('1 listing in queue');
    });

    it('does not promise buyers when the event gate stops the seller', async () => {
      const card = await render(listedTicket(OPEN, 'public_viewable'), {
        isSoldOut: true,
        purchaseAccess: {allowed: false},
      });

      expect(await card.hasAvailableBanner()).toBe(false);
      expect(await card.hasQueuedBanner()).toBe(true);
      expect(await card.getResaleQueueCountText()).toBeNull();
    });

    it('shows a capped count as a lower bound', async () => {
      const card = await render(listedTicket(OPEN), {
        isSoldOut: true,
        resaleAvailable: 200,
        resaleAvailableCapped: true,
        soldOutTierIds: [OPEN],
      });

      expect(await card.getResaleQueueCountText()).toBe(
        '200+ listings in queue',
      );
    });

    it('pluralizes a capped count of one', async () => {
      const card = await render(listedTicket(OPEN), {
        resaleAvailable: 1,
        resaleAvailableCapped: true,
      });

      expect(await card.getResaleQueueCountText()).toBe('1+ listings in queue');
    });
  });

  describe('tier name', () => {
    function eventWithTiers(
      ticketTiers: {id: string; name: string}[],
    ): Record<string, unknown> {
      return {
        _id: 'E1',
        _creationTime: Date.now(),
        title: 'Test Event',
        date: '2026-06-01',
        resaleEnabled: false,
        ticketTiers: ticketTiers.map((tier) => ({
          ...tier,
          pricing: {kind: 'fixed', priceCents: 1000},
        })),
      };
    }

    it("shows the organizer's name for the ticket's tier", async () => {
      ticketsValue.set([
        makeTicket({
          tier: 'tier_8f3a2c1d9e7b',
          resolvedEvent: eventWithTiers([
            {id: 'tier_1a2b3c4d5e6f', name: 'Early bird'},
            {id: 'tier_8f3a2c1d9e7b', name: 'Late night'},
          ]),
        }),
      ]);
      await fixture.whenStable();

      const card = await harness.getTicketCard(0);
      expect(await card.getTierText()).toBe('Late night');
    });

    it('shows a tier name that already says admission once', async () => {
      ticketsValue.set([
        makeTicket({
          tier: 'tier_1a2b3c4d5e6f',
          resolvedEvent: eventWithTiers([
            {id: 'tier_1a2b3c4d5e6f', name: 'General Admission'},
          ]),
        }),
      ]);
      await fixture.whenStable();

      const card = await harness.getTicketCard(0);
      expect(await card.getTierText()).toBe('General Admission');
    });

    it('falls back to a generic name when the tier cannot be resolved', async () => {
      ticketsValue.set([
        makeTicket({tier: 'tier_unknown', resolvedEvent: null}),
      ]);
      await fixture.whenStable();

      const card = await harness.getTicketCard(0);
      expect(await card.getTierText()).toBe('Ticket');
    });
  });

  describe('resale - State A: resale not enabled', () => {
    it('should not show resale button when event has resale disabled', async () => {
      ticketsValue.set([
        makeTicket({
          resolvedEvent: {
            _id: 'E1',
            _creationTime: Date.now(),
            title: 'Test Event',
            date: '2026-06-01',
            resaleEnabled: false,
          },
        }),
      ]);
      await fixture.whenStable();

      const card = await harness.getTicketCard(0);
      expect(await card.hasListForResaleButton()).toBe(false);
    });
  });

  describe('resale - non-valid tickets', () => {
    it('should not show List for Resale for used tickets', async () => {
      ticketsValue.set([makeTicket({status: 'used'})]);
      await fixture.whenStable();

      const card = await harness.getTicketCard(0);
      expect(await card.hasListForResaleButton()).toBe(false);
    });
  });

  describe('error state', () => {
    it('should show error state when tickets query errors', async () => {
      ticketsError.set(new Error('Network failure'));
      await fixture.whenStable();

      expect(await harness.hasErrorState()).toBe(true);
      expect(await harness.hasEmptyState()).toBe(false);
      expect(await harness.getTicketCount()).toBe(0);
    });

    it('should not show error state when there is no error', async () => {
      ticketsValue.set([makeTicket()]);
      await fixture.whenStable();

      expect(await harness.hasErrorState()).toBe(false);
    });

    it('should return empty tickets array and set hasLoadError when in error state', async () => {
      ticketsError.set(new Error('Server error'));
      await fixture.whenStable();

      expect(component.tickets()).toEqual([]);
      expect(component.hasLoadError()).toBe(true);
    });

    it('should set hasLoadError when an availability chunk subscription errors', async () => {
      // Route the getBatchAvailability subscription to its error callback while
      // leaving resale subscriptions healthy — a single errored chunk must
      // surface the branded error state. Emit on a microtask so injectQueries
      // has registered the active subscription (real Convex never emits
      // synchronously from onUpdate).
      convexClientMock.onUpdate = vi.fn(
        (
          query: unknown,
          _args: unknown,
          onData: (value: unknown) => void,
          onError?: (err: Error) => void,
        ) => {
          if (isBatchAvailabilityQuery(query)) {
            queueMicrotask(() =>
              onError?.(new Error('availability sync failed')),
            );
            return () => void 0;
          }
          onData({});
          return () => void 0;
        },
      );
      convexClientMock.client.onUpdate = convexClientMock.onUpdate;

      ticketsValue.set([makeTicket()]);
      await fixture.whenStable();
      await Promise.resolve();
      await fixture.whenStable();

      expect(component.hasLoadError()).toBe(true);
      expect(await harness.hasErrorState()).toBe(true);
      expect(await harness.getTicketCount()).toBe(0);
    });
  });
});
