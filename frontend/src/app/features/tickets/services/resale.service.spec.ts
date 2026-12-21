import {TestBed} from '@angular/core/testing';
import {ResaleService} from '@/features/tickets/services/resale.service';
import {CONVEX} from 'convex-angular';
import {vi, describe, it, expect, beforeEach} from 'vitest';

import {
  createMockConvexClient,
  type MockConvexClient,
} from '../../../../testing/mock-types';

describe('ResaleService', () => {
  let service: ResaleService;

  let convexMock: MockConvexClient;

  beforeEach(() => {
    convexMock = createMockConvexClient();

    TestBed.configureTestingModule({
      providers: [ResaleService, {provide: CONVEX, useValue: convexMock}],
    });

    service = TestBed.inject(ResaleService);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  describe('listTicketForResale', () => {
    it('logs and rethrows mutation failures', async () => {
      const error = new Error('resale failed');
      const consoleSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      convexMock.mutation.mockRejectedValue(error);

      await expect(service.listTicketForResale('ticket-1', 0)).rejects.toThrow(
        'resale failed',
      );

      expect(consoleSpy).toHaveBeenCalledWith(
        '%c[ERROR]%c [ResaleService] Failed to list ticket for resale',
        'color: #ff4444; font-weight: bold',
        'color: inherit',
        expect.any(Error),
      );

      consoleSpy.mockRestore();
    });
  });
});
