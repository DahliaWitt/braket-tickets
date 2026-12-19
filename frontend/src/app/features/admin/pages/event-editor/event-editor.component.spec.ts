import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {signal, type WritableSignal} from '@angular/core';
import {By} from '@angular/platform-browser';
import {Router, ActivatedRoute, convertToParamMap} from '@angular/router';

import {EventEditorComponent} from './event-editor.component';
import {EventEditorHarness} from './event-editor.component.harness';
import {BraDatePickerComponent} from '@/ui/components/composites/date-picker/date-picker.component';
import {EventPosterUploaderComponent} from '@/features/admin/components/event-poster-uploader/event-poster-uploader.component';
import {AuthService} from '@/core/services/auth.service';
import {EventsService} from '@/features/admin/services/events.service';
import {CommunityContextService} from '@/features/admin/services/community-context.service';
import {CommunitiesService} from '@/core/services/communities.service';
import {BraAlertDialogService} from '@ui/components/composites/alert-dialog/alert-dialog.service';
import {CONVEX} from 'convex-angular';
import {ConvexError} from 'convex/values';
import {toast} from 'ngx-sonner';
import {
  vi,
  describe,
  it,
  expect,
  beforeEach,
  beforeAll,
  afterAll,
} from 'vitest';
import {waitForHarnessCondition} from '@/testing/harness-wait';
import {createMockConvexClient} from '@/testing/mock-types';
import {type EditableEvent} from '@/core/models/event.types';
import {type Id} from '@convex/_generated/dataModel';
import {MAX_EVENT_TITLE_LENGTH} from '@shared/constants';
import {CLASSIC_TICKET_TIER_PRESET} from '@shared/domain/ticket-tier';
import {getTodayInEventTimeZone} from '@/utils/event-date-format';
import {combineLocalEventDateTime} from '@/features/admin/utils/event-date.utils';

/** Minimal Convex client mock that satisfies injectConvexQuery + injectConvexMutation. */
function makeConvexClientMock(
  onUpdateImpl?: (
    queryFn: unknown,
    args: unknown,
    onData: (v: unknown) => void,
    onError: (e: Error) => void,
  ) => () => void,
) {
  const convexMock = createMockConvexClient();
  const onUpdate = vi.fn(
    (
      queryFn: unknown,
      args: unknown,
      onData: (v: unknown) => void,
      onError: (e: Error) => void,
    ) => {
      if (onUpdateImpl) {
        return onUpdateImpl(queryFn, args, onData, onError);
      }
      // Default: immediately resolve with empty recipient count
      onData({count: 0, cappedAt500: false});
      return () => undefined;
    },
  );

  convexMock.onUpdate = onUpdate;
  convexMock.client.onUpdate = onUpdate;
  convexMock.mutation = vi.fn().mockResolvedValue(undefined);
  convexMock.action = vi.fn().mockResolvedValue(undefined);
  return convexMock;
}

type MockAuthService = Pick<AuthService, 'currentUser' | 'userRole'>;
interface MockCommunityContextService {
  selectedCommunityId: WritableSignal<string>;
  selectedCommunityName: WritableSignal<string>;
  isLoaded: WritableSignal<boolean>;
  communities: WritableSignal<string[]>;
  selectCommunity: ReturnType<typeof vi.fn>;
  setResolvedNames: ReturnType<typeof vi.fn>;
}
interface MockEventsService {
  getOne: ReturnType<typeof vi.fn>;
  getOneForEdit: ReturnType<typeof vi.fn>;
  updateWithPoster: ReturnType<typeof vi.fn>;
  createWithPoster: ReturnType<typeof vi.fn>;
  getPosterUrl: ReturnType<typeof vi.fn>;
}
interface MockCommunitiesService {
  list: ReturnType<typeof vi.fn>;
  getAdminBySlugOrId: ReturnType<typeof vi.fn>;
}
interface MockRouter {
  navigate: ReturnType<typeof vi.fn>;
}
type MockActivatedRoute = Pick<ActivatedRoute, 'snapshot'>;

function getStartOfToday(): Date {
  return getTodayInEventTimeZone();
}

function getFutureDate(daysAhead = 30): Date {
  const future = getStartOfToday();
  future.setDate(future.getDate() + daysAhead);
  return future;
}

/**
 * An invalid form keeps its save buttons enabled: pressing one saves nothing
 * and says what is wrong.
 */
async function expectSaveBlocked(
  harness: EventEditorHarness,
  events: Pick<MockEventsService, 'createWithPoster' | 'updateWithPoster'>,
  message = 'Fix the highlighted fields before saving.',
): Promise<void> {
  const writesBefore =
    events.createWithPoster.mock.calls.length +
    events.updateWithPoster.mock.calls.length;
  expect(await harness.isSaveButtonDisabled()).toBe(false);
  await harness.clickSaveDraft();
  expect(await harness.getSubmitErrorText()).toBe(message);
  expect(
    events.createWithPoster.mock.calls.length +
      events.updateWithPoster.mock.calls.length,
  ).toBe(writesBefore);
}

// jsdom has no scrollIntoView; the editor scrolls a tier row into view when
// it opens one for the organizer.
const scrollIntoView = vi.fn();
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    writable: true,
    value: scrollIntoView,
  });
});
afterAll(() => {
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});
beforeEach(() => scrollIntoView.mockClear());

