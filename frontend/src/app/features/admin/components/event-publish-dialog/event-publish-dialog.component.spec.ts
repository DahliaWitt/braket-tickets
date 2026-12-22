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
import {type Id} from '@convex/_generated/dataModel';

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
      onData({count: 5, cappedAt500: false});
      return () => undefined;
    },
  );

  convexMock.onUpdate = onUpdate;
  convexMock.client.onUpdate = onUpdate;
  convexMock.mutation = vi.fn().mockResolvedValue(undefined);
  convexMock.action = vi.fn().mockResolvedValue(undefined);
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

  describe('buildScheduledForMs()', () => {
    it('returns null when date is not set', () => {
      component.scheduledDate.set(null);
      component.scheduledTime.set('10:00');
      expect(component.buildScheduledForMs()).toBeNull();
    });

    it('returns null when time is empty', () => {
      component.scheduledDate.set(new Date(2030, 5, 1));
      component.scheduledTime.set('');
      expect(component.buildScheduledForMs()).toBeNull();
    });

    it('correctly combines date and time into local epoch ms', () => {
      component.scheduledDate.set(new Date(2030, 5, 1)); // Jun 1, 2030
      component.scheduledTime.set('09:15');

      const result = component.buildScheduledForMs();
      const expected = new Date(2030, 5, 1);
      expected.setHours(9, 15, 0, 0);
      expect(result).toBe(expected.getTime());
    });
  });

  describe('local date handling', () => {
    it('formats scheduledDateIso using local calendar fields', () => {
      component.scheduledDate.set(new Date(2030, 3, 2)); // Apr 2, 2030
      expect(component.scheduledDateIso()).toBe('2030-04-02');
    });
  });
});
