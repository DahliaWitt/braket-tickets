import '../../../../../test-setup';
import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {vi, describe, it, expect, beforeEach} from 'vitest';
import {CONVEX} from 'convex-angular';
import type {FunctionReturnType} from 'convex/server';
import {toast} from 'ngx-sonner';
import type {api} from '@convex/_generated/api';
import type {Id} from '@convex/_generated/dataModel';
import {BraDialogService} from '@ui/components/composites/dialog/dialog.service';
import {AdminEventsService} from '@/features/admin/services/admin-events.service';
import {
  createMockConvexClient,
  type MockConvexClient,
} from '@/testing/mock-types';
import {
  MAX_TICKET_REMINDER_MESSAGE_LENGTH,
  MAX_TICKET_REMINDER_SUBJECT_LENGTH,
} from '@shared/constants';
import {TicketReminderTabComponent} from './ticket-reminder-tab.component';
import {TicketReminderTabHarness} from './ticket-reminder-tab.component.harness';

const BODY_JSON = JSON.stringify({
  type: 'doc',
  content: [
    {type: 'paragraph', content: [{type: 'text', text: 'Grab your ticket.'}]},
  ],
});

type LatestReminder = FunctionReturnType<
  typeof api.events.reminders.getLatestTicketReminder
>;

const PARTIAL_REMINDER: NonNullable<LatestReminder> = {
  _id: 'send-1' as Id<'ticketReminderSends'>,
  subject: 'Last call',
  status: 'partial',
  recipientCount: 150,
  sentAt: Date.UTC(2030, 0, 1),
};