describe('EventEditorComponent', () => {
  let fixture: ComponentFixture<EventEditorComponent>;
  let component: EventEditorComponent;
  let harness: EventEditorHarness;
  let authServiceMock: MockAuthService;
  let eventsServiceMock: MockEventsService;
  let communitiesServiceMock: MockCommunitiesService;
  let communityContextMock: MockCommunityContextService;
  let routerMock: MockRouter;
  let activatedRouteMock: MockActivatedRoute;
  let toastSuccessSpy: ReturnType<typeof vi.spyOn>;
  let toastErrorSpy: ReturnType<typeof vi.spyOn>;

  const mockEvent: EditableEvent = {
    _id: 'evt123' as Id<'events'>,
    _creationTime: Date.now(),
    title: 'Test Event',
    date: '2026-06-05T06:30:00.000Z',
    location: 'Test Location',
    description: 'Test Description',
    ticketTiers: [
      {
        id: 'regular',
        name: 'Regular',
        pricing: {kind: 'fixed', priceCents: 2000},
      },
      {
        id: 'supporter',
        name: 'Supporter',
        description: 'Pay more to support the event.',
        pricing: {kind: 'range', minCents: 2500},
      },
    ],
    ticketTierStats: {
      regular: {soldCount: 86, canRemove: false},
      supporter: {soldCount: 0, canRemove: true},
    },
    totalTickets: 100,
    poster: 'poster.jpg',
    posterUrl: null,
    organizerId: 'org1' as Id<'organizers'>,
    organizerPaymentReady: true,
    isPlatformOrganizer: false,
    visibility: 'private',
    status: 'draft',
  };

  beforeEach(async () => {
    toastSuccessSpy = vi.spyOn(toast, 'success').mockImplementation(() => '');
    toastErrorSpy = vi.spyOn(toast, 'error').mockImplementation(() => '');

    authServiceMock = {
      currentUser: signal(null),
      userRole: signal('user'),
    };

    eventsServiceMock = {
      getOne: vi.fn().mockResolvedValue(mockEvent),
      getOneForEdit: vi.fn().mockResolvedValue(mockEvent),
      updateWithPoster: vi.fn().mockResolvedValue(mockEvent),
      createWithPoster: vi.fn(),
      getPosterUrl: vi.fn().mockReturnValue('mock-url'),
    };

    communitiesServiceMock = {
      list: vi.fn().mockResolvedValue([
        {_id: 'org1', name: 'Community 1', email: 'org1@example.com'},
        {_id: 'org2', name: 'Community 2', email: 'org2@example.com'},
      ]),
      getAdminBySlugOrId: vi.fn().mockResolvedValue({
        _id: 'org1',
        name: 'Community 1',
        email: 'org1@example.com',
      }),
    };

    communityContextMock = {
      selectedCommunityId: signal('org1'),
      selectedCommunityName: signal('Community 1'),
      isLoaded: signal(true),
      communities: signal(['org1', 'org2']),
      selectCommunity: vi.fn((id: string) =>
        communityContextMock.selectedCommunityId.set(id),
      ),
      setResolvedNames: vi.fn(),
    };

    routerMock = {
      navigate: vi.fn(),
    };

    activatedRouteMock = {
      snapshot: {
        paramMap: {
          get: () => null,
          getAll: () => [],
          has: () => false,
          keys: [],
        },
        queryParamMap: convertToParamMap({community: 'lot-45'}),
      },
    } as unknown as MockActivatedRoute;

    await TestBed.configureTestingModule({
      imports: [EventEditorComponent],
      providers: [
        {provide: AuthService, useValue: authServiceMock},
        {provide: EventsService, useValue: eventsServiceMock},
        {
          provide: CommunityContextService,
          useValue: communityContextMock as unknown as CommunityContextService,
        },
        {provide: CommunitiesService, useValue: communitiesServiceMock},
        {provide: Router, useValue: routerMock},
        {provide: ActivatedRoute, useValue: activatedRouteMock},
        {provide: CONVEX, useValue: makeConvexClientMock()},
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(EventEditorComponent);
    component = fixture.componentInstance;

    // Set Input for Edit Mode
    fixture.componentRef.setInput('id', 'evt123');

    harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      EventEditorHarness,
    );

    // Initial data loading happens via the route-keyed resource
    await fixture.whenStable();

    // Ensure loading is finished to avoid flakiness
    expect(component.isLoading()).toBe(false);

    await fixture.whenStable();
  });

  it('preserves community query params for events-list navigation', () => {
    expect(component.eventsListQueryParams()).toEqual({community: 'lot-45'});
  });

  it('should load event data into form', async () => {
    // Verify Form Model (Signal Forms)
    expect(component.eventModel().title).toBe('Test Event');
    expect(component.eventModel().date?.getFullYear()).toBe(2026);
    expect(component.eventModel().date?.getMonth()).toBe(5);
    expect(component.eventModel().date?.getDate()).toBe(4);
    expect(component.eventModel().time).toBe('23:30');

    expect(component.isFormValid()).toBe(true);
    expect(eventsServiceMock.getOneForEdit).toHaveBeenCalledWith('evt123');
  });

  it(`should block save when title exceeds ${MAX_EVENT_TITLE_LENGTH} characters`, async () => {
    const longTitle = 'A'.repeat(MAX_EVENT_TITLE_LENGTH + 1);
    component.eventModel.update((m) => ({...m, title: longTitle}));
    await fixture.whenStable();

    expect(
      component.eventForm
        .title()
        .errors()
        .some((e) => e.kind === 'maxLength'),
    ).toBe(true);
    expect(component.isFormValid()).toBe(false);
    await expectSaveBlocked(harness, eventsServiceMock);
  });

  it(`should keep the form valid when title is exactly ${MAX_EVENT_TITLE_LENGTH} characters`, async () => {
    const exactTitle = 'A'.repeat(MAX_EVENT_TITLE_LENGTH);
    component.eventModel.update((m) => ({...m, title: exactTitle}));
    await fixture.whenStable();

    expect(
      component.eventForm
        .title()
        .errors()
        .some((e) => e.kind === 'maxLength'),
    ).toBe(false);
    expect(component.isFormValid()).toBe(true);
  });

  it(`should show error message when title exceeds ${MAX_EVENT_TITLE_LENGTH} characters`, async () => {
    const longTitle = 'A'.repeat(MAX_EVENT_TITLE_LENGTH + 1);
    component.eventModel.update((m) => ({...m, title: longTitle}));
    await fixture.whenStable();

    const errorText = await harness.getTitleTooLongErrorText();
    expect(errorText).not.toBeNull();
    expect(errorText).toContain(
      `Title cannot exceed ${MAX_EVENT_TITLE_LENGTH} characters`,
    );
  });

  it(`should not show title-too-long error when title is exactly ${MAX_EVENT_TITLE_LENGTH} characters`, async () => {
    const exactTitle = 'A'.repeat(MAX_EVENT_TITLE_LENGTH);
    component.eventModel.update((m) => ({...m, title: exactTitle}));
    await fixture.whenStable();

    const errorText = await harness.getTitleTooLongErrorText();
    expect(errorText).toBeNull();
  });

  it('should block save when title is whitespace-only', async () => {
    component.eventModel.update((m) => ({...m, title: '   '}));
    await fixture.whenStable();

    expect(
      component.eventForm
        .title()
        .errors()
        .some((e) => e.kind === 'required'),
    ).toBe(true);
    expect(component.isFormValid()).toBe(false);
    await expectSaveBlocked(harness, eventsServiceMock);
  });

  it('should show blank title error message when title is whitespace-only', async () => {
    component.eventModel.update((m) => ({...m, title: '   '}));
    await fixture.whenStable();

    const errorText = await harness.getTitleBlankErrorText();
    expect(errorText).not.toBeNull();
    expect(errorText).toContain('Title is required');
  });

  it('shows the blank title error as soon as a loaded title is cleared, before blur', async () => {
    expect(component.eventModel().title.length).toBeGreaterThan(0);

    component.eventModel.update((m) => ({...m, title: ''}));
    component.eventForm.title().markAsDirty();
    await fixture.whenStable();

    expect(component.eventForm.title().touched()).toBe(false);
    expect(await harness.getTitleBlankErrorText()).toContain(
      'Title is required',
    );
  });

  it('should reject nonexistent event-local times during spring-forward DST', async () => {
    component.eventModel.update((m) => ({
      ...m,
      date: new Date(2027, 2, 14),
      time: '02:30',
    }));
    component.submitted.set(true);
    await fixture.whenStable();

    expect(component.eventForm.time().errors()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({kind: 'invalidEventTime'}),
      ]),
    );
    expect(component.isFormValid()).toBe(false);
    await expectSaveBlocked(harness, eventsServiceMock);
    expect(await harness.getTimeErrorText()).toContain(
      'Choose a valid time for this date',
    );
  });

  it('should require end date and end time together', async () => {
    component.eventModel.update((m) => ({
      ...m,
      date: getFutureDate(31),
      endTime: '06:00',
    }));
    component.submitted.set(true);
    await fixture.whenStable();

    expect(component.eventForm.endTime().errors()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({kind: 'endDateTimePair'}),
      ]),
    );
    await expectSaveBlocked(harness, eventsServiceMock);
    expect(await harness.getEndWindowErrorText()).toContain(
      'Set both end date and time',
    );
  });

  it('describes both end fields with the shared end-window error', async () => {
    component.eventModel.update((m) => ({
      ...m,
      date: getFutureDate(31),
      endTime: '06:00',
    }));
    component.submitted.set(true);
    await fixture.whenStable();

    const endDate = await harness.getEndDatePicker();
    expect(await harness.getEndWindowErrorText()).toBeTruthy();
    expect(await endDate.isAriaInvalid()).toBe(true);
    expect(await endDate.getAriaDescribedBy()).toBe('end-window-error');
    expect(await harness.isEndTimeAriaInvalid()).toBe(true);
    expect(await harness.getEndTimeAriaDescribedBy()).toBe('end-window-error');
  });

  it('should reject an end before the event start', async () => {
    const eventDate = getFutureDate(31);
    component.eventModel.update((m) => ({
      ...m,
      date: eventDate,
      time: '22:00',
      endDate: eventDate,
      endTime: '20:00',
    }));
    component.submitted.set(true);
    await fixture.whenStable();

    expect(component.eventForm.endTime().errors()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({kind: 'endBeforeStart'}),
      ]),
    );
    await expectSaveBlocked(harness, eventsServiceMock);
    expect(await harness.getEndWindowErrorText()).toContain(
      'End date must be after the event start',
    );
  });

  it('should reject an end more than the max duration after the start', async () => {
    component.eventModel.update((m) => ({
      ...m,
      date: getFutureDate(31),
      time: '20:00',
      endDate: getFutureDate(31 + 45), // 45 days > 30-day cap
      endTime: '20:00',
    }));
    component.submitted.set(true);
    await fixture.whenStable();

    expect(component.eventForm.endTime().errors()).toEqual(
      expect.arrayContaining([expect.objectContaining({kind: 'endTooFar'})]),
    );
    await expectSaveBlocked(harness, eventsServiceMock);
    expect(await harness.getEndWindowErrorText()).toContain(
      'within 30 days of the event start',
    );
  });

  it('should submit an overnight end window as an ISO endDate after the start', async () => {
    const eventDate = getFutureDate(31);
    const endDate = getFutureDate(32);
    component.eventModel.update((m) => ({
      ...m,
      date: eventDate,
      time: '22:00',
      endDate,
      endTime: '06:00',
    }));
    await fixture.whenStable();

    await component.onSubmit('published');
    await fixture.whenStable();

    expect(eventsServiceMock.updateWithPoster).toHaveBeenCalledTimes(1);
    const submitted = eventsServiceMock.updateWithPoster.mock.calls[0][0] as {
      date: string;
      endDate: string;
    };
    expect(submitted.endDate).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    expect(new Date(submitted.endDate).getTime()).toBeGreaterThan(
      new Date(submitted.date).getTime(),
    );
  });

  describe('end date clearing', () => {
    function makeEventWithEnd(): EditableEvent {
      return {
        ...mockEvent,
        date: combineLocalEventDateTime(
          getFutureDate(31),
          '22:00',
        ).toISOString(),
        endDate: combineLocalEventDateTime(
          getFutureDate(32),
          '06:00',
        ).toISOString(),
      };
    }

    /** Rebuilds the editor fixture so getOneForEdit mock changes take effect. */
    async function recreateEditor(): Promise<void> {
      fixture = TestBed.createComponent(EventEditorComponent);
      component = fixture.componentInstance;
      fixture.componentRef.setInput('id', 'evt123');
      harness = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        EventEditorHarness,
      );
      await fixture.whenStable();
      expect(component.isLoading()).toBe(false);
      await fixture.whenStable();
    }

    it('shows the clear affordance only on the populated optional end date', async () => {
      eventsServiceMock.getOneForEdit.mockResolvedValue(makeEventWithEnd());
      await recreateEditor();

      const endPicker = await harness.getEndDatePicker();
      const startPicker = await harness.getStartDatePicker();
      expect(await endPicker.hasClearButton()).toBe(true);
      expect(await endPicker.getClearButtonLabel()).toBe('clear end date');
      // The required start date must never expose a clear affordance.
      expect(await startPicker.hasClearButton()).toBe(false);
    });

    it('hides the clear affordance when no end date is set', async () => {
      const endPicker = await harness.getEndDatePicker();
      expect(await endPicker.hasClearButton()).toBe(false);
    });

    it('clears both end date and end time together and marks the form dirty', async () => {
      eventsServiceMock.getOneForEdit.mockResolvedValue(makeEventWithEnd());
      await recreateEditor();

      expect(component.eventModel().endDate).not.toBeNull();
      expect(component.eventModel().endTime).not.toBe('');
      expect(component.isDirty()).toBe(false);

      await harness.clearEndDate();
      await fixture.whenStable();

      expect(component.eventModel().endDate).toBeNull();
      expect(component.eventModel().endTime).toBe('');
      expect(await harness.getEndTimeValue()).toBe('');
      // No dangling half of the pair, so the pair validator must stay quiet.
      expect(await harness.getEndWindowErrorText()).toBeNull();
      expect(component.isDirty()).toBe(true);
      expect(component.isFormValid()).toBe(true);
    });

    it('saves endDate null after clearing via the UI and stays absent after reload', async () => {
      const seeded = makeEventWithEnd();
      eventsServiceMock.getOneForEdit.mockResolvedValue(seeded);
      await recreateEditor();

      await harness.clearEndDate();
      await fixture.whenStable();

      // The update returns the event without an end date.
      eventsServiceMock.updateWithPoster.mockResolvedValueOnce({
        ...seeded,
        endDate: undefined,
      });

      await component.onSubmit('published');
      await fixture.whenStable();

      expect(eventsServiceMock.updateWithPoster).toHaveBeenCalledWith(
        expect.objectContaining({endDate: null}),
        undefined,
        expect.any(Function),
        expect.any(AbortSignal),
      );

      const endPicker = await harness.getEndDatePicker();
      expect(component.eventModel().endDate).toBeNull();
      expect(component.eventModel().endTime).toBe('');
      expect(await endPicker.hasClearButton()).toBe(false);
      expect(component.isDirty()).toBe(false);
    });
  });

  it('should submit null for location, description, and maxTicketsPerUser when cleared in edit mode', async () => {
    component.eventModel.update((m) => ({
      ...m,
      location: '',
      description: '',
      maxTicketsPerUser: '',
    }));
    await fixture.whenStable();

    await component.onSubmit('published');
    await fixture.whenStable();

    expect(eventsServiceMock.updateWithPoster).toHaveBeenCalledWith(
      expect.objectContaining({
        location: null,
        description: null,
        maxTicketsPerUser: null,
      }),
      undefined,
      expect.any(Function),
      expect.any(AbortSignal),
    );
  });

  it('should submit new values (not null) when location is set in edit mode', async () => {
    component.eventModel.update((m) => ({
      ...m,
      location: 'New Venue',
    }));
    await fixture.whenStable();

    await component.onSubmit('published');
    await fixture.whenStable();

    const submitted = eventsServiceMock.updateWithPoster.mock.calls[0][0] as {
      location: string | null;
    };
    expect(submitted.location).toBe('New Venue');
  });

  it('shows a success toast and installs the saved event without reading it again', async () => {
    component.eventModel.update((m) => ({
      ...m,
      title: 'Modified Title',
      date: getFutureDate(31),
    }));
    await fixture.whenStable();

    // Call onSubmit directly — the save button now opens the publish dialog
    await component.onSubmit('published');
    await fixture.whenStable();

    expect(eventsServiceMock.updateWithPoster).toHaveBeenCalled();
    expect(toastSuccessSpy).toHaveBeenCalledWith('Event updated successfully');
    expect(eventsServiceMock.getOneForEdit).toHaveBeenCalledTimes(1);
    expect(await harness.isSaveButtonDisabled()).toBe(false);
  });

  it('prevents numeric input wheel defaults and blurs the focused field', () => {
    const input = document.createElement('input');
    const blurSpy = vi.spyOn(input, 'blur');
    const event = new Event('wheel', {cancelable: true});
    input.addEventListener('wheel', (wheelEvent) =>
      component.preventNumericInputWheel(wheelEvent),
    );

    input.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(blurSpy).toHaveBeenCalled();
  });

  it('tracks posterFile and hasPosterChange when selecting and clearing a file', async () => {
    const mockFile = new File([''], 'test.png', {type: 'image/png'});
    component.onPosterFileChanged(mockFile);
    await fixture.whenStable();
    expect(component.posterFile()).toBe(mockFile);
    expect(component.hasPosterChange()).toBe(true);

    component.onPosterFileChanged(null);
    await fixture.whenStable();
    expect(component.hasPosterChange()).toBe(false);
    expect(component.posterFile()).toBeNull();
  });

  describe('upload abort behavior', () => {
    it('should not show error toast when upload is aborted', async () => {
      const abortError = new DOMException(
        'The operation was aborted.',
        'AbortError',
      );
      eventsServiceMock.updateWithPoster.mockRejectedValueOnce(abortError);

      component.eventModel.update((m) => ({
        ...m,
        title: 'Test Event',
        date: getFutureDate(31),
      }));
      await fixture.whenStable();

      const file = new File(['content'], 'poster.jpg', {type: 'image/jpeg'});
      component.onPosterFileChanged(file);
      await fixture.whenStable();

      await component.onSubmit('draft');
      await fixture.whenStable();

      // Should NOT show error toast for abort
      expect(toastErrorSpy).not.toHaveBeenCalled();
      expect(component.isSubmitting()).toBe(false);
    });

    it('installs the saved event when the poster is cleared after its upload', async () => {
      let resolveUpdate: ((event: EditableEvent) => void) | undefined;
      eventsServiceMock.updateWithPoster.mockReturnValueOnce(
        new Promise<EditableEvent>((resolve) => {
          resolveUpdate = resolve;
        }),
      );
      component.onPosterFileChanged(
        new File(['content'], 'poster.jpg', {type: 'image/jpeg'}),
      );
      await fixture.whenStable();

      const submitPromise = component.onSubmit('draft');
      await vi.waitFor(() => {
        expect(eventsServiceMock.updateWithPoster).toHaveBeenCalledTimes(1);
      });
      component.onPosterFileChanged(null);

      resolveUpdate?.({...mockEvent, title: 'Saved Title'});
      await submitPromise;
      await fixture.whenStable();

      expect(component.event()?.title).toBe('Saved Title');
      expect(component.eventModel().title).toBe('Saved Title');
      expect(component.isDirty()).toBe(false);
    });

    it('should show error toast for non-abort errors', async () => {
      eventsServiceMock.updateWithPoster.mockRejectedValueOnce(
        new Error('Network error'),
      );

      component.eventModel.update((m) => ({
        ...m,
        title: 'Test Event',
        date: getFutureDate(31),
      }));
      await fixture.whenStable();

      const file = new File(['content'], 'poster.jpg', {type: 'image/jpeg'});
      component.onPosterFileChanged(file);
      await fixture.whenStable();

      await component.onSubmit('draft');
      await fixture.whenStable();

      // Should show error toast for non-abort errors
      expect(toastErrorSpy).toHaveBeenCalledWith('Failed to update event');
    });
  });

  it('should allow save when organizerId is empty in edit mode (legacy events)', async () => {
    component.eventModel.update((m) => ({...m, organizerId: ''}));
    await fixture.whenStable();

    // Edit mode: organizerId is optional (some legacy events lack one)
    expect(component.isFormValid()).toBe(true);
  });

  it('should render visibility selector defaulting to private', async () => {
    const selected = await harness.getSelectedVisibility();
    expect(selected).toBe('private');
  });

  it('should update visibility when a radio option is selected', async () => {
    await harness.selectVisibility('public_viewable');
    await fixture.whenStable();
    expect(component.eventModel().visibility).toBe('public_viewable');

    await harness.selectVisibility('public');
    await fixture.whenStable();
    expect(component.eventModel().visibility).toBe('public');

    await harness.selectVisibility('private');
    await fixture.whenStable();
    expect(component.eventModel().visibility).toBe('private');
  });

  it('should include organizerId when updating event', async () => {
    component.eventModel.update((m) => ({
      ...m,
      organizerId: 'org1',
      title: 'Updated Title',
      date: getFutureDate(31),
      time: '23:15',
    }));
    await fixture.whenStable();

    // Call onSubmit directly — the save button now opens the publish dialog
    await component.onSubmit('published');
    await fixture.whenStable();

    const [args, posterFile, onProgress, signal] = eventsServiceMock
      .updateWithPoster.mock.calls[0] as unknown as [
      {
        id: string;
        organizerId: unknown;
        date: string;
      },
      undefined,
      (pct: number) => void,
      AbortSignal,
    ];
    expect(args.id).toBe('evt123');
    expect(args.organizerId).toBeDefined();
    expect(posterFile).toBeUndefined();
    expect(onProgress).toEqual(expect.any(Function));
    expect(signal).toBeInstanceOf(AbortSignal);
    const updateArgs = args as {
      date: string;
    };
    expect(updateArgs.date).toMatch(/T/);
    const savedTimeParts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(updateArgs.date));
    expect(savedTimeParts.find((part) => part.type === 'hour')?.value).toBe(
      '23',
    );
    expect(savedTimeParts.find((part) => part.type === 'minute')?.value).toBe(
      '15',
    );
  });

  it('should show error message when totalTickets is a decimal', async () => {
    component.eventModel.update((m) => ({...m, totalTickets: '1.5'}));
    await fixture.whenStable();

    expect(await harness.getTotalTicketsErrorText()).toBe(
      'Must be a whole number',
    );
  });

  it('should show error message when maxTicketsPerUser is a decimal', async () => {
    component.eventModel.update((m) => ({...m, maxTicketsPerUser: '2.5'}));
    await fixture.whenStable();

    expect(await harness.getMaxTicketsPerUserErrorText()).toBe(
      'Must be a whole number',
    );
  });

  it('should show "Must be at least 1" error when maxTicketsPerUser is 0', async () => {
    component.eventModel.update((m) => ({...m, maxTicketsPerUser: '0'}));
    await fixture.whenStable();

    expect(await harness.getMaxTicketsPerUserErrorText()).toBe(
      'Must be at least 1',
    );
  });

  it('should block save when maxTicketsPerUser is 0', async () => {
    component.eventModel.update((m) => ({
      ...m,
      title: 'New Event',
      date: getFutureDate(30),
      organizerId: 'org1',
      maxTicketsPerUser: '0',
    }));
    await fixture.whenStable();

    await expectSaveBlocked(harness, eventsServiceMock);
  });

  it('should not be dirty after loading event data (edit mode)', () => {
    // The initial resource load seeds pristineModel to match eventModel.
    expect(component.isDirty()).toBe(false);
  });

  it('should reset to create defaults when the route id is cleared', async () => {
    fixture.componentRef.setInput('id', undefined);
    await fixture.whenStable();

    expect(component.isCreateMode()).toBe(true);
    expect(component.event()).toBeNull();
    expect(component.eventModel().title).toBe('');
    expect(component.eventModel().organizerId).toBe('org1');
  });

  it('should preserve unsaved edit-mode changes when community context changes', async () => {
    component.eventModel.update((model) => ({...model, title: 'Unsaved edit'}));
    await fixture.whenStable();

    communityContextMock.selectedCommunityId.set('org2');
    communityContextMock.selectedCommunityName.set('Community 2');
    await fixture.whenStable();

    expect(component.eventModel().title).toBe('Unsaved edit');
    expect(component.isDirty()).toBe(true);
  });

  it('should be dirty after modifying a field in edit mode', () => {
    component.eventModel.update((m) => ({...m, title: 'Changed'}));
    expect(component.isDirty()).toBe(true);
  });

  it('locks editing while a save runs, keeping the poster cancel usable', async () => {
    let resolveUpdate: ((event: EditableEvent) => void) | undefined;
    eventsServiceMock.updateWithPoster.mockReturnValueOnce(
      new Promise<EditableEvent>((resolve) => {
        resolveUpdate = resolve;
      }),
    );
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:poster');
    const uploader = fixture.debugElement.query(
      By.directive(EventPosterUploaderComponent),
    ).componentInstance as EventPosterUploaderComponent;
    uploader.onFileChange({
      target: {
        files: [new File(['content'], 'poster.jpg', {type: 'image/jpeg'})],
      },
    } as unknown as Event);
    await harness.setTitle('Saved Title');

    const submitPromise = component.onSubmit('draft');
    await fixture.whenStable();

    expect(await harness.areDetailsLocked()).toBe(true);
    expect(await harness.areTicketsLocked()).toBe(true);
    expect(await harness.isPosterCancelEnabled()).toBe(true);

    resolveUpdate?.({...mockEvent, title: 'Saved Title'});
    await submitPromise;
    await fixture.whenStable();

    expect(await harness.areDetailsLocked()).toBe(false);
    expect(await harness.areTicketsLocked()).toBe(false);
    expect(component.isDirty()).toBe(false);
  });

  describe('when the editor moves to another event mid-save', () => {
    const otherEvent: EditableEvent = {
      ...mockEvent,
      _id: 'evt456' as Id<'events'>,
      title: 'Other Event',
    };

    it('leaves the new event alone when the update returns', async () => {
      let resolveUpdate: ((event: EditableEvent) => void) | undefined;
      eventsServiceMock.updateWithPoster.mockReturnValueOnce(
        new Promise<EditableEvent>((resolve) => {
          resolveUpdate = resolve;
        }),
      );
      await harness.setTitle('Saved Title');

      const submitPromise = component.onSubmit('draft');
      await vi.waitFor(() => {
        expect(eventsServiceMock.updateWithPoster).toHaveBeenCalledTimes(1);
      });

      eventsServiceMock.getOneForEdit.mockResolvedValue(otherEvent);
      fixture.componentRef.setInput('id', 'evt456');
      await fixture.whenStable();

      resolveUpdate?.(mockEvent);
      await submitPromise;
      await fixture.whenStable();

      expect(eventsServiceMock.getOneForEdit).toHaveBeenLastCalledWith(
        'evt456',
      );
      expect(eventsServiceMock.getOneForEdit).toHaveBeenCalledTimes(2);
      expect(component.event()?._id).toBe('evt456');
      expect(component.eventModel().title).toBe('Other Event');
      expect(component.isDirty()).toBe(false);
    });

    it('does not apply a save error to the event now shown', async () => {
      let rejectUpdate: ((error: unknown) => void) | undefined;
      eventsServiceMock.updateWithPoster.mockReturnValueOnce(
        new Promise<EditableEvent>((_, reject) => {
          rejectUpdate = reject;
        }),
      );
      await (await (await harness.getTicketTiersEditor()).getTier(1)).remove();

      const submitPromise = component.onSubmit('draft');
      await vi.waitFor(() => {
        expect(eventsServiceMock.updateWithPoster).toHaveBeenCalledTimes(1);
      });

      eventsServiceMock.getOneForEdit.mockResolvedValue(otherEvent);
      fixture.componentRef.setInput('id', 'evt456');
      await fixture.whenStable();
      await harness.openSection('details');

      const message = 'The "Supporter" tier cannot be removed.';
      rejectUpdate?.(
        new ConvexError({
          code: 'INVALID_INPUT',
          message,
          field: 'ticketTiers',
          tierIndex: 0,
          reason: 'tier_in_use',
          tierIds: ['supporter'],
        }),
      );
      await submitPromise;
      await fixture.whenStable();

      expect(toastErrorSpy).toHaveBeenCalledWith(message);
      expect(await harness.getSubmitErrorText()).toBeNull();
      expect(await harness.getOpenSection()).toBe('details');
      expect(component.isDirty()).toBe(false);
    });
  });

  it('should detect date changes as dirty', () => {
    component.eventModel.update((m) => ({...m, date: getFutureDate(60)}));
    expect(component.isDirty()).toBe(true);
  });

  describe('reload and tab close', () => {
    function dispatchBeforeUnload(): Event {
      const event = new Event('beforeunload', {cancelable: true});
      window.dispatchEvent(event);
      return event;
    }

    it('asks the browser to confirm while there are unsaved edits', async () => {
      await harness.setTitle('Renamed Event');
      expect(dispatchBeforeUnload().defaultPrevented).toBe(true);
    });

    it('lets the page go when nothing changed', () => {
      expect(dispatchBeforeUnload().defaultPrevented).toBe(false);
    });

    it('lets the page go right after a save', async () => {
      await harness.setTitle('Renamed Event');
      await component.onSubmit('draft');
      await fixture.whenStable();
      expect(dispatchBeforeUnload().defaultPrevented).toBe(false);
    });
  });

  it('should detect visibility changes as dirty', () => {
    component.eventModel.update((m) => ({...m, visibility: 'public' as const}));
    expect(component.isDirty()).toBe(true);
  });

  describe('ticket tiers', () => {
    const lastUpdateArgs = (): Record<string, unknown> =>
      eventsServiceMock.updateWithPoster.mock.calls.at(-1)?.[0] as Record<
        string,
        unknown
      >;

    it('loads the saved tiers in display order', async () => {
      const tiersEditor = await harness.getTicketTiersEditor();
      expect(await tiersEditor.getTierNames()).toEqual([
        'Regular',
        'Supporter',
      ]);

      const regular = await tiersEditor.getTier(0);
      expect(await regular.getPricingKind()).toBe('fixed');
      expect(await regular.getPrice()).toBe('20');

      const supporter = await tiersEditor.getTier(1);
      expect(await supporter.getPricingKind()).toBe('range');
      expect(await supporter.getMinPrice()).toBe('25');
      expect(await supporter.getMaxPrice()).toBe('');
      expect(await supporter.getDescription()).toBe(
        'Pay more to support the event.',
      );
    });

    it('marks the form dirty on a tier edit and clean again when reverted', async () => {
      const regular = await (await harness.getTicketTiersEditor()).getTier(0);

      await regular.setPrice('22');
      expect(component.isDirty()).toBe(true);

      await regular.setPrice('20');
      expect(component.isDirty()).toBe(false);
    });

    it('does not send tiers when they were not changed', async () => {
      await harness.setTitle('Renamed Event');

      await component.onSubmit('draft');
      await fixture.whenStable();

      expect(lastUpdateArgs()).not.toHaveProperty('ticketTiers');
    });

    it('sends the full list with ids for saved tiers and no id for new ones', async () => {
      const tiersEditor = await harness.getTicketTiersEditor();
      await (await tiersEditor.getTier(0)).setName('General');
      await tiersEditor.addTier();
      const door = await tiersEditor.getTier(2);
      await door.setName('Door');
      await door.setPrice('15');
      await door.setLimit('20');

      await component.onSubmit('draft');
      await fixture.whenStable();

      expect(lastUpdateArgs()['ticketTiers']).toEqual([
        {
          id: 'regular',
          name: 'General',
          pricing: {kind: 'fixed', priceCents: 2000},
        },
        {
          id: 'supporter',
          name: 'Supporter',
          description: 'Pay more to support the event.',
          pricing: {kind: 'range', minCents: 2500},
        },
        {name: 'Door', pricing: {kind: 'fixed', priceCents: 1500}, limit: 20},
      ]);
    });

    it('sends tiers in their new order after a move', async () => {
      const tiersEditor = await harness.getTicketTiersEditor();
      await (await tiersEditor.getTier(0)).moveDown();

      expect(await tiersEditor.getTierNames()).toEqual([
        'Supporter',
        'Regular',
      ]);
      expect(component.isDirty()).toBe(true);

      await component.onSubmit('draft');
      await fixture.whenStable();

      const sent = lastUpdateArgs()['ticketTiers'] as {id?: string}[];
      expect(sent.map((tier) => tier.id)).toEqual(['supporter', 'regular']);
    });

    it('shows the backend message and puts the tier back when its removal is refused', async () => {
      const message =
        'The "Supporter" tier has tickets or checkouts in progress and cannot be removed. Stop its sales instead.';
      eventsServiceMock.updateWithPoster.mockRejectedValueOnce(
        new ConvexError({
          code: 'INVALID_INPUT',
          message,
          field: 'ticketTiers',
          reason: 'tier_in_use',
          tierIds: ['supporter'],
        }),
      );

      const tiersEditor = await harness.getTicketTiersEditor();
      await (await tiersEditor.getTier(1)).remove();
      expect(await tiersEditor.getTierNames()).toEqual(['Regular']);

      await component.onSubmit('draft');
      await fixture.whenStable();

      const sent = lastUpdateArgs()['ticketTiers'] as {id?: string}[];
      expect(sent.map((tier) => tier.id)).toEqual(['regular']);
      expect(await harness.getSubmitErrorText()).toBe(message);
      expect(toastErrorSpy).toHaveBeenCalledWith(message);
      expect(
        await (await harness.getTicketTiersEditor()).getTierNames(),
      ).toEqual(['Regular', 'Supporter']);
      expect(component.isDirty()).toBe(false);
    });

    it('puts a refused removal back even when the save started from another section', async () => {
      eventsServiceMock.updateWithPoster.mockRejectedValueOnce(
        new ConvexError({
          code: 'INVALID_INPUT',
          message:
            'The "Supporter" tier has tickets or checkouts in progress and cannot be removed. Stop its sales instead.',
          field: 'ticketTiers',
          reason: 'tier_in_use',
          tierIds: ['supporter'],
        }),
      );
      await (await (await harness.getTicketTiersEditor()).getTier(1)).remove();
      await harness.setTitle('Renamed Event');

      await harness.clickSaveDraft();
      await fixture.whenStable();

      expect(await harness.getOpenSection()).toBe('tickets');
      expect(
        await (await harness.getTicketTiersEditor()).getTierNames(),
      ).toEqual(['Regular', 'Supporter']);
    });

    it('keeps deleted tiers deleted when the save fails for another tier reason', async () => {
      eventsServiceMock.updateWithPoster.mockRejectedValueOnce(
        new ConvexError({
          code: 'INVALID_INPUT',
          message: 'Tier names must be unique',
          field: 'ticketTiers',
          tierIndex: 0,
          tierField: 'name',
        }),
      );
      await (await (await harness.getTicketTiersEditor()).getTier(1)).remove();

      await harness.clickSaveDraft();
      await fixture.whenStable();

      expect(
        await (await harness.getTicketTiersEditor()).getTierNames(),
      ).toEqual(['Regular']);
    });

    it('puts back the tier the server refused to drop and opens it', async () => {
      eventsServiceMock.updateWithPoster.mockRejectedValueOnce(
        new ConvexError({
          code: 'INVALID_INPUT',
          message:
            'The "Supporter" tier has tickets or checkouts in progress and cannot be removed. Stop its sales instead.',
          field: 'ticketTiers',
          reason: 'tier_in_use',
          tierIds: ['supporter'],
        }),
      );
      const tiersEditor = await harness.getTicketTiersEditor();
      await tiersEditor.addTier();
      await (await tiersEditor.getTier(2)).setName('Door');
      await (await tiersEditor.getTier(2)).setPrice('15');
      await (await tiersEditor.getTier(1)).remove();
      expect(await tiersEditor.getTierNames()).toEqual(['Regular', 'Door']);

      await harness.clickSaveDraft();
      await fixture.whenStable();

      const after = await harness.getTicketTiersEditor();
      expect(await after.getTierNames()).toEqual([
        'Regular',
        'Supporter',
        'Door',
      ]);
      expect(await harness.getOpenSection()).toBe('tickets');
      expect(await after.getOpenTierIndex()).toBe(1);
    });

    it('puts back only the tiers the server names', async () => {
      eventsServiceMock.updateWithPoster.mockRejectedValueOnce(
        new ConvexError({
          code: 'INVALID_INPUT',
          message:
            'The "Regular" tier has tickets or checkouts in progress and cannot be removed. Stop its sales instead.',
          field: 'ticketTiers',
          reason: 'tier_in_use',
          tierIds: ['regular'],
        }),
      );
      await (await (await harness.getTicketTiersEditor()).getTier(1)).remove();

      await harness.clickSaveDraft();
      await fixture.whenStable();

      expect(
        await (await harness.getTicketTiersEditor()).getTierNames(),
      ).toEqual(['Regular']);
    });

    it('opens tickets and the named tier when the server rejects a tier', async () => {
      eventsServiceMock.updateWithPoster.mockRejectedValueOnce(
        new ConvexError({
          code: 'INVALID_INPUT',
          message: 'Tier names must be unique',
          field: 'ticketTiers',
          tierIndex: 1,
          tierField: 'name',
        }),
      );
      const tiersEditor = await harness.getTicketTiersEditor();
      await (await tiersEditor.getTier(1)).setName('Backstage');
      await harness.openSection('description');

      await harness.clickSaveDraft();
      await fixture.whenStable();

      expect(await harness.getOpenSection()).toBe('tickets');
      expect(
        await (await harness.getTicketTiersEditor()).getOpenTierIndex(),
      ).toBe(1);
      expect(await harness.getFocusedTierKey()).toBe('supporter');
      expect(scrollIntoView).toHaveBeenCalled();
      expect(await harness.getSubmitErrorText()).toBe(
        'Tier names must be unique',
      );
    });

    it('opens tickets for a tier-list error that names no tier', async () => {
      eventsServiceMock.updateWithPoster.mockRejectedValueOnce(
        new ConvexError({
          code: 'INVALID_INPUT',
          message:
            'The "Regular" tier has tickets or checkouts in progress and cannot be removed. Stop its sales instead.',
          field: 'ticketTiers',
        }),
      );
      await harness.setTitle('Renamed Event');

      await harness.clickSaveDraft();
      await fixture.whenStable();

      expect(await harness.getOpenSection()).toBe('tickets');
      expect(
        await (await harness.getTicketTiersEditor()).getOpenTierIndex(),
      ).toBeNull();
    });

    describe('tier visibility', () => {
      it('round-trips a tier visibility through save and reload', async () => {
        const tiersEditor = await harness.getTicketTiersEditor();
        await (await tiersEditor.getTier(1)).setVisibility('private');
        expect(component.isDirty()).toBe(true);

        const [regular, supporter] = mockEvent.ticketTiers;
        eventsServiceMock.updateWithPoster.mockResolvedValueOnce({
          ...mockEvent,
          ticketTiers: [regular, {...supporter, visibility: 'private'}],
        });
        await component.onSubmit('draft');
        await fixture.whenStable();

        expect(lastUpdateArgs()['ticketTiers']).toEqual([
          {
            id: 'regular',
            name: 'Regular',
            pricing: {kind: 'fixed', priceCents: 2000},
          },
          {
            id: 'supporter',
            name: 'Supporter',
            description: 'Pay more to support the event.',
            pricing: {kind: 'range', minCents: 2500},
            visibility: 'private',
          },
        ]);
        expect(component.isDirty()).toBe(false);
        const reloaded = await harness.getTicketTiersEditor();
        expect(await (await reloaded.getTier(1)).getVisibility()).toBe(
          'private',
        );
        expect(await (await reloaded.getTier(0)).getVisibility()).toBe(
          'public',
        );
      });

      it('is dirty on a visibility change and clean again when reverted', async () => {
        const regular = await (await harness.getTicketTiersEditor()).getTier(0);
        await regular.setVisibility('public_viewable');
        expect(component.isDirty()).toBe(true);
        await regular.setVisibility('public');
        expect(component.isDirty()).toBe(false);
      });

      it("follows the event's unsaved visibility in the tier copy and row marker", async () => {
        const regular = await (await harness.getTicketTiersEditor()).getTier(0);
        await regular.setVisibility('public_viewable');
        expect(await (await regular.form()).getVisibilityContext()).toContain(
          'this event is private',
        );
        await regular.close();
        expect((await regular.getVisibilityMarker())?.active).toBe(false);

        await harness.selectVisibility('public');
        await fixture.whenStable();
        const tiersEditor = await harness.getTicketTiersEditor();
        const reopened = await tiersEditor.getTier(0);
        expect(await reopened.getVisibilityMarker()).toMatchObject({
          text: 'vetted only',
          active: true,
        });
        expect(await (await reopened.form()).getVisibilityContext()).toContain(
          'this event is public',
        );
      });

      it('counts vetted-only tiers in the closed tickets summary', async () => {
        const regular = await (await harness.getTicketTiersEditor()).getTier(0);
        await regular.setVisibility('private');
        expect(await harness.getSectionSummary('tickets')).toBe(
          '2 tiers, 100 tickets total',
        );
        await harness.selectVisibility('public_viewable');
        await fixture.whenStable();
        expect(await harness.getSectionSummary('tickets')).toBe(
          '2 tiers, 1 vetted only, 100 tickets total',
        );
      });

      it('repeats tier warnings under the event visibility, live', async () => {
        const tiersEditor = await harness.getTicketTiersEditor();
        await (await tiersEditor.getTier(0)).setVisibility('public_viewable');
        await (await tiersEditor.getTier(1)).setVisibility('public_viewable');
        expect(await harness.getAccessTierWarnings()).toEqual([]);

        await harness.selectVisibility('public');
        await fixture.whenStable();
        expect(
          (await harness.getAccessTierWarnings()).map((warning) => warning.id),
        ).toEqual(['none-buyable']);

        await harness.selectVisibility('public_viewable');
        await fixture.whenStable();
        expect(await harness.getAccessTierWarnings()).toEqual([]);
      });

      it('words the who-can-buy banner for the current tier mix, never against the warnings', async () => {
        const visibleTo =
          'This event will be visible to everyone, including users who are not logged in.';
        expect(await harness.getVisibilityInfoBannerText()).toBeNull();

        await harness.selectVisibility('public');
        await fixture.whenStable();
        expect(await harness.getVisibilityInfoBannerText()).toBe(
          `${visibleTo} Community vetting will not be required to purchase tickets.`,
        );

        const tiersEditor = await harness.getTicketTiersEditor();
        await (await tiersEditor.getTier(1)).setVisibility('public_viewable');
        expect(await harness.getVisibilityInfoBannerText()).toBe(
          `${visibleTo} Community vetting will not be required to purchase tickets, except for tiers limited to vetted users.`,
        );
        expect(await harness.getAccessTierWarnings()).toEqual([]);

        for (const index of [0, 1]) {
          await (await tiersEditor.getTier(index)).setVisibility('private');
        }
        expect(
          (await harness.getAccessTierWarnings()).map((warning) => warning.id),
        ).toEqual(['all-hidden']);
        expect(await harness.getVisibilityInfoBannerText()).toBe(
          `${visibleTo} Every tier on sale is limited to vetted users, so community vetting will be required to purchase tickets.`,
        );

        await (await tiersEditor.getTier(0)).setVisibility('public_viewable');
        expect(
          (await harness.getAccessTierWarnings()).map((warning) => warning.id),
        ).toEqual(['none-buyable']);
        expect(await harness.getVisibilityInfoBannerText()).toContain(
          'Every tier on sale is limited to vetted users',
        );

        await harness.selectVisibility('public_viewable');
        await fixture.whenStable();
        expect(await harness.getVisibilityInfoBannerText()).toBe(
          `${visibleTo} Community vetting will still be required to purchase tickets.`,
        );
      });

      it('takes the organizer from a tier warning to the picked event visibility', async () => {
        await harness.selectVisibility('public');
        await harness.openSection('tickets');
        const tiersEditor = await harness.getTicketTiersEditor();
        for (const index of [0, 1]) {
          await (await tiersEditor.getTier(index)).setVisibility('private');
        }
        await (await tiersEditor.getTier(1)).close();

        const warnings = await tiersEditor.getVisibilityWarningsHarness();
        expect(await warnings.getAccessLinkLabels()).toEqual([
          '[ go to who can buy ]',
        ]);
        await warnings.goToAccess();
        await fixture.whenStable();

        expect(await harness.getOpenSection()).toBe('access');
        await waitForHarnessCondition(
          async () => (await harness.getFocusedVisibility()) === 'public',
          {description: 'the picked event visibility to take focus'},
        );
        // Already beside the options there, so no button to them.
        expect(
          await (
            await harness.getAccessTierWarningsHarness()
          ).getAccessLinkLabels(),
        ).toEqual([]);
        expect(
          (await harness.getAccessTierWarnings()).map((warning) => warning.id),
        ).toEqual(['all-hidden']);
      });

      it('shows the buyer view for the picked audience, shared with the sheet', async () => {
        const tiersEditor = await harness.getTicketTiersEditor();
        await (await tiersEditor.getTier(1)).setVisibility('private');
        await harness.selectVisibility('public');
        await harness.openSection('tickets');

        const preview = await harness.getBuyerView();
        expect(await preview.getTierNames()).toEqual(['Regular', 'Supporter']);
        await preview.setAudience('not vetted');
        expect(await preview.getTierNames()).toEqual(['Regular']);

        const sheet = await harness.openBuyerViewSheet();
        expect(await sheet.getAudience()).toBe('not vetted');
        expect(await sheet.getTierNames()).toEqual(['Regular']);
      });
    });

    it('opens only tickets when a save that sent no tiers names a tier by index', async () => {
      eventsServiceMock.updateWithPoster.mockRejectedValueOnce(
        new ConvexError({
          code: 'INVALID_INPUT',
          message: 'No tier can reach the minimum checkout amount.',
          field: 'ticketTiers',
          tierIndex: 1,
        }),
      );
      await harness.setTitle('Renamed Event');

      await harness.clickSaveDraft();
      await fixture.whenStable();

      expect(lastUpdateArgs()).not.toHaveProperty('ticketTiers');
      expect(await harness.getOpenSection()).toBe('tickets');
      expect(
        await (await harness.getTicketTiersEditor()).getOpenTierIndex(),
      ).toBeNull();
    });

    it('gives new tiers the ids the save returned', async () => {
      eventsServiceMock.updateWithPoster.mockResolvedValueOnce({
        ...mockEvent,
        ticketTiers: [
          ...mockEvent.ticketTiers,
          {
            id: 'tier_door',
            name: 'Door',
            pricing: {kind: 'fixed', priceCents: 1500},
          },
        ],
        ticketTierStats: {
          ...mockEvent.ticketTierStats,
          tier_door: {soldCount: 0, canRemove: true},
        },
      });
      const tiersEditor = await harness.getTicketTiersEditor();
      await tiersEditor.addTier();
      await (await tiersEditor.getTier(2)).setName('Door');
      await (await tiersEditor.getTier(2)).setPrice('15');

      await component.onSubmit('draft');
      await fixture.whenStable();

      expect(eventsServiceMock.getOneForEdit).toHaveBeenCalledTimes(1);
      expect(component.isDirty()).toBe(false);
      await (await tiersEditor.getTier(2)).setName('Door Sales');
      await component.onSubmit('draft');
      await fixture.whenStable();
      expect((lastUpdateArgs()['ticketTiers'] as unknown[]).at(2)).toEqual({
        id: 'tier_door',
        name: 'Door Sales',
        pricing: {kind: 'fixed', priceCents: 1500},
      });
    });
  });

  describe('sections', () => {
    it('arrives on details in edit mode, with the rest closed', async () => {
      expect(await harness.getOpenSection()).toBe('details');
    });

    it('puts a compact poster uploader in the details section', async () => {
      const poster = await harness.getPosterUploader();
      expect(await poster.isCompact()).toBe(true);
      expect(await harness.getFileName()).toBe('');
      expect(await harness.hasClearFileButton()).toBe(false);
    });

    it('hides the closed details panel, which stays mounted for the poster preview', async () => {
      await harness.openSection('tickets');
      const details = await harness.getSection('details');
      // [hidden] is display:none, so the fields leave the tab order and the
      // accessibility tree while the uploader keeps its picked file.
      expect(await details.isPanelVisible()).toBe(false);
      expect(await details.getPanelText()).toContain('title');

      await harness.openSection('details');
      expect(await details.isPanelVisible()).toBe(true);
    });

    it('summarises each section from the live form values', async () => {
      expect(await harness.getSectionSummary('details')).toMatch(
        /^Test Event, \w{3}, \w{3} \d{1,2}, \d{1,2}:\d{2} [AP]M$/,
      );
      expect(await harness.getSectionSummary('tickets')).toBe(
        '2 tiers, 100 tickets total',
      );
      expect(await harness.getSectionSummary('access')).toBe(
        'private · Community 1',
      );
      expect(await harness.getHeaderCommunityName()).toBe('Community 1');
      expect(await harness.getSectionSummary('description')).toBe('written');

      await harness.setTitle('Renamed');
      await harness.setTotalTickets('150');
      await harness.selectVisibility('public');
      await harness.setDescription('');

      expect(await harness.getSectionSummary('details')).toMatch(/^Renamed, /);
      expect(await harness.getSectionSummary('tickets')).toBe(
        '2 tiers, 150 tickets total',
      );
      expect(await harness.getSectionSummary('access')).toContain('public');
      expect(await harness.getSectionSummary('description')).toBe(
        'not written yet',
      );
    });

    it('marks a closed section that holds a field showing an error', async () => {
      await harness.setTotalTickets('0');
      expect(await harness.getTotalTicketsErrorText()).toBe(
        'Must have at least 1 ticket',
      );
      // Open sections do not repeat the marker; their errors are in view.
      expect(await harness.sectionHasProblem('tickets')).toBe(false);

      await harness.openSection('details');
      expect(await harness.sectionHasProblem('tickets')).toBe(true);
      expect(await (await harness.getSection('tickets')).getMeta()).toBe(
        'needs attention',
      );
      expect(await harness.sectionHasProblem('access')).toBe(false);
      expect(await harness.sectionHasProblem('description')).toBe(false);
    });

    it('marks details for the whitespace-only title once it is closed', async () => {
      await harness.setTitle('   ');
      expect(await harness.getTitleBlankErrorText()).toContain(
        'Title is required',
      );
      await harness.openSection('description');
      expect(await harness.sectionHasProblem('details')).toBe(true);
    });

    it('marks tickets for a tier problem while the tier list is closed', async () => {
      const tier = await (await harness.getTicketTiersEditor()).getTier(0);
      await tier.setPrice('-1');
      await harness.openSection('details');
      expect(await harness.sectionHasProblem('tickets')).toBe(true);
    });

    it('opens the first problem section on a failed save and focuses its first invalid field', async () => {
      await harness.setTitle('   ');
      await harness.openSection('description');

      await harness.clickSaveDraft();
      await fixture.whenStable();

      expect(eventsServiceMock.updateWithPoster).not.toHaveBeenCalled();
      expect(await harness.getOpenSection()).toBe('details');
      expect(await harness.isFocusInSection('details')).toBe(true);
      expect(await harness.getSubmitErrorText()).toBe(
        'Fix the highlighted fields before saving.',
      );
    });

    it('skips sections without problems when revealing one', async () => {
      await harness.setMaxTicketsPerUser('0');
      await harness.openSection('description');

      await harness.clickSave();
      await fixture.whenStable();

      expect(await harness.isPublishDialogVisible()).toBe(false);
      expect(await harness.getOpenSection()).toBe('tickets');
      expect(await harness.isFocusInSection('tickets')).toBe(true);
    });

    it("opens an invalid tier's row on a failed save and focuses its invalid field", async () => {
      const tiersEditor = await harness.getTicketTiersEditor();
      const supporter = await tiersEditor.getTier(1);
      await supporter.setMinPrice('-1');
      await supporter.close();
      await harness.openSection('access');

      await harness.clickSaveDraft();
      await fixture.whenStable();

      expect(eventsServiceMock.updateWithPoster).not.toHaveBeenCalled();
      expect(await harness.getOpenSection()).toBe('tickets');
      expect(
        await (await harness.getTicketTiersEditor()).getOpenTierIndex(),
      ).toBe(1);
      expect(await harness.getFocusedTierKey()).toBe('supporter');
      expect(await harness.isInvalidTierFieldFocused()).toBe(true);
      expect(scrollIntoView).toHaveBeenCalled();
    });

    it('marks every invalid tier after a failed save, not just the first', async () => {
      const tiersEditor = await harness.getTicketTiersEditor();
      await (await tiersEditor.getTier(0)).setName('Door (removed)');
      await (await tiersEditor.getTier(0)).close();
      await (await tiersEditor.getTier(1)).setMinPrice('-1');
      await (await tiersEditor.getTier(1)).close();

      await harness.clickSaveDraft();
      await fixture.whenStable();

      expect(eventsServiceMock.updateWithPoster).not.toHaveBeenCalled();
      const after = await harness.getTicketTiersEditor();
      expect(await after.getOpenTierIndex()).toBe(0);
      const supporter = await after.getTier(1);
      expect(await supporter.hasErrorMarker()).toBe(true);
      expect(await supporter.getErrorText()).toBe('Price cannot be negative');
      await supporter.open();
      expect(await (await after.getTier(0)).getErrorText()).toBe(
        'Tier names cannot end with "(removed)"',
      );
    });

    it('focuses total tickets before an invalid tier, as it comes first', async () => {
      await harness.setTotalTickets('0');
      await (
        await (await harness.getTicketTiersEditor()).getTier(1)
      ).setMinPrice('-1');
      await harness.openSection('access');

      await harness.clickSaveDraft();
      await fixture.whenStable();

      expect(await harness.getOpenSection()).toBe('tickets');
      expect(await harness.isFocusInSection('tickets')).toBe(true);
      expect(await harness.getFocusedTierKey()).toBeNull();
    });

    it('saves the same payload when every field is set through its section', async () => {
      await harness.setTitle('Harness Event');
      await harness.setLocation('The Warehouse');
      await harness.setTotalTickets('150');
      await harness.setMaxTicketsPerUser('6');
      await harness.selectVisibility('public_viewable');
      await harness.setDescription('Bring friends.');

      await component.onSubmit('draft');
      await fixture.whenStable();

      expect(eventsServiceMock.updateWithPoster).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'evt123',
          title: 'Harness Event',
          location: 'The Warehouse',
          description: 'Bring friends.',
          totalTickets: 150,
          maxTicketsPerUser: 6,
          visibility: 'public_viewable',
          status: 'draft',
          organizerId: 'org1',
        }),
        undefined,
        expect.any(Function),
        expect.any(AbortSignal),
      );
    });
  });

  describe('when band', () => {
    it('keeps the end date behind its reveal while the event ends on its start day', async () => {
      expect(await harness.isEndDayShown()).toBe(false);
      expect(await harness.getWhenHelpText()).toBe(
        'no end time. buyers see the start time only.',
      );

      await harness.setEndTime('23:45');

      const model = component.eventModel();
      expect(model.endTime).toBe('23:45');
      expect(model.endDate?.toDateString()).toBe(model.date?.toDateString());
      expect(await harness.getWhenHelpText()).toMatch(
        /^runs .* to 11:45 PM\. an end time at or before the start uses the next day\.$/,
      );
      expect(await harness.getEndWindowErrorText()).toBeNull();

      await harness.setEndTime('');
      expect(component.eventModel().endDate).toBeNull();
    });

    it('shows the end date after "+ ends on a different day" and focuses it', async () => {
      await harness.revealEndDay();
      expect(await harness.isEndDayShown()).toBe(true);
      const picker = await harness.getEndDatePicker();
      await waitForHarnessCondition(() => picker.isTriggerFocused(), {
        description: 'focus on the revealed end-date picker',
      });
    });

    it('reads an end time before the start as the next morning while the end date is hidden', async () => {
      await harness.setStartTime('22:00');
      await harness.setEndTime('02:00');

      expect(await harness.isEndDayShown()).toBe(false);
      expect(await harness.getWhenHelpText()).toBe(
        'runs 10:00 PM to 2:00 AM the next morning.',
      );
      expect(await harness.getEndWindowErrorText()).toBeNull();

      await harness.clickSaveDraft();
      await fixture.whenStable();

      const sent = eventsServiceMock.updateWithPoster.mock.calls[0][0] as {
        date: string;
        endDate: string;
      };
      expect(
        new Date(sent.endDate).getTime() - new Date(sent.date).getTime(),
      ).toBe(4 * 60 * 60 * 1000);
    });

    it('moves the hidden end date back to the start day when the start time moves before it', async () => {
      await harness.setStartTime('22:00');
      await harness.setEndTime('02:00');
      await harness.setStartTime('01:00');

      expect(await harness.getWhenHelpText()).toBe(
        'runs 1:00 AM to 2:00 AM. an end time at or before the start uses the next day.',
      );
      const model = component.eventModel();
      expect(model.endDate?.toDateString()).toBe(model.date?.toDateString());
    });

    it("keeps an overnight event's end date hidden on arrival", async () => {
      eventsServiceMock.getOneForEdit.mockResolvedValue({
        ...mockEvent,
        date: combineLocalEventDateTime(
          getFutureDate(31),
          '22:00',
        ).toISOString(),
        endDate: combineLocalEventDateTime(
          getFutureDate(32),
          '06:00',
        ).toISOString(),
      });
      fixture = TestBed.createComponent(EventEditorComponent);
      component = fixture.componentInstance;
      fixture.componentRef.setInput('id', 'evt123');
      harness = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        EventEditorHarness,
      );
      await fixture.whenStable();

      expect(await harness.isEndDayShown()).toBe(false);
      expect(await harness.getWhenHelpText()).toBe(
        'runs 10:00 PM to 6:00 AM the next morning.',
      );
    });

    it('shows the end date on arrival when the event ends two or more days later', async () => {
      eventsServiceMock.getOneForEdit.mockResolvedValue({
        ...mockEvent,
        date: combineLocalEventDateTime(
          getFutureDate(31),
          '22:00',
        ).toISOString(),
        endDate: combineLocalEventDateTime(
          getFutureDate(33),
          '06:00',
        ).toISOString(),
      });
      fixture = TestBed.createComponent(EventEditorComponent);
      component = fixture.componentInstance;
      fixture.componentRef.setInput('id', 'evt123');
      harness = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        EventEditorHarness,
      );
      await fixture.whenStable();

      expect(await harness.isEndDayShown()).toBe(true);
      expect(await harness.getWhenHelpText()).toMatch(/, ending \w{3} \d+\.$/);
      // Only the reveal button moves focus; arriving with the field shown does not.
      expect(await (await harness.getEndDatePicker()).isTriggerFocused()).toBe(
        false,
      );
    });
  });

  describe('buyer view', () => {
    it('appears only while tickets is open, and is inert otherwise', async () => {
      expect(await harness.isBuyerViewShown()).toBe(false);
      expect(await harness.isBuyerViewInert()).toBe(true);

      await harness.openSection('tickets');
      expect(await harness.isBuyerViewShown()).toBe(true);
      expect(await harness.isBuyerViewInert()).toBe(false);

      await harness.openSection('access');
      expect(await harness.isBuyerViewShown()).toBe(false);
      expect(await harness.isBuyerViewInert()).toBe(true);
    });

    it('previews the drafts with the checkout card and the live title', async () => {
      await harness.openSection('tickets');
      const preview = await harness.getBuyerView();
      expect(await preview.getTierNames()).toEqual(['Regular', 'Supporter']);
      expect(await preview.getEventTitle()).toBe('Test Event');
      expect(await preview.getTotal()).toBe('$20.00');
      expect(await preview.hasFormControls()).toBe(false);

      const regular = await (await harness.getTicketTiersEditor()).getTier(0);
      await regular.setName('General');
      expect(await preview.getTierNames()).toEqual(['General', 'Supporter']);
    });

    it('opens a tier in the editor when it is clicked in the preview', async () => {
      await harness.openSection('tickets');
      const preview = await harness.getBuyerView();
      await preview.clickTier('supporter');

      const tiersEditor = await harness.getTicketTiersEditor();
      expect(await tiersEditor.getOpenTierIndex()).toBe(1);
      expect(component.openTierKey()).toBe('supporter');
      expect(await preview.getSelectedTierName()).toBe('Supporter');
      expect(await preview.getAmountText()).toContain('$25.00');
    });

    it('scrolls to the tier opened from the preview and focuses its header', async () => {
      await harness.openSection('tickets');
      await (await harness.getBuyerView()).clickTier('supporter');
      await fixture.whenStable();

      expect(scrollIntoView).toHaveBeenCalledWith({
        block: 'nearest',
        behavior: 'smooth',
      });
      expect(await harness.getFocusedTierKey()).toBe('supporter');
      expect(await harness.isTierHeaderFocused()).toBe(true);
    });

    it('caps the side panel to the viewport so a long list scrolls inside it', async () => {
      expect(await harness.isBuyerViewPanelScrollable()).toBe(true);
    });

    it('selects the tier opened in the editor', async () => {
      const tiersEditor = await harness.getTicketTiersEditor();
      await (await tiersEditor.getTier(1)).open();
      const preview = await harness.getBuyerView();
      expect(await preview.getSelectedTierName()).toBe('Supporter');

      await (await tiersEditor.getTier(0)).open();
      expect(await preview.getSelectedTierName()).toBe('Regular');
    });

    it('opens the preview in a sheet on narrow screens; picking a tier closes it and opens the tier', async () => {
      const sheet = await harness.openBuyerViewSheet();
      expect(await sheet.getTierNames()).toEqual(['Regular', 'Supporter']);

      await sheet.clickTier('Supporter');
      await harness.waitForBuyerViewSheetGone();

      expect(await harness.getOpenSection()).toBe('tickets');
      expect(
        await (await harness.getTicketTiersEditor()).getOpenTierIndex(),
      ).toBe(1);
    });

    it('moves focus from the closed sheet to the picked tier, not back to its button', async () => {
      const sheet = await harness.openBuyerViewSheet();
      await sheet.clickTier('Supporter');

      await waitForHarnessCondition(
        async () => (await harness.getFocusedTierKey()) === 'supporter',
        {description: 'focus on the picked tier row'},
      );
      expect(await harness.isTierHeaderFocused()).toBe(true);
      expect(await harness.isSeeBuyerViewFocused()).toBe(false);
      expect(scrollIntoView).toHaveBeenCalled();
    });

    it('closes the sheet from "[ back to editing ]"', async () => {
      await harness.openBuyerViewSheet();
      await harness.closeBuyerViewSheet();
      await harness.waitForBuyerViewSheetGone();
    });
  });

  // ── Publish dialog ──────────────────────────────────────────────────

  it('shows publish dialog when save("published") is called', async () => {
    expect(component.showPublishDialog()).toBe(false);
    component.save('published');
    await fixture.whenStable();

    expect(component.showPublishDialog()).toBe(true);
    expect(await harness.isPublishDialogVisible()).toBe(true);
  });

  it('hides publish dialog on cancel and does not call onSubmit', async () => {
    const onSubmitSpy = vi.spyOn(component, 'onSubmit');

    component.save('published');
    await fixture.whenStable();

    expect(await harness.isPublishDialogVisible()).toBe(true);

    await harness.cancelPublishDialog();
    await fixture.whenStable();

    expect(component.showPublishDialog()).toBe(false);
    expect(onSubmitSpy).not.toHaveBeenCalled();
  });

  it('calls onSubmit("published") with skip announcement when confirmPublish is called with "skip"', async () => {
    const onSubmitSpy = vi.spyOn(component, 'onSubmit');

    await harness.openPublishDialog();
    await fixture.whenStable();

    await harness.setAnnouncementChoice('skip');
    await fixture.whenStable();

    await harness.confirmPublish();
    await fixture.whenStable();

    expect(onSubmitSpy).toHaveBeenCalledWith('published', {mode: 'skip'});
    expect(eventsServiceMock.updateWithPoster).toHaveBeenCalled();
  });

  it('dialog flow: open → pick "now" → read recipient count → confirm publish', async () => {
    const onSubmitSpy = vi.spyOn(component, 'onSubmit');

    // 1. Open the publish dialog via harness
    await harness.openPublishDialog();
    await fixture.whenStable();

    expect(await harness.isPublishDialogVisible()).toBe(true);

    // 2. Pick "now" announcement option via harness
    await harness.setAnnouncementChoice('now');
    await fixture.whenStable();

    // 3. Read recipient count text via harness
    const countText = await harness.getRecipientCountText();
    expect(countText).toBeTruthy();
    expect(countText).toContain('opted-in member');

    // 4. Confirm publish via harness
    await harness.confirmPublish();
    await fixture.whenStable();

    expect(onSubmitSpy).toHaveBeenCalledWith('published', {mode: 'now'});
    expect(eventsServiceMock.updateWithPoster).toHaveBeenCalled();
  });

  it('does not show publish dialog when save("draft") is called', async () => {
    component.save('draft');
    await fixture.whenStable();

    expect(component.showPublishDialog()).toBe(false);
    expect(eventsServiceMock.updateWithPoster).toHaveBeenCalled();
  });

  it('saves published changes directly when the event is already published', async () => {
    eventsServiceMock.getOneForEdit.mockResolvedValue({
      ...mockEvent,
      status: 'published',
    } satisfies EditableEvent);
    await (
      component as unknown as {
        editEventResource: {reload(): Promise<void>};
      }
    ).editEventResource.reload();
    await fixture.whenStable();

    component.save('published');
    await fixture.whenStable();

    expect(component.showPublishDialog()).toBe(false);
    expect(eventsServiceMock.updateWithPoster).toHaveBeenCalled();
  });
});

