import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {vi, describe, it, expect, beforeEach} from 'vitest';
import {
  createMockConvexClient,
  type MockConvexClient,
} from '@/testing/mock-types';
import {BRA_MODAL_DATA} from '@ui/components/composites/dialog/dialog.service';
import {BraDialogRef} from '@ui/components/composites/dialog/dialog-ref';

import {EventPublishDialogComponent} from './event-publish-dialog.component';
import {EventPublishDialogComponentHarness} from './event-publish-dialog.component.harness';
import {CONVEX} from 'convex-angular';
import {type FunctionReference, getFunctionName} from 'convex/server';
import {type Id} from '@convex/_generated/dataModel';
import {logger} from '@/utils/logger';

/** Minimal Convex client mock that satisfies injectConvexQuery + injectConvexMutation. */
function makeConvexClientMock() {
  const convexMock: MockConvexClient = createMockConvexClient();
  const onUpdate = vi.fn(
    (
      _queryFn: unknown,
      _args: unknown,
      onData: (v: unknown) => void,
      _onError: (e: Error) => void,
    ) => {
      onData(null);
      return () => undefined;
    },
  );
  const action = vi.fn().mockResolvedValue({
    count: 5,
    cappedAt500: false,
    directCount: 5,
    trustLinkedCount: 0,
    totalCount: 5,
  });

  convexMock.onUpdate = onUpdate;
  convexMock.client.onUpdate = onUpdate;
  convexMock.mutation = vi.fn().mockResolvedValue(undefined);
  convexMock.action = action;
  convexMock.client.action = action;
  return convexMock;
}

const FAKE_EVENT_ID = 'k5703gtv4zb4k1k11v5dcpjn1h6bfxhg' as Id<'events'>;
const FAKE_COMMUNITY_ID = 'comm1';

