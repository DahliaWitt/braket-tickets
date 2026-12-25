import {TestBed} from '@angular/core/testing';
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

  beforeEach(() => {
    convexMock = createMockConvexClient();

    TestBed.configureTestingModule({
      providers: [AdminEventsService, {provide: CONVEX, useValue: convexMock}],
    });
    service = TestBed.inject(AdminEventsService);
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