describe('EventEditorComponent - Create Mode', () => {
  let fixture: ComponentFixture<EventEditorComponent>;
  let component: EventEditorComponent;
  let harness: EventEditorHarness;
  let eventsServiceMock: MockEventsService;
  let communitiesServiceMock: MockCommunitiesService;
  let routerMock: MockRouter;
  let toastSuccessSpy: ReturnType<typeof vi.spyOn>;
  let toastErrorSpy: ReturnType<typeof vi.spyOn>;
  let alertDialogMock: {confirm: ReturnType<typeof vi.fn>};

  const fillValidCreateForm = (
    statusOverrides: Partial<ReturnType<typeof component.eventModel>> = {},
  ) => {
    component.eventModel.update((m) => ({
      ...m,
      title: 'New Event',
      date: getFutureDate(30),
      organizerId: 'org1',
      ...statusOverrides,
    }));
  };

  beforeEach(async () => {
    toastSuccessSpy = vi.spyOn(toast, 'success').mockImplementation(() => '');
    toastErrorSpy = vi.spyOn(toast, 'error').mockImplementation(() => '');
    alertDialogMock = {confirm: vi.fn()};

    eventsServiceMock = {
      getOne: vi.fn(),
      getOneForEdit: vi.fn(),
      updateWithPoster: vi.fn(),
      createWithPoster: vi.fn().mockResolvedValue('new-evt'),
      getPosterUrl: vi.fn().mockReturnValue('mock-url'),
    };

    communitiesServiceMock = {
      list: vi.fn().mockResolvedValue([
        {_id: 'org1', name: 'Community 1', email: 'org1@example.com'},
        {_id: 'org2', name: 'Community 2', email: 'org2@example.com'},
      ]),
      getAdminBySlugOrId: vi.fn().mockResolvedValue({
        _id: 'org1',
        name: 'Community 1',
        email: 'org1@example.com',
      }),
    };

    routerMock = {
      navigate: vi.fn(),
    };

    const activatedRouteMock = {
      snapshot: {
        paramMap: {
          get: () => null,
          getAll: () => [],
          has: () => false,
          keys: [],
        },
        queryParamMap: convertToParamMap({community: 'lot-45'}),
      },
    } as unknown as MockActivatedRoute;

    await TestBed.configureTestingModule({
      imports: [EventEditorComponent],
      providers: [
        {
          provide: AuthService,
          useValue: {currentUser: signal(null), userRole: signal('user')},
        },
        {provide: EventsService, useValue: eventsServiceMock},
        {provide: CommunitiesService, useValue: communitiesServiceMock},
        {provide: Router, useValue: routerMock},
        {provide: ActivatedRoute, useValue: activatedRouteMock},
        {provide: CONVEX, useValue: makeConvexClientMock()},
        {provide: BraAlertDialogService, useValue: alertDialogMock},
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(EventEditorComponent);
    component = fixture.componentInstance;
    harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      EventEditorHarness,
    );

    // Create Mode: Do not set 'id' input (or set undefined implicitly)

    await fixture.whenStable();
  });

  it('shows the missing date and opens details when publish is pressed without one', async () => {
    await harness.setTitle('Warehouse Night');
    await harness.openSection('tickets');
    // The date picker was never touched, so nothing is flagged yet.
    expect(await harness.sectionHasProblem('details')).toBe(false);
    expect(await harness.isSaveButtonDisabled()).toBe(false);

    await harness.clickSave();
    await fixture.whenStable();

    expect(await harness.isPublishDialogVisible()).toBe(false);
    expect(eventsServiceMock.createWithPoster).not.toHaveBeenCalled();
    expect(await harness.getSubmitErrorText()).toBe(
      'Fix the highlighted fields before saving.',
    );
    expect(await harness.getOpenSection()).toBe('details');
    expect(await harness.getDateErrorText()).toBe('Date is required');
  });

  it('keeps the save buttons unavailable while a save is running', async () => {
    eventsServiceMock.createWithPoster.mockReturnValue(
      new Promise(() => undefined),
    );
    fillValidCreateForm();
    await fixture.whenStable();

    await harness.clickSaveDraft();
    await fixture.whenStable();

    expect(await harness.isSaveButtonDisabled()).toBe(true);
    expect(eventsServiceMock.createWithPoster).toHaveBeenCalledTimes(1);
  });

  it('should be in create mode when no id param', () => {
    expect(fixture.componentInstance.isCreateMode()).toBe(true);
    expect(eventsServiceMock.getOneForEdit).not.toHaveBeenCalled();
  });

  it('should show an inline error and block save when totalTickets is zero', async () => {
    component.eventModel.update((m) => ({
      ...m,
      title: 'New Event',
      date: getFutureDate(31),
      totalTickets: '0',
      organizerId: 'org1',
    }));
    await fixture.whenStable();

    expect(await harness.getTotalTicketsErrorText()).toBe(
      'Must have at least 1 ticket',
    );
    await expectSaveBlocked(harness, eventsServiceMock);
  });

  it('should block save and show an inline error when the create mode date is in the past', async () => {
    const yesterday = new Date(getStartOfToday());
    yesterday.setDate(yesterday.getDate() - 1);

    component.eventModel.update((m) => ({
      ...m,
      title: 'New Event',
      date: yesterday,
      organizerId: 'org1',
    }));
    await fixture.whenStable();

    expect(
      component.eventForm
        .date()
        .errors()
        .some((e) => e.kind === 'pastDate'),
    ).toBe(true);
    expect(await harness.getDateErrorText()).toBe('Date cannot be in the past');
    await expectSaveBlocked(harness, eventsServiceMock);
  });

  it('should set today as the minimum selectable date in create mode', async () => {
    const datePicker = fixture.debugElement.query(
      By.directive(BraDatePickerComponent),
    ).componentInstance as BraDatePickerComponent;

    expect(datePicker.minDate()).toEqual(getStartOfToday());
  });

  it('updates the date picker trigger when a date is selected', async () => {
    const selectedDate = new Date(2026, 3, 21);
    const datePicker = fixture.debugElement.query(
      By.directive(BraDatePickerComponent),
    ).componentInstance as unknown as BraDatePickerComponent & {
      onDateChange(date: Date): void;
    };

    datePicker.onDateChange(selectedDate);
    await fixture.whenStable();

    const trigger = fixture.debugElement.query(By.css('bra-date-picker button'))
      .nativeElement as HTMLButtonElement;

    expect(component.eventModel().date?.toDateString()).toBe(
      selectedDate.toDateString(),
    );
    expect(trigger.textContent).toContain('2026-04-21');
    expect(trigger.getAttribute('aria-label')).toBe('date, 2026-04-21');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('shows the publish dialog before creating a published event', async () => {
    fillValidCreateForm();
    await fixture.whenStable();

    component.save('published');
    await fixture.whenStable();

    expect(component.showPublishDialog()).toBe(true);
    expect(await harness.isPublishDialogVisible()).toBe(true);
  });

  it('passes announcement settings through when creating from the publish dialog', async () => {
    fillValidCreateForm();
    await fixture.whenStable();

    await harness.openPublishDialog();
    await fixture.whenStable();

    await harness.setAnnouncementChoice('now');
    await harness.confirmPublish();
    await fixture.whenStable();

    expect(eventsServiceMock.createWithPoster).toHaveBeenCalledWith(
      expect.objectContaining({
        announcement: {mode: 'now'},
      }),
      undefined,
      expect.any(Function),
      expect.any(AbortSignal),
    );
    expect(toastSuccessSpy).toHaveBeenCalledWith(
      'Event published successfully',
    );
    expect(routerMock.navigate).toHaveBeenCalledWith(
      ['/community-admin', 'events', 'new-evt', 'manage'],
      {queryParams: {community: 'lot-45'}},
    );
  });

  it('saves a draft event from the create form and opens event management', async () => {
    fillValidCreateForm();
    await fixture.whenStable();

    component.save('draft');
    await fixture.whenStable();

    expect(component.showPublishDialog()).toBe(false);
    expect(eventsServiceMock.createWithPoster).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'draft',
        title: 'New Event',
        organizerId: expect.anything() as unknown,
      }),
      undefined,
      expect.any(Function),
      expect.any(AbortSignal),
    );
    expect(toastSuccessSpy).toHaveBeenCalledWith('Draft saved successfully');
    expect(routerMock.navigate).toHaveBeenCalledWith(
      ['/community-admin', 'events', 'new-evt', 'manage'],
      {queryParams: {community: 'lot-45'}},
    );
    expect(await harness.getSubmitErrorText()).toBeNull();
  });

  it('does not report create failure when navigation fails after a successful create', async () => {
    routerMock.navigate.mockRejectedValueOnce(new Error('Navigation failed'));
    fillValidCreateForm();
    await fixture.whenStable();

    await component.onSubmit('draft');
    await fixture.whenStable();

    expect(eventsServiceMock.createWithPoster).toHaveBeenCalled();
    expect(toastSuccessSpy).toHaveBeenCalledWith('Draft saved successfully');
    expect(toastErrorSpy).toHaveBeenCalledWith(
      'Event saved, but we could not open event management.',
    );
    expect(toastErrorSpy).not.toHaveBeenCalledWith('Failed to create event');
    expect(await harness.getSubmitErrorText()).toBe(
      'Event saved, but we could not open event management.',
    );
  });

  it('shows inline feedback when create fails', async () => {
    eventsServiceMock.createWithPoster.mockRejectedValueOnce(
      new Error('Create failed'),
    );
    fillValidCreateForm();
    await fixture.whenStable();

    await component.onSubmit('draft');
    await fixture.whenStable();

    expect(toastErrorSpy).toHaveBeenCalledWith('Failed to create event');
    expect(await harness.getSubmitErrorText()).toBe('Failed to create event');
    expect(routerMock.navigate).not.toHaveBeenCalled();
  });

  it('should block save when organizerId is empty in create mode', async () => {
    component.eventModel.update((m) => ({
      ...m,
      title: 'New Event',
      date: getFutureDate(30),
      organizerId: '',
    }));
    await fixture.whenStable();

    expect(component.isFormValid()).toBe(false);
    await expectSaveBlocked(
      harness,
      eventsServiceMock,
      'Choose a community for this event before saving. Go back to events and pick one.',
    );
  });

  it('should reject re-entrant calls to onSubmit while already submitting', async () => {
    // Make createWithPoster hang so isSubmitting stays true
    let resolveCreate!: (value: unknown) => void;
    eventsServiceMock.createWithPoster.mockReturnValue(
      new Promise((resolve) => {
        resolveCreate = resolve;
      }),
    );

    component.eventModel.update((m) => ({
      ...m,
      title: 'Double Click Test',
      date: getFutureDate(30),
      organizerId: 'org1',
    }));
    await fixture.whenStable();

    // First submit — enters the method, sets isSubmitting
    const firstSubmit = component.onSubmit('draft');

    // Second submit — should be rejected by the guard
    await component.onSubmit('draft');

    // Only one call should have been made
    expect(eventsServiceMock.createWithPoster).toHaveBeenCalledTimes(1);

    // Resolve the hanging promise to clean up
    resolveCreate('new-evt');
    await firstSubmit;
  });

  it('should block save when totalTickets is a decimal', async () => {
    component.eventModel.update((m) => ({
      ...m,
      title: 'New Event',
      date: getFutureDate(30),
      totalTickets: '1.5',
    }));
    await fixture.whenStable();

    await expectSaveBlocked(harness, eventsServiceMock);
  });

  it('should block save when maxTicketsPerUser is a decimal', async () => {
    component.eventModel.update((m) => ({
      ...m,
      title: 'New Event',
      date: getFutureDate(30),
      maxTicketsPerUser: '2.5',
    }));
    await fixture.whenStable();

    await expectSaveBlocked(harness, eventsServiceMock);
  });

  it('should not be dirty when form is untouched (create mode)', () => {
    expect(component.isDirty()).toBe(false);
  });

  it('should be dirty after modifying a field', () => {
    component.eventModel.update((m) => ({...m, title: 'Changed Title'}));
    expect(component.isDirty()).toBe(true);
  });

  it('should be dirty when a poster file is selected', () => {
    const mockFile = new File([''], 'test.png', {type: 'image/png'});
    component.onPosterFileChanged(mockFile);
    expect(component.isDirty()).toBe(true);
    expect(component.hasPosterChange()).toBe(true);
  });

  it('should not be dirty after successful save (justSaved bypass)', async () => {
    component.eventModel.update((m) => ({
      ...m,
      title: 'New Event',
      date: getFutureDate(30),
      organizerId: 'org1',
    }));
    expect(component.isDirty()).toBe(true);

    // Call onSubmit directly — the save button now opens the publish dialog
    await component.onSubmit('published');
    await fixture.whenStable();

    // After create-mode save, justSaved is set
    expect(component.isDirty()).toBe(false);
  });

  it('does not show the blank title error on a pristine create form', async () => {
    expect(component.eventModel().title).toBe('');
    expect(
      component.eventForm
        .title()
        .errors()
        .some((e) => e.kind === 'required'),
    ).toBe(true);
    expect(await harness.getTitleBlankErrorText()).toBeNull();
  });

  it('shows the blank title error once the empty title has been touched', async () => {
    component.eventForm.title().markAsTouched();
    await fixture.whenStable();

    expect(await harness.getTitleBlankErrorText()).toContain(
      'Title is required',
    );
  });

  it('shows the blank title error after a submit attempt on a pristine form', async () => {
    component.submitted.set(true);
    await fixture.whenStable();

    expect(await harness.getTitleBlankErrorText()).toContain(
      'Title is required',
    );
  });

  it('should block save when title is whitespace-only (create mode)', async () => {
    component.eventModel.update((m) => ({
      ...m,
      title: '   ',
      date: getFutureDate(30),
      organizerId: 'org1',
    }));
    await fixture.whenStable();

    expect(
      component.eventForm
        .title()
        .errors()
        .some((e) => e.kind === 'required'),
    ).toBe(true);
    expect(component.isFormValid()).toBe(false);
    await expectSaveBlocked(harness, eventsServiceMock);
  });

  describe('sections', () => {
    it('arrives on details in create mode', async () => {
      expect(await harness.getOpenSection()).toBe('details');
    });

    it('creates with the same payload when fields are set through their sections', async () => {
      component.eventModel.update((m) => ({
        ...m,
        date: getFutureDate(30),
        organizerId: 'org1',
      }));
      await harness.setTitle('Harness Launch');
      await harness.setLocation('Dock 4');
      await harness.setTotalTickets('80');
      await harness.setMaxTicketsPerUser('2');
      await harness.selectVisibility('public');
      await harness.setDescription('Doors at nine.');

      await component.onSubmit('draft');
      await fixture.whenStable();

      expect(eventsServiceMock.createWithPoster).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Harness Launch',
          location: 'Dock 4',
          description: 'Doors at nine.',
          totalTickets: 80,
          maxTicketsPerUser: 2,
          visibility: 'public',
          status: 'draft',
          organizerId: 'org1',
        }),
        undefined,
        expect.any(Function),
        expect.any(AbortSignal),
      );
    });

    it('shows 0 sold on a new event tier', async () => {
      const tiersEditor = await harness.getTicketTiersEditor();
      expect(await (await tiersEditor.getTier(0)).getRowSoldText()).toBe(
        '0 sold',
      );
    });
  });

  describe('ticket tiers', () => {
    const lastCreateArgs = (): Record<string, unknown> =>
      eventsServiceMock.createWithPoster.mock.calls.at(-1)?.[0] as Record<
        string,
        unknown
      >;

    it('starts a new event from the default tier list', async () => {
      const tiersEditor = await harness.getTicketTiersEditor();
      expect(await tiersEditor.getTierNames()).toEqual(['Regular']);
      const regular = await tiersEditor.getTier(0);
      expect(await regular.getPricingKind()).toBe('fixed');
      expect(await regular.getPrice()).toBe('0');
      expect(await regular.isRemoveDisabled()).toBe(true);
      expect(component.isDirty()).toBe(false);
    });

    it('sends the tier list without ids when creating', async () => {
      fillValidCreateForm();
      const tiersEditor = await harness.getTicketTiersEditor();
      await (await tiersEditor.getTier(0)).setPrice('20');
      await tiersEditor.addTier();
      const community = await tiersEditor.getTier(1);
      await community.setName('Community');
      await community.setPricingKind('range');
      await community.setMinPrice('0');
      await community.setMaxPrice('10');

      await component.onSubmit('draft');
      await fixture.whenStable();

      expect(lastCreateArgs()['ticketTiers']).toEqual([
        {
          name: 'Regular',
          description: 'Standard admission',
          pricing: {kind: 'fixed', priceCents: 2000},
        },
        {
          name: 'Community',
          pricing: {kind: 'range', minCents: 0, maxCents: 1000},
        },
      ]);
    });

    it('converts dollar strings to cents and trims names and descriptions', async () => {
      fillValidCreateForm({maxTicketsPerUser: ''});
      const tier = await (await harness.getTicketTiersEditor()).getTier(0);
      await tier.setName('  Early Bird  ');
      await tier.setPricingKind('range');
      await tier.setMinPrice('5.25');
      await tier.setMaxPrice('10.50');
      await tier.setLimit('50');
      await tier.setDescription('  first fifty  ');

      await component.onSubmit('draft');
      await fixture.whenStable();

      const args = lastCreateArgs();
      expect(args['ticketTiers']).toEqual([
        {
          name: 'Early Bird',
          description: 'first fifty',
          pricing: {kind: 'range', minCents: 525, maxCents: 1050},
          limit: 50,
        },
      ]);
      expect(args['maxTicketsPerUser']).toBeUndefined();
    });

    it('shows an inline error and blocks save for a negative price', async () => {
      fillValidCreateForm();
      const tier = await (await harness.getTicketTiersEditor()).getTier(0);
      await tier.setPrice('-10');

      expect(await tier.getErrorText()).toBe('Price cannot be negative');
      await expectSaveBlocked(harness, eventsServiceMock);
      expect(eventsServiceMock.createWithPoster).not.toHaveBeenCalled();
    });

    it('reports shared-rule problems on the tier they belong to', async () => {
      fillValidCreateForm();
      const tiersEditor = await harness.getTicketTiersEditor();
      await tiersEditor.addTier();
      const second = await tiersEditor.getTier(1);
      // A new tier stays quiet until it is touched or a save is tried.
      expect(await second.getErrorText()).toBeNull();
      await expectSaveBlocked(harness, eventsServiceMock);
      expect(await second.getErrorText()).toBe('Tier name is required');

      await second.setName('regular');
      await second.setPrice('5');
      expect(await second.getErrorText()).toBe('Tier names must be unique');

      await second.setName('Late');
      await second.setPricingKind('range');
      await second.setMinPrice('10');
      await second.setMaxPrice('10');
      expect(await second.getErrorText()).toBe(
        'Maximum must be greater than the minimum',
      );
      expect(await (await tiersEditor.getTier(0)).getErrorText()).toBeNull();
      await expectSaveBlocked(harness, eventsServiceMock);

      await second.setMaxPrice('');
      await second.setLimit('0');
      expect(await second.getErrorText()).toBe(
        'Tier limit must be a whole number of at least 1',
      );

      await second.setLimit('');
      expect(await second.getErrorText()).toBeNull();
      expect(component.isFormValid()).toBe(true);
    });

    it('marks a new event dirty once its tiers change', async () => {
      const tiersEditor = await harness.getTicketTiersEditor();
      await tiersEditor.addTier();
      expect(component.isDirty()).toBe(true);

      await (await tiersEditor.getTier(1)).remove();
      expect(component.isDirty()).toBe(false);
    });

    it('applies a preset straight away when the tiers are untouched', async () => {
      const tiersEditor = await harness.getTicketTiersEditor();
      expect(await tiersEditor.getPresetNames()).toEqual([
        CLASSIC_TICKET_TIER_PRESET.name,
      ]);

      await tiersEditor.applyPreset(CLASSIC_TICKET_TIER_PRESET.name);

      expect(alertDialogMock.confirm).not.toHaveBeenCalled();
      expect(await tiersEditor.getTierNames()).toEqual(
        CLASSIC_TICKET_TIER_PRESET.tiers.map((tier) => tier.name),
      );
    });

    it('asks before a preset replaces tiers the organizer changed', async () => {
      const tiersEditor = await harness.getTicketTiersEditor();
      await (await tiersEditor.getTier(0)).setName('Door');

      await tiersEditor.applyPreset(CLASSIC_TICKET_TIER_PRESET.name);

      expect(alertDialogMock.confirm).toHaveBeenCalledTimes(1);
      expect(await tiersEditor.getTierNames()).toEqual(['Door']);

      const config = alertDialogMock.confirm.mock.calls[0][0] as {
        zOnOk: () => void;
      };
      config.zOnOk();
      await fixture.whenStable();

      expect(await tiersEditor.getTierNames()).toEqual(
        CLASSIC_TICKET_TIER_PRESET.tiers.map((tier) => tier.name),
      );
    });
  });
});

