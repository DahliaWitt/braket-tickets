import '../../../../../../../test-setup';
import {TestBed} from '@angular/core/testing';
import {ErrorHandler, provideZonelessChangeDetection} from '@angular/core';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {describe, expect, it, vi} from 'vitest';
import {AdminEventsService} from '@/features/admin/services/admin-events.service';
import {BraDialogService} from '@ui/components/composites/dialog/dialog.service';
import {BraAlertDialogService} from '@ui/components/composites/alert-dialog/alert-dialog.service';
import {BrowserPlatformService} from '@/core/services/browser-platform.service';
import {provideFailingDeferBlockLoads} from '@/testing/defer-load-failure';
import {DEFER_LOAD_FAILURE_MESSAGE} from '@/core/error-handling/defer-load-failure';
import {EventManagementGuestsTabComponent} from './event-management-guests-tab.component';
import {EventManagementGuestsTabHarness} from './event-management-guests-tab.component.harness';

const {captureSentryMessage} = vi.hoisted(() => ({
  captureSentryMessage: vi.fn().mockResolvedValue(true),
}));
vi.mock('@/core/services/sentry-loader', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  captureSentryMessage,
}));

// Lives apart from the main spec: Angular caches @defer load state per
// component type, so a failed importer load would leak into the import tests.

describe('EventManagementGuestsTabComponent when the importer chunk fails to load', () => {
  it('shows a refresh hint in the import panel, reports it to Sentry, and raises no NG0750', async () => {
    const handleError = vi.fn();
    await TestBed.configureTestingModule({
      imports: [EventManagementGuestsTabComponent],
      providers: [
        provideZonelessChangeDetection(),
        provideFailingDeferBlockLoads(),
        {provide: ErrorHandler, useValue: {handleError}},
        {provide: AdminEventsService, useValue: {}},
        {provide: BraDialogService, useValue: {create: vi.fn()}},
        {provide: BraAlertDialogService, useValue: {confirm: vi.fn()}},
        {provide: BrowserPlatformService, useValue: {downloadBlob: vi.fn()}},
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(EventManagementGuestsTabComponent);
    fixture.componentRef.setInput('eventId', 'event-1');
    fixture.componentRef.setInput('guests', []);
    fixture.componentRef.setInput('isLoading', false);
    await fixture.whenStable();
    const harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      EventManagementGuestsTabHarness,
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
      {level: 'warning', tags: {defer_block: 'guest-importer'}},
      expect.anything(),
    );
  });
});