describe('TicketReminderTabComponent', () => {
  let fixture: ComponentFixture<TicketReminderTabComponent>;
  let component: TicketReminderTabComponent;
  let convexMock: MockConvexClient;
  let harness: TicketReminderTabHarness;
  let sendReminderMock: ReturnType<typeof vi.fn>;
  let dialogServiceMock: {create: ReturnType<typeof vi.fn>};
  let emitLatestReminder: (latest: LatestReminder) => void;

  beforeEach(async () => {
    convexMock = createMockConvexClient();
    const onUpdate = vi.fn(
      (_query: unknown, _args: unknown, onData: (v: unknown) => void) => {
        emitLatestReminder = onData;
        onData(null);
        return () => undefined;
      },
    );
    convexMock.onUpdate = onUpdate;
    convexMock.client.onUpdate = onUpdate;
    convexMock.action.mockResolvedValue({
      segment: 'approved_no_ticket',
      recipientCount: 3,
      missedCount: 0,
      missingOrganizer: false,
    });
    sendReminderMock = vi
      .fn()
      .mockResolvedValue({segment: 'approved_no_ticket', outcome: 'started'});
    dialogServiceMock = {create: vi.fn()};

    await TestBed.configureTestingModule({
      imports: [TicketReminderTabComponent],
      providers: [
        {provide: CONVEX, useValue: convexMock},
        {provide: BraDialogService, useValue: dialogServiceMock},
        {
          provide: AdminEventsService,
          useValue: {sendTicketPurchaseReminder: sendReminderMock},
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(TicketReminderTabComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('eventId', 'event-1');
    fixture.componentRef.setInput('communityId', 'community-1');
    await fixture.whenStable();
    // afterNextRender creates the TipTap editor, which emits its initial empty
    // document from a setTimeout. whenStable() does not track that timer, so
    // wait for the emission before the test body writes the model.
    await vi.waitFor(() =>
      expect(component.reminderFormModel().bodyJson).not.toBe(''),
    );
    harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      TicketReminderTabHarness,
    );
  });

  it('supplies an image uploader so the editor image button is enabled', async () => {
    const editor = await harness.getMessageEditorHarness();
    expect(await editor.isImageButtonEnabled()).toBe(true);
  });

  it('counts the audience once per send, not on every progress update', async () => {
    expect(await harness.getRecipientCountText()).toContain('3 eligible');
    expect(await harness.getLatestReminderText()).toBeNull();
    expect(convexMock.action).toHaveBeenCalledTimes(1);

    for (const recipientCount of [0, 50, 100]) {
      emitLatestReminder({
        ...PARTIAL_REMINDER,
        status: 'sending',
        recipientCount,
      });
      await fixture.whenStable();
    }

    expect(await harness.getLatestReminderText()).toContain(
      '100 emailed so far',
    );
    expect(convexMock.action).toHaveBeenCalledTimes(2);
  });

  it('says how many people have not had a failed send and sends to them', async () => {
    convexMock.action.mockResolvedValue({
      segment: 'approved_no_ticket',
      recipientCount: 250,
      missedCount: 100,
      missingOrganizer: false,
    });
    emitLatestReminder(PARTIAL_REMINDER);
    await fixture.whenStable();

    const status = await harness.getLatestReminderText();
    expect(status).toContain('to 150 people');
    expect(status).toContain('send to the other 100 people');

    await harness.clickSendToMissed();
    expect(convexMock.mutation).toHaveBeenCalledTimes(1);
    expect(convexMock.mutation.mock.calls[0]?.[1]).toEqual({sendId: 'send-1'});
  });

  it('skips the audience query when eventId is empty', async () => {
    fixture.componentRef.setInput('eventId', '');
    await fixture.whenStable();

    expect(component.reminderRecipientCount()).toBe(0);
    expect(component.isSendReminderDisabled()).toBe(true);
  });

  it('should make form invalid when subject exceeds max length', async () => {
    const overLength = 'a'.repeat(MAX_TICKET_REMINDER_SUBJECT_LENGTH + 1);
    component.reminderFormModel.set({
      subject: overLength,
      message: 'valid message',
      bodyJson: BODY_JSON,
    });
    await fixture.whenStable();

    expect(component.reminderForm().invalid()).toBe(true);
  });

  it('should make form invalid when message exceeds max length', async () => {
    const overLength = 'a'.repeat(MAX_TICKET_REMINDER_MESSAGE_LENGTH + 1);
    component.reminderFormModel.set({
      subject: 'valid subject',
      message: overLength,
      bodyJson: BODY_JSON,
    });
    await fixture.whenStable();

    expect(component.reminderForm().invalid()).toBe(true);
  });

  it('sends the serialized body JSON alongside the plaintext fallback', async () => {
    component.reminderFormModel.update((model) => ({
      ...model,
      subject: 'Last call',
    }));
    // Simulate the editor emitting its document + derived plaintext.
    component.onBodyTextChange('Grab your ticket.');
    component.onBodyJsonChange(BODY_JSON);
    await fixture.whenStable();

    component.openSendTicketReminderConfirm();

    expect(dialogServiceMock.create).toHaveBeenCalledWith(
      expect.objectContaining({
        zTitle: 'Send Ticket Reminder',
        zOkText: 'Send Reminder',
      }),
    );

    const config = dialogServiceMock.create.mock.calls[0][0] as {
      zOnOk: () => Promise<void>;
    };
    await config.zOnOk();
    await fixture.whenStable();

    expect(sendReminderMock).toHaveBeenCalledWith(
      'event-1',
      'Last call',
      'Grab your ticket.',
      BODY_JSON,
    );

    // A duplicate sends nothing, so the admin keeps their draft.
    const errorToast = vi.spyOn(toast, 'error').mockReturnValue('');
    const draft = {
      subject: 'Last call',
      message: 'Grab your ticket.',
      bodyJson: BODY_JSON,
    };
    component.reminderFormModel.set(draft);
    sendReminderMock.mockResolvedValue({
      segment: 'approved_no_ticket',
      outcome: 'duplicate',
    });
    await config.zOnOk();
    expect(errorToast).toHaveBeenCalledWith(
      expect.stringContaining('already sent this subject'),
    );
    expect(component.reminderFormModel()).toEqual(draft);
  });
});
