import '../../../../../../../test-setup';
import {TestBed} from '@angular/core/testing';
import {ErrorHandler, provideZonelessChangeDetection} from '@angular/core';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {describe, expect, it, vi} from 'vitest';
import {CONVEX} from 'convex-angular';
import {AdminEventsService} from '@/features/admin/services/admin-events.service';
import {BraDialogService} from '@ui/components/composites/dialog/dialog.service';
import {createMockConvexClient} from '@/testing/mock-types';
import {provideFailingDeferBlockLoads} from '@/testing/defer-load-failure';
import {DEFER_LOAD_FAILURE_MESSAGE} from '@/core/error-handling/defer-load-failure';
import {EventManagementBuyersTabComponent} from './event-management-buyers-tab.component';
import {EventManagementBuyersTabHarness} from './event-management-buyers-tab.component.harness';

const {captureSentryMessage} = vi.hoisted(() => ({
  captureSentryMessage: vi.fn().mockResolvedValue(true),
}));
vi.mock('@/core/services/sentry-loader', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  captureSentryMessage,
}));

// Lives apart from the main spec: Angular caches @defer load state per
// component type, so a failed importer load would leak into the import tests.

describe('EventManagementBuyersTabComponent when the importer chunk fails to load', () => {
  it('shows a refresh hint in the import panel, reports it to Sentry, and raises no NG0750', async () => {
    const handleError = vi.fn();
    const convexMock = createMockConvexClient();
    const onUpdate = vi.fn(
      (_query: unknown, _args: unknown, onData: (v: unknown) => void) => {
        onData({recipientCount: 0, missingOrganizer: false});
        return () => undefined;
      },
    );
    convexMock.onUpdate = onUpdate;
    convexMock.client.onUpdate = onUpdate;

    await TestBed.configureTestingModule({
      imports: [EventManagementBuyersTabComponent],
      providers: [
        provideZonelessChangeDetection(),
        provideFailingDeferBlockLoads(),
        {provide: ErrorHandler, useValue: {handleError}},
        {provide: CONVEX, useValue: convexMock},
        {provide: AdminEventsService, useValue: {}},
        {provide: BraDialogService, useValue: {create: vi.fn()}},
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(EventManagementBuyersTabComponent);
    fixture.componentRef.setInput('eventId', 'event-1');
    fixture.componentRef.setInput('communityId', 'community-1');
    fixture.componentRef.setInput('eventTitle', 'Warehouse Night');
    fixture.componentRef.setInput('eventDate', '2026-07-06T20:00:00.000Z');
    fixture.componentRef.setInput('purchases', []);
    fixture.componentRef.setInput('guests', []);
    fixture.componentRef.setInput('importedEntries', []);
    await fixture.whenStable();
    const harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      EventManagementBuyersTabHarness,
    );

    await harness.clickImportButton();
    await fixture.whenStable();

    expect(await harness.isImportPanelOpen()).toBe(true);
    expect(await harness.getImportLoadErrorText()).toBe(
      'importer failed to load — refresh to try again',
    );
    expect(await harness.getImportSurfaceHarness()).toBeNull();
    expect(handleError).not.toHaveBeenCalled();
    expect(captureSentryMessage).toHaveBeenCalledWith(
      DEFER_LOAD_FAILURE_MESSAGE,
      {level: 'warning', tags: {defer_block: 'buyer-importer'}},
      expect.anything(),
    );
  });
});