describe('EventEditorComponent - Create Mode Community Query Scope', () => {
  interface ScopeSetupOptions {
    resolvedCommunity: {_id: string; name: string; email: string} | null;
    queryParams?: Record<string, string>;
    communities?: string[];
    selectedCommunityId?: string;
  }

  async function setupScopeTest(options: ScopeSetupOptions) {
    const {resolvedCommunity} = options;
    await TestBed.resetTestingModule();

    const eventsServiceMock: MockEventsService = {
      getOne: vi.fn(),
      getOneForEdit: vi.fn(),
      updateWithPoster: vi.fn(),
      createWithPoster: vi.fn().mockResolvedValue('new-evt'),
      getPosterUrl: vi.fn().mockReturnValue('mock-url'),
    };

    const communitiesServiceMock: MockCommunitiesService = {
      list: vi.fn().mockResolvedValue([]),
      getAdminBySlugOrId: vi.fn().mockResolvedValue(resolvedCommunity),
    };

    const initialSelectedId = options.selectedCommunityId ?? 'auto-org';
    const initialCommunities =
      options.communities ??
      (resolvedCommunity
        ? [initialSelectedId, resolvedCommunity._id]
        : [initialSelectedId]);

    const communityContextMock: MockCommunityContextService = {
      selectedCommunityId: signal(initialSelectedId),
      selectedCommunityName: signal('Auto Community'),
      isLoaded: signal(true),
      communities: signal(initialCommunities),
      selectCommunity: vi.fn((id: string) =>
        communityContextMock.selectedCommunityId.set(id),
      ),
      setResolvedNames: vi.fn((names: Map<string, string>) => {
        const selectedName = names.get(
          communityContextMock.selectedCommunityId(),
        );
        if (selectedName) {
          communityContextMock.selectedCommunityName.set(selectedName);
        }
      }),
    };

    const activatedRouteMock = {
      snapshot: {
        paramMap: {
          get: () => null,
          getAll: () => [],
          has: () => false,
          keys: [],
        },
        queryParamMap: convertToParamMap(
          options.queryParams ?? {community: 'lot-45'},
        ),
      },
    } as unknown as MockActivatedRoute;

    await TestBed.configureTestingModule({
      imports: [EventEditorComponent],
      providers: [
        {
          provide: AuthService,
          useValue: {currentUser: signal(null), userRole: signal('user')},
        },
        {provide: EventsService, useValue: eventsServiceMock},
        {provide: CommunitiesService, useValue: communitiesServiceMock},
        {
          provide: CommunityContextService,
          useValue: communityContextMock as unknown as CommunityContextService,
        },
        {provide: Router, useValue: {navigate: vi.fn()}},
        {provide: ActivatedRoute, useValue: activatedRouteMock},
        {provide: CONVEX, useValue: makeConvexClientMock()},
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(EventEditorComponent);
    const component = fixture.componentInstance;
    await fixture.whenStable();

    return {
      fixture,
      component,
      eventsServiceMock,
      communitiesServiceMock,
      communityContextMock,
    };
  }

  it('uses the resolved community query param as the create organizer', async () => {
    const {component, communitiesServiceMock, communityContextMock} =
      await setupScopeTest({
        resolvedCommunity: {
          _id: 'query-org',
          name: 'Query Community',
          email: 'query@example.com',
        },
      });

    expect(communitiesServiceMock.getAdminBySlugOrId).toHaveBeenCalledWith(
      'lot-45',
    );
    expect(component.isCreateCommunityScopeBlocking()).toBe(false);
    expect(component.eventModel().organizerId).toBe('query-org');
    expect(component.communityName()).toBe('Query Community');
    expect(communityContextMock.selectCommunity).toHaveBeenCalledWith(
      'query-org',
    );
  });

  it('blocks create when the community query param cannot be resolved', async () => {
    const {component} = await setupScopeTest({resolvedCommunity: null});

    expect(component.isCreateCommunityScopeBlocking()).toBe(true);
    expect(component.eventModel().organizerId).toBe('');
    expect(component.isFormValid()).toBe(false);
    expect(component.createCommunityScopeMessage()).toContain(
      'Could not resolve community "lot-45"',
    );

    component.save('draft');

    expect(component.submitError()).toContain(
      'Could not resolve community "lot-45"',
    );
  });

  it('shows a community that cannot be resolved above the sections, whichever is open', async () => {
    const {fixture} = await setupScopeTest({resolvedCommunity: null});
    const harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      EventEditorHarness,
    );

    expect(await harness.getOpenSection()).toBe('details');
    expect(await harness.getCommunityScopeMessage()).toContain(
      'Could not resolve community "lot-45"',
    );
    await harness.openSection('tickets');
    expect(await harness.getCommunityScopeMessage()).toContain(
      'Could not resolve community "lot-45"',
    );
  });

  it('opens "who can buy" when saving is blocked by the community scope', async () => {
    const {fixture, component} = await setupScopeTest({
      resolvedCommunity: null,
    });
    const harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      EventEditorHarness,
    );
    // Details is complete, so the community scope is the first problem.
    component.eventModel.update((m) => ({
      ...m,
      title: 'Scoped Event',
      date: getFutureDate(14),
    }));
    await harness.openSection('description');
    expect(await harness.sectionHasProblem('details')).toBe(false);
    expect(await harness.sectionHasProblem('access')).toBe(true);

    await harness.clickSaveDraft();
    await fixture.whenStable();

    expect(await harness.getOpenSection()).toBe('access');
    expect(await harness.isSectionTriggerFocused('access')).toBe(true);
  });

  it('blocks saving instead of retargeting an unsaved draft when the bound community is revoked', async () => {
    const {fixture, component, eventsServiceMock, communityContextMock} =
      await setupScopeTest({
        resolvedCommunity: null,
        queryParams: {},
        selectedCommunityId: 'org-a',
        communities: ['org-a', 'org-b'],
      });

    component.eventModel.update((m) => ({
      ...m,
      title: 'Org A Launch Party',
      date: getFutureDate(14),
      time: '20:00',
      totalTickets: '50',
    }));
    await fixture.whenStable();

    expect(component.eventModel().organizerId).toBe('org-a');
    expect(component.isCreateCommunityScopeBlocking()).toBe(false);

    // Live revocation drops org-a and CommunityContextService falls back to org-b.
    communityContextMock.communities.set(['org-b']);
    communityContextMock.selectedCommunityId.set('org-b');
    await fixture.whenStable();

    // Must NOT silently rewrite the draft's organizerId to org-b.
    expect(component.eventModel().organizerId).toBe('org-a');
    expect(component.communityName()).toBeNull();
    expect(component.isCreateCommunityScopeBlocking()).toBe(true);
    expect(component.createCommunityScopeMessage()).toContain(
      'no longer available',
    );

    await component.save('published');

    expect(eventsServiceMock.createWithPoster).not.toHaveBeenCalled();
    expect(component.submitError()).toContain('no longer available');
  });
});
