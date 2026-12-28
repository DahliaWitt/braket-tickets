import {TestBed} from '@angular/core/testing';
import {EventsService} from '@/features/admin/services/events.service';
import {ImageUploadService} from '@/features/admin/services/image-upload.service';
import {AuthService} from '@/core/services/auth.service';
import {CONVEX} from 'convex-angular';
import {api} from '@convex/_generated/api';
import {type Id} from '@convex/_generated/dataModel';
import {describe, it, expect, beforeEach, vi} from 'vitest';
import {
  createMockConvexClient,
  type MockConvexClient,
} from '../../../../testing/mock-types';

describe('EventsService', () => {
  let service: EventsService;
  let convexClientMock: MockConvexClient;
  const imageUploads = {upload: vi.fn()};

  const mockEvents = [
    {
      _id: '1',
      title: 'Event 1',
      date: '2023-01-01',
      ticketTiers: [
        {
          id: 'regular',
          name: 'Regular',
          pricing: {kind: 'fixed', priceCents: 100},
        },
      ],
      totalTickets: 100,
      status: 'published',
      _creationTime: 123,
    },
  ];

  beforeEach(() => {
    convexClientMock = createMockConvexClient();
    imageUploads.upload.mockReset();

    TestBed.configureTestingModule({
      providers: [
        EventsService,
        {provide: CONVEX, useValue: convexClientMock},
        {provide: ImageUploadService, useValue: imageUploads},
        {provide: AuthService, useValue: {}}, // Minimal mock
      ],
    });
    service = TestBed.inject(EventsService);
  });

  describe('getOneForEdit', () => {
    it('should fetch an event through the admin edit query', async () => {
      convexClientMock.client.query.mockResolvedValue(mockEvents[0]);

      const event = await service.getOneForEdit('event-id');

      expect(event).toBe(mockEvents[0]);
      expect(convexClientMock.client.query).toHaveBeenCalledWith(
        api.events.management.getForEdit,
        {id: 'event-id'},
      );
    });

    it('should retry transient edit-query failures', async () => {
      convexClientMock.client.query
        .mockRejectedValueOnce(new Error('Function execution timed out'))
        .mockResolvedValue(mockEvents[0]);

      await expect(service.getOneForEdit('event-id')).resolves.toBe(
        mockEvents[0],
      );
      expect(convexClientMock.client.query).toHaveBeenCalledTimes(2);
    });

    it('should not retry not-found edit-query failures', async () => {
      convexClientMock.client.query.mockRejectedValue(
        new Error('Event not found'),
      );

      await expect(service.getOneForEdit('event-id')).rejects.toThrow(
        'Event not found',
      );
      expect(convexClientMock.client.query).toHaveBeenCalledTimes(1);
    });
  });

  describe('delete', () => {
    it('should call remove mutation', async () => {
      await service.delete('1');
      expect(convexClientMock.mutation).toHaveBeenCalledWith(
        api.events.management.remove,
        {id: '1'},
      );
    });
  });

  describe('createWithPoster', () => {
    it('should include organizerId when provided', async () => {
      convexClientMock.mutation.mockResolvedValue('new-event-id');

      const eventData = {
        title: 'Test Event',
        date: '2024-01-01',
        ticketTiers: [
          {
            name: 'Regular',
            pricing: {kind: 'fixed' as const, priceCents: 1000},
          },
        ],
        totalTickets: 50,
        status: 'published' as const,
        visibility: 'public' as const,
        organizerId: 'org-id' as Id<'organizers'>,
      };

      await service.createWithPoster(eventData);

      expect(convexClientMock.mutation).toHaveBeenCalledWith(
        api.events.management.create,
        expect.objectContaining({
          organizerId: 'org-id',
        }),
      );
    });
  });

  describe('updateWithPoster', () => {
    it('sends organizerId and returns the updated event', async () => {
      const eventData = {
        title: 'Updated Event',
        organizerId: 'org-id' as Id<'organizers'>,
      };

      const updated = {_id: 'event-id', ticketTiers: []};
      convexClientMock.mutation.mockResolvedValueOnce(updated);

      await expect(
        service.updateWithPoster({
          id: 'event-id' as Id<'events'>,
          ...eventData,
        }),
      ).resolves.toBe(updated);

      expect(convexClientMock.mutation).toHaveBeenCalledWith(
        api.events.management.update,
        expect.objectContaining({
          id: 'event-id',
          organizerId: 'org-id',
        }),
      );
    });
  });

  describe('poster upload', () => {
    const event = {id: 'event-id' as Id<'events'>, title: 'Updated Event'};
    const posterFile = new File(['image-bytes'], 'poster.png');

    it('uploads the poster, then saves the event with it', async () => {
      imageUploads.upload.mockResolvedValue({storageId: 'storage-1', url: ''});

      await service.updateWithPoster(event, posterFile);

      expect(convexClientMock.mutation).toHaveBeenCalledWith(
        api.events.management.update,
        {...event, poster: 'storage-1'},
      );
    });

    it('does not save the event when the poster upload fails', async () => {
      imageUploads.upload.mockRejectedValue(new Error('upload failed'));

      await expect(service.updateWithPoster(event, posterFile)).rejects.toThrow(
        'upload failed',
      );

      expect(convexClientMock.mutation).not.toHaveBeenCalled();
    });
  });
});