describe('EventPublishDialogComponent', () => {
  let fixture: ComponentFixture<EventPublishDialogComponent>;
  let component: EventPublishDialogComponent;
  let harness: EventPublishDialogComponentHarness;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [EventPublishDialogComponent],
      providers: [
        {provide: CONVEX, useValue: makeConvexClientMock()},
        {
          provide: BRA_MODAL_DATA,
          useValue: {eventId: FAKE_EVENT_ID, communityId: FAKE_COMMUNITY_ID},
        },
        {provide: BraDialogRef, useValue: {close: vi.fn()}},
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(EventPublishDialogComponent);
    component = fixture.componentInstance;

    await fixture.whenStable();
    harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      EventPublishDialogComponentHarness,
    );
  });

  it('shows the recipient count only when sending an announcement', async () => {
    expect(await harness.getSelectedAnnouncementChoice()).toBe('now');
    expect(await harness.getRecipientCount()).toBe(5);

    await harness.selectAnnouncementChoice('skip');
    expect(await harness.getSelectedAnnouncementChoice()).toBe('skip');
    expect(await harness.getRecipientCount()).toBeNull();

    await harness.clickAnnouncementChoiceLabel('scheduled');
    expect(await harness.getSelectedAnnouncementChoice()).toBe('scheduled');
    expect(await harness.isScheduleDateInputVisible()).toBe(true);
    expect(await harness.getRecipientCount()).toBe(5);
  });

  it('waits for the announcement status and does not preselect a second send', async () => {
    let pushStatus!: (status: unknown) => void;
    vi.mocked(TestBed.inject(CONVEX).onUpdate).mockImplementation(((
      queryFn: FunctionReference<'query'>,
      _args: unknown,
      onData: (v: unknown) => void,
    ) => {
      if (getFunctionName(queryFn).endsWith(':getAnnouncementStatus')) {
        pushStatus = onData;
      }
      return () => undefined;
    }) as never);
    const republish = TestBed.createComponent(EventPublishDialogComponent);
    await republish.whenStable();
    const dialog = await TestbedHarnessEnvironment.harnessForFixture(
      republish,
      EventPublishDialogComponentHarness,
    );

    await dialog.clickConfirm();
    expect(TestBed.inject(BraDialogRef).close).not.toHaveBeenCalled();

    pushStatus({
      status: 'scheduled',
      lastSent: {
        sentAt: new Date(2030, 0, 5, 21, 30).getTime(),
        recipientCount: 4,
      },
    });
    expect(await dialog.getSelectedAnnouncementChoice()).toBe('skip');
    expect(await dialog.getLastSentText()).toBe(
      'Sent Jan 5, 2030, 9:30 PM to 4 recipients',
    );
    await dialog.clickConfirm();
    expect(TestBed.inject(BraDialogRef).close).toHaveBeenCalledWith({
      mode: 'skip',
    });
  });

  it('preselects nothing when the announcement check fails', async () => {
    vi.mocked(TestBed.inject(CONVEX).onUpdate).mockImplementation(((
      queryFn: FunctionReference<'query'>,
      _args: unknown,
      onData: (v: unknown) => void,
      onError: (e: Error) => void,
    ) => {
      if (getFunctionName(queryFn).endsWith(':getAnnouncementStatus')) {
        onError(new Error('Server Error'));
      }
      return () => undefined;
    }) as never);
    const failed = TestBed.createComponent(EventPublishDialogComponent);
    await failed.whenStable();
    const dialog = await TestbedHarnessEnvironment.harnessForFixture(
      failed,
      EventPublishDialogComponentHarness,
    );

    expect(await dialog.getSelectedAnnouncementChoice()).toBeNull();
    await dialog.clickConfirm();
    expect(TestBed.inject(BraDialogRef).close).not.toHaveBeenCalled();

    await dialog.selectAnnouncementChoice('now');
    await dialog.clickConfirm();
    expect(TestBed.inject(BraDialogRef).close).toHaveBeenCalledWith({
      mode: 'now',
    });
  });

  it('blocks sending, but not publishing, until a failed recipient count reloads', async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    vi.mocked(TestBed.inject(CONVEX).action)
      .mockRejectedValueOnce(new Error('Server Error'))
      .mockResolvedValueOnce({count: 0});
    const failed = TestBed.createComponent(EventPublishDialogComponent);
    await failed.whenStable();
    const dialog = await TestbedHarnessEnvironment.harnessForFixture(
      failed,
      EventPublishDialogComponentHarness,
    );
    const {close} = TestBed.inject(BraDialogRef);

    expect(await dialog.getSelectedAnnouncementChoice()).toBe('now');
    expect(await dialog.getRecipientCount()).toBeNull();
    expect(logger.error).toHaveBeenCalledOnce();
    await dialog.clickConfirm();
    expect(close).not.toHaveBeenCalled();

    await dialog.selectAnnouncementChoice('skip');
    await dialog.clickConfirm();
    expect(close).toHaveBeenLastCalledWith({mode: 'skip'});

    await dialog.selectAnnouncementChoice('now');
    await dialog.retryRecipientCount();
    expect(await dialog.getRecipientCount()).toBe(0);
    await dialog.clickConfirm();
    expect(close).toHaveBeenLastCalledWith({mode: 'now'});
  });

  it('keeps the picked option when an announcement goes out meanwhile', async () => {
    await harness.selectAnnouncementChoice('scheduled');

    const statusCall = vi
      .mocked(TestBed.inject(CONVEX).onUpdate)
      .mock.calls.find(([queryFn]) =>
        getFunctionName(queryFn).endsWith(':getAnnouncementStatus'),
      );
    statusCall![2]({status: 'sent', lastSent: {sentAt: Date.now()}});

    expect(await harness.getSelectedAnnouncementChoice()).toBe('scheduled');
  });

  it('publishes the typed time even if the time field never blurs', async () => {
    await harness.selectAnnouncementChoice('scheduled');
    await harness.setScheduleDate('2030-06-01');
    await harness.setScheduleTime('08:45');
    await harness.clickConfirm();

    expect(TestBed.inject(BraDialogRef).close).toHaveBeenCalledWith({
      mode: 'scheduled',
      scheduledFor: new Date(2030, 5, 1, 8, 45, 0, 0).getTime(),
    });
  });

  it('blocks publish when the time field is cleared without blurring', async () => {
    await harness.selectAnnouncementChoice('scheduled');
    await harness.setScheduleDate('2030-06-01');
    await harness.setScheduleTime('');
    await harness.clickConfirm();

    expect(TestBed.inject(BraDialogRef).close).not.toHaveBeenCalled();
  });

  describe('buildScheduledForMs()', () => {
    it('returns null when time is empty', () => {
      component.scheduledDate.set(new Date(2030, 5, 1));
      component.scheduledTime.set('');
      expect(component.buildScheduledForMs()).toBeNull();
    });
  });

  describe('local date handling', () => {
    it('formats scheduledDateIso using local calendar fields', () => {
      component.scheduledDate.set(new Date(2030, 3, 2)); // Apr 2, 2030
      expect(component.scheduledDateIso()).toBe('2030-04-02');
    });
  });
});
