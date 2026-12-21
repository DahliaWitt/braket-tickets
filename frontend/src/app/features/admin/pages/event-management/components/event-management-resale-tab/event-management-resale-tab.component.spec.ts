import '../../../../../../../test-setup';
import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {toast} from 'ngx-sonner';
import {logger} from '@/utils/logger';
import {AdminEventsService} from '@/features/admin/services/admin-events.service';
import {ResaleService} from '@/features/tickets/services/resale.service';
import {BraAlertDialogService} from '@ui/components/composites/alert-dialog/alert-dialog.service';
import {type ResaleListing} from '@/features/admin/models/event-management.model';
import {EventManagementResaleTabComponent} from './event-management-resale-tab.component';

describe('EventManagementResaleTabComponent', () => {
  let fixture: ComponentFixture<EventManagementResaleTabComponent>;
  let component: EventManagementResaleTabComponent;
  let adminEventsServiceMock: {
    updateResaleSettings: ReturnType<typeof vi.fn>;
  };
  let resaleServiceMock: {
    cancelResaleListing: ReturnType<typeof vi.fn>;
  };
  let alertDialogMock: {
    confirm: ReturnType<typeof vi.fn>;
  };
  /** Result of the most recent auto-confirmed zOnOk (a promise for async work). */
  let lastConfirmRun: unknown;

  const mockListing = {
    _id: 'listing-1',
    _creationTime: 1700000000000,
    ticketId: 'ticket-1',
    eventId: 'event-1',
    sellerId: 'user-1',
    sellerName: 'Jane Doe',
    sellerEmail: 'jane@example.com',
    status: 'listed',
  } as unknown as ResaleListing;

  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.spyOn(toast, 'success').mockImplementation(() => '');
    vi.spyOn(toast, 'error').mockImplementation(() => '');
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    adminEventsServiceMock = {
      updateResaleSettings: vi.fn().mockResolvedValue(undefined),
    };
    resaleServiceMock = {
      cancelResaleListing: vi.fn().mockResolvedValue(undefined),
    };
    lastConfirmRun = undefined;
    alertDialogMock = {
      // Default: auto-confirm and record zOnOk's returned promise so tests
      // can await the confirmed work deterministically.
      confirm: vi.fn((config: {zOnOk?: () => unknown}): void => {
        lastConfirmRun = config.zOnOk?.();
      }),
    };

    await TestBed.configureTestingModule({
      imports: [EventManagementResaleTabComponent],
      providers: [
        {provide: AdminEventsService, useValue: adminEventsServiceMock},
        {provide: ResaleService, useValue: resaleServiceMock},
        {provide: BraAlertDialogService, useValue: alertDialogMock},
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(EventManagementResaleTabComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('eventId', 'event-1');
    fixture.componentRef.setInput('resaleListings', [mockListing]);
    await fixture.whenStable();
  });

  it('locks the fee for listed and pending tickets only', () => {
    expect(component.feeLocked()).toBe(true);
    fixture.componentRef.setInput('resaleListings', [
      {...mockListing, status: 'pending'},
    ]);
    expect(component.feeLocked()).toBe(true);
    fixture.componentRef.setInput('resaleListings', [
      {...mockListing, status: 'completed'},
    ]);
    expect(component.feeLocked()).toBe(false);
  });

  it('stops new listings without cancelling the queue', async () => {
    fixture.componentRef.setInput('resaleEnabled', true);
    await component.toggleResaleEnabled();
    expect(adminEventsServiceMock.updateResaleSettings).toHaveBeenCalledWith(
      'event-1',
      {resaleEnabled: false},
    );
    expect(alertDialogMock.confirm).not.toHaveBeenCalled();
  });

  it('confirms the affected count and protects active checkouts', async () => {
    const pending = {...mockListing, status: 'pending' as const};
    fixture.componentRef.setInput('resaleListings', [mockListing, pending]);
    component.adminCancelListing(pending);
    expect(alertDialogMock.confirm).not.toHaveBeenCalled();
    component.confirmCancelQueue();
    await lastConfirmRun;
    expect(alertDialogMock.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        zTitle: 'Cancel 2 resale listings?',
        zOkDestructive: true,
      }),
    );
    expect(adminEventsServiceMock.updateResaleSettings).toHaveBeenCalledWith(
      'event-1',
      {resaleEnabled: false, cancelResaleQueueSize: 2},
    );
  });

  it('confirms before cancelling a listing, naming the seller', () => {
    component.adminCancelListing(mockListing);

    expect(alertDialogMock.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        zTitle: 'cancel resale listing',
        zOkDestructive: true,
        zMaskClosable: false,
      }),
    );
    const config = alertDialogMock.confirm.mock.calls[0][0] as {
      zDescription?: string;
    };
    expect(config.zDescription).toContain('Jane Doe');
  });

  it('cancels the listing and toasts on confirm', async () => {
    const dataChangedSpy = vi.fn();
    component.dataChanged.subscribe(dataChangedSpy);

    component.adminCancelListing(mockListing);
    await lastConfirmRun;

    expect(resaleServiceMock.cancelResaleListing).toHaveBeenCalledWith(
      'listing-1',
    );
    expect(toast.success).toHaveBeenCalledWith('resale listing cancelled');
    expect(dataChangedSpy).toHaveBeenCalledTimes(1);
  });

  it('toasts the extracted error and resets in-flight state when cancellation fails', async () => {
    const dataChangedSpy = vi.fn();
    component.dataChanged.subscribe(dataChangedSpy);
    resaleServiceMock.cancelResaleListing.mockRejectedValueOnce(
      new Error('boom'),
    );

    component.adminCancelListing(mockListing);
    await lastConfirmRun;

    // extractErrorMessage(new Error('boom')) → 'boom'
    expect(toast.error).toHaveBeenCalledWith('boom');
    expect(toast.success).not.toHaveBeenCalled();
    expect(dataChangedSpy).not.toHaveBeenCalled();
    expect(component.isCancellingListing()).toBeNull();
  });

  it('does not cancel when the confirmation is declined', async () => {
    alertDialogMock.confirm.mockImplementation(() => undefined);

    component.adminCancelListing(mockListing);
    await fixture.whenStable();

    expect(alertDialogMock.confirm).toHaveBeenCalled();
    expect(resaleServiceMock.cancelResaleListing).not.toHaveBeenCalled();
  });

  it('ignores a second cancel while one is in flight', async () => {
    let resolveCancel!: () => void;
    const pendingCancel = new Promise<void>((resolve) => {
      resolveCancel = resolve;
    });
    resaleServiceMock.cancelResaleListing.mockReturnValue(pendingCancel);

    component.adminCancelListing(mockListing);
    // First confirm ran zOnOk synchronously → cancellation is in flight.
    component.adminCancelListing(mockListing);

    expect(alertDialogMock.confirm).toHaveBeenCalledTimes(1);
    expect(resaleServiceMock.cancelResaleListing).toHaveBeenCalledTimes(1);

    resolveCancel();
    await lastConfirmRun;
    expect(component.isCancellingListing()).toBeNull();
  });
});
