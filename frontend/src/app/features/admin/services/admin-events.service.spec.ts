import {TestBed} from '@angular/core/testing';
import {ConvexError} from 'convex/values';
import {describe, it, expect, beforeEach} from 'vitest';
import {
  AdminEventsService,
  type TicketSalesStatus,
} from '@/features/admin/services/admin-events.service';
import {CONVEX} from 'convex-angular';
import {api} from '@convex/_generated/api';
import {type Id} from '@convex/_generated/dataModel';
import {
  createMockConvexClient,
  type MockConvexClient,
} from '../../../../testing/mock-types';

describe('AdminEventsService', () => {
  let service: AdminEventsService;
  let convexMock: MockConvexClient;

  const mockEventId = 'event123' as Id<'events'>;
  const mockGuestId = 'guest456' as Id<'guests'>;

  const mockEvent = {
    _id: mockEventId,
    _creationTime: Date.now(),
    title: 'Test Event',
    date: '2024-01-01T20:00:00.000Z',
    ticketTiers: [
      {
        id: 'general',
        name: 'General',
        pricing: {kind: 'fixed' as const, priceCents: 2500},
      },
    ],
    totalTickets: 100,
    status: 'published' as const,
    ticketSalesStatus: 'active' as const,
    visibility: 'public' as const,
    organizerId: 'org1' as Id<'organizers'>,
  };

  // Raw Convex payload intentionally omits `event.id` so tests verify
  // readManagementSurface adds `id: data.event._id`.
  const mockRawManagementSummary = {
    event: mockEvent,
    soldCount: 50,
    heldCount: 0,
    remainingCount: 50,
    isSoldOut: false,
    totalTickets: 100,
    imported: {total: 0, checkedIn: 0, bySource: []},
    tierBreakdown: [
      {
        tierId: 'general',
        name: 'General',
        ticketCount: 40,
        grossCents: 100000,
        netCents: 92000,
        quantity: 40,
      },
      {
        tierId: 'sliding',
        name: 'Pay what you can',
        ticketCount: 10,
        grossCents: 25000,
        netCents: 23000,
        quantity: 10,
      },
    ],
    salesByDay: [{date: '2024-01-01', quantity: 10}],
    revenue: {
      grossCents: 125000,
      processingFeeCents: 3750,
      platformFeeCents: 6250,
      refundedCents: 0,
      lostProcessingFeeCents: 0,
      netCents: 115000,
    },
    checkInStats: {checkedIn: 0, checkInRate: 0, buckets: []},
  };

  beforeEach(() => {
    convexMock = createMockConvexClient();

    TestBed.configureTestingModule({
      providers: [AdminEventsService, {provide: CONVEX, useValue: convexMock}],
    });
    service = TestBed.inject(AdminEventsService);
  });

  describe('getManagementSummary', () => {
    it('should fetch summary and map event._id to event.id', async () => {
      convexMock.action.mockResolvedValue(mockRawManagementSummary);

      const result = await service.getManagementSummary(mockEventId);

      expect(convexMock.action).toHaveBeenCalledWith(
        api.events.management.getManagementSummary,
        {
          eventId: mockEventId,
        },
      );
      expect(result.event._id).toBe(mockEventId);
      expect(result.event.id).toBe(mockEventId);
      expect(result.soldCount).toBe(50);
      expect(convexMock.action).toHaveBeenCalledTimes(1);
    });

    it('should retry transient failures and return data', async () => {
      convexMock.action
        .mockRejectedValueOnce(new Error('Transient failure'))
        .mockResolvedValue(mockRawManagementSummary);

      const result = await service.getManagementSummary(mockEventId);

      expect(result.event._id).toBe(mockEventId);
      expect(convexMock.action).toHaveBeenCalledTimes(2);
    });

    it('should throw when action fails', async () => {
      convexMock.action.mockRejectedValue(new Error('Failed to fetch'));

      await expect(service.getManagementSummary(mockEventId)).rejects.toThrow(
        'Failed to fetch',
      );
      expect(convexMock.action).toHaveBeenCalledTimes(5);
    });

    it('should not retry explicit large-event failures', async () => {
      convexMock.action.mockRejectedValue(
        new ConvexError({
          code: 'MANAGEMENT_DATA_TOO_LARGE',
          message:
            'Event management tickets exceed the supported limit of 10000 records. Admin metrics would be incomplete, so loading has been blocked.',
        }),
      );

      await expect(service.getManagementSummary(mockEventId)).rejects.toThrow(
        'MANAGEMENT_DATA_TOO_LARGE',
      );
      expect(convexMock.action).toHaveBeenCalledTimes(1);
    });

    it('should not retry a production-redacted FORBIDDEN error', async () => {
      // Production Convex redacts the message; only `data` keeps the code.
      const forbidden = new ConvexError(
        '[CONVEX A(events/management:getManagementSummary)] [Request ID: abc] Server Error\n  Called by client',
      );
      Reflect.set(forbidden, 'data', {
        code: 'FORBIDDEN',
        message: 'Unauthorized',
      });
      convexMock.action.mockRejectedValue(forbidden);

      await expect(service.getManagementSummary(mockEventId)).rejects.toBe(
        forbidden,
      );
      expect(convexMock.action).toHaveBeenCalledTimes(1);
    });
  });

  describe('updateTicketSalesStatus', () => {
    it.each<TicketSalesStatus>(['active', 'paused', 'ended'])(
      'should update ticket sales status to %s',
      async (status) => {
        convexMock.mutation.mockResolvedValue(undefined);

        await service.updateTicketSalesStatus(mockEventId, status);

        expect(convexMock.mutation).toHaveBeenCalledWith(
          api.events.management.update,
          {
            id: mockEventId,
            ticketSalesStatus: status,
          },
        );
      },
    );

    it('should throw when mutation fails', async () => {
      convexMock.mutation.mockRejectedValue(new Error('Unauthorized'));

      await expect(
        service.updateTicketSalesStatus(mockEventId, 'active'),
      ).rejects.toThrow('Unauthorized');
      expect(convexMock.mutation).toHaveBeenCalledTimes(3);
    });

    it('should retry transient mutation failures and then succeed', async () => {
      convexMock.mutation
        .mockRejectedValueOnce(new Error('Transient timeout'))
        .mockResolvedValueOnce(undefined);

      await service.updateTicketSalesStatus(mockEventId, 'paused');

      expect(convexMock.mutation).toHaveBeenCalledTimes(2);
      expect(convexMock.mutation).toHaveBeenLastCalledWith(
        api.events.management.update,
        {
          id: mockEventId,
          ticketSalesStatus: 'paused',
        },
      );
    });
  });

  describe('sendGuestTicket', () => {
    it('should send ticket email to guest', async () => {
      convexMock.client.action.mockResolvedValue({status: 'sent'});

      await service.sendGuestTicket(mockGuestId);

      expect(convexMock.client.action).toHaveBeenCalledWith(
        api.events.guest_actions.sendTicket,
        {
          guestId: mockGuestId,
        },
      );
    });

    it('should forward skipIfAlreadyEmailed for batch sends', async () => {
      convexMock.client.action.mockResolvedValue({status: 'skipped'});

      const result = await service.sendGuestTicket(mockGuestId, {
        skipIfAlreadyEmailed: true,
      });

      expect(convexMock.client.action).toHaveBeenCalledWith(
        api.events.guest_actions.sendTicket,
        {
          guestId: mockGuestId,
          skipIfAlreadyEmailed: true,
        },
      );
      expect(result).toEqual({status: 'skipped'});
    });
  });
});
