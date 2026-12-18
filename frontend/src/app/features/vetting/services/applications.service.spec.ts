import {TestBed} from '@angular/core/testing';
import {ApplicationsService} from '@/features/vetting/services/applications.service';
import {CONVEX} from 'convex-angular';
import {api} from '@convex/_generated/api';
import {type Id} from '@convex/_generated/dataModel';
import {describe, it, expect, beforeEach} from 'vitest';
import {
  createMockConvexClient,
  type MockConvexClient,
} from '../../../../testing/mock-types';

describe('ApplicationsService', () => {
  let service: ApplicationsService;
  let convexClientMock: MockConvexClient;

  beforeEach(() => {
    convexClientMock = createMockConvexClient();

    TestBed.configureTestingModule({
      providers: [
        ApplicationsService,
        {provide: CONVEX, useValue: convexClientMock},
      ],
    });
    service = TestBed.inject(ApplicationsService);
  });

  describe('reject', () => {
    it('should call review mutation with denyReason when provided', async () => {
      await service.reject(
        'app1' as Id<'applications'>,
        'processor1' as Id<'users'>,
        'Missing required details',
      );

      expect(convexClientMock.mutation).toHaveBeenCalledWith(
        api.communities.applications.review,
        {
          applicationId: 'app1',
          status: 'rejected',
          denyReason: 'Missing required details',
        },
      );
    });

    it('should call review mutation without denyReason when omitted', async () => {
      await service.reject(
        'app1' as Id<'applications'>,
        'processor1' as Id<'users'>,
      );

      expect(convexClientMock.mutation).toHaveBeenCalledWith(
        api.communities.applications.review,
        {
          applicationId: 'app1',
          status: 'rejected',
        },
      );
    });
  });
});
