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
        date: '2099-06-01',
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

    expect(toast.success).toHaveBeenCalledWith(
      expect.stringMatching(/copied/i),
    );
  });

  it('should show a visible error when copying ticket ID fails', async () => {
    browserPlatformMock.writeClipboardText.mockRejectedValueOnce(
      new Error('denied'),
    );

    component.copyId('T1');
    await fixture.whenStable();

    expect(toast.error).toHaveBeenCalledWith(
      expect.stringMatching(/failed to copy/i),
    );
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
    expect(toast.success).toHaveBeenCalledWith(
      expect.stringMatching(/download started/i),
    );
  });

  describe('resale - State B: eligible to list', () => {
    beforeEach(async () => {
      const key = 'E1';
      availabilityByKey[key] = {
        E1: {isSoldOut: false, resaleAvailable: 0, resaleEnabled: true},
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
      expect(unavailableText).toMatch(/can.t calculate/i);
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

    it('should call resaleService.listTicketForResale after confirmation without manual refresh', async () => {
      const card = await harness.getTicketCard(0);
      await card.clickListForResale();
      await fixture.whenStable();

      await card.clickConfirmResaleListing();
      await fixture.whenStable();

      expect(resaleServiceMock.listTicketForResale).toHaveBeenCalledWith('T1');
      expect(paymentServiceMock.triggerRefresh).not.toHaveBeenCalled();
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
            date: '2099-06-02',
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
            date: '2099-06-01',
            resaleEnabled: false,
          },
        }),
      ]);
      await fixture.whenStable();

      const card = await harness.getTicketCard(0);
      expect(await card.hasListForResaleButton()).toBe(false);
    });
  });

  describe('resale - event already over', () => {
    it('should not offer listing once the event has ended', async () => {
      ticketsValue.set([
        makeTicket({
          resolvedEvent: {
            _id: 'E1',
            _creationTime: Date.now(),
            title: 'Test Event',
            date: '2020-06-01T20:00:00.000Z',
            resaleEnabled: true,
            resaleFeePct: 4.2,
          },
        }),
      ]);
      await fixture.whenStable();

      const card = await harness.getTicketCard(0);
      expect(await card.hasListForResaleButton()).toBe(false);
    });

    it('should keep offering listing while a multi-day event is still running', async () => {
      const inOneHour = new Date(Date.now() + 3_600_000).toISOString();
      const startedYesterday = new Date(Date.now() - 86_400_000).toISOString();
      ticketsValue.set([
        makeTicket({
          resolvedEvent: {
            _id: 'E1',
            _creationTime: Date.now(),
            title: 'Test Event',
            date: startedYesterday,
            endDate: inOneHour,
            resaleEnabled: true,
            resaleFeePct: 4.2,
          },
        }),
      ]);
      await fixture.whenStable();

      const card = await harness.getTicketCard(0);
      expect(await card.hasListForResaleButton()).toBe(true);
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

    it('should keep the ticket on screen when only availability errors', async () => {
      // Route the getBatchAvailability subscription to its error callback while
      // leaving resale subscriptions healthy. Emit on a microtask so
      // injectQueries has registered the active subscription (real Convex never
      // emits synchronously from onUpdate).
      let availabilityArrives: (value: unknown) => void = () => undefined;
      convexClientMock.onUpdate = vi.fn(
        (
          query: unknown,
          _args: unknown,
          onData: (value: unknown) => void,
          onError?: (err: Error) => void,
        ) => {
          if (isBatchAvailabilityQuery(query)) {
            availabilityArrives = onData;
            queueMicrotask(() =>
              onError?.(new Error('availability sync failed')),
            );
            return () => void 0;
          }
          onData({E1: [{_id: 'listing-1', ticketId: 'T1', status: 'listed'}]});
          return () => void 0;
        },
      );
      convexClientMock.client.onUpdate = convexClientMock.onUpdate;

      ticketsValue.set([makeTicket()]);
      await fixture.whenStable();
      await Promise.resolve();
      await fixture.whenStable();

      expect(await harness.hasErrorState()).toBe(false);
      const card = await harness.getTicketCard(0);
      expect(await card.getStatusBadgeText()).toBe('LISTED');
      // Without availability, "queued, 0 listings" would be a guess.
      expect(await card.hasQueuedBanner()).toBe(false);

      availabilityArrives({E1: {isSoldOut: false, resaleAvailable: 1}});
      await fixture.whenStable();
      expect(await card.hasQueuedBanner()).toBe(true);
    });
  });
});
