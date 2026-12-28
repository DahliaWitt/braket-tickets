import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import {FormField} from '@angular/forms/signals';
import {RichTextEditorComponent} from '../rich-text-editor/rich-text-editor.component';
import {toast} from 'ngx-sonner';
import {injectQuery, skipToken} from 'convex-angular';
import {injectConvexAuthSettled} from '@/core/utils/convex-auth-ready';
import {AdminEventsService} from '@/features/admin/services/admin-events.service';
import {injectEmailComposeState} from '@/features/admin/utils/email-compose-state';
import {api} from '@convex/_generated/api';
import type {Id} from '@convex/_generated/dataModel';
import {
  MAX_TICKET_REMINDER_MESSAGE_LENGTH,
  MAX_TICKET_REMINDER_SUBJECT_LENGTH,
} from '@shared/constants';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardCardComponent} from '@ui/components/primitives/card/card.component';
import {ZardInputDirective} from '@ui/components/primitives/input/input.directive';
import {BraDialogService} from '@ui/components/composites/dialog/dialog.service';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {extractErrorMessage} from '@/core/utils/error-message.utils';
import {logger} from '@/utils/logger';

@Component({
  selector: 'app-ticket-reminder-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormField,
    RichTextEditorComponent,
    ZardButtonComponent,
    ZardCardComponent,
    ZardInputDirective,
    ZardIconComponent,
  ],
  templateUrl: './ticket-reminder-tab.component.html',
})
export class TicketReminderTabComponent {
  private adminEventsService = inject(AdminEventsService);
  private dialogService = inject(BraDialogService);
  private readonly compose = injectEmailComposeState();

  readonly imageUpload = this.compose.imageUpload;

  readonly eventId = input.required<string>();
  readonly communityId = input.required<string>();
  readonly eventTitle = input<string>('');
  readonly dataChanged = output();

  readonly reminderFormModel = this.compose.model;
  readonly maxTicketReminderSubjectLength = MAX_TICKET_REMINDER_SUBJECT_LENGTH;
  readonly maxTicketReminderMessageLength = MAX_TICKET_REMINDER_MESSAGE_LENGTH;

  private readonly bodyEditor = viewChild(RichTextEditorComponent);
  readonly reminderForm = this.compose.form;

  onBodyJsonChange(bodyJson: string): void {
    this.compose.onBodyJsonChange(bodyJson);
  }

  onBodyTextChange(message: string): void {
    this.compose.onBodyTextChange(message);
  }

  private readonly convexAuthSettled = injectConvexAuthSettled();

  readonly reminderAudienceQuery = injectQuery(
    api.events.reminders.getTicketReminderAudience,
    () => {
      if (!this.convexAuthSettled()) return skipToken;
      const eventId = this.eventId();
      return eventId ? {eventId: eventId as Id<'events'>} : skipToken;
    },
  );

  readonly reminderAudience = computed(
    () => this.reminderAudienceQuery.data() ?? null,
  );
  readonly isLoadingReminderAudience = computed(
    () => !this.convexAuthSettled() || this.reminderAudienceQuery.isLoading(),
  );

  readonly reminderSubjectLength = this.compose.subjectLength;
  readonly reminderMessageLength = this.compose.messageLength;
  readonly reminderSubjectTrimmed = this.compose.subjectTrimmed;
  readonly reminderMessageTrimmed = this.compose.messageTrimmed;

  readonly reminderRecipientCount = computed(
    () => this.reminderAudience()?.recipientCount ?? 0,
  );
  readonly reminderAudienceError = computed(() => {
    return this.reminderAudienceQuery.error()
      ? "couldn't load the reminder audience. refresh to try again"
      : null;
  });
  readonly reminderMissingCommunity = computed(
    () => this.reminderAudience()?.missingOrganizer ?? false,
  );
  readonly hasReminderLengthErrors = this.compose.hasLengthErrors;
  readonly isSendReminderDisabled = computed(
    () =>
      !this.eventId() ||
      this.isSendingTicketReminder() ||
      // Block send while an inline image is still uploading, so the send can't
      // race ahead of (and drop) the image the organizer just added.
      (this.bodyEditor()?.isUploadingImage() ?? false) ||
      this.isLoadingReminderAudience() ||
      !!this.reminderAudienceError() ||
      this.reminderMissingCommunity() ||
      this.reminderRecipientCount() === 0 ||
      this.compose.isComposeInvalid(),
  );

  readonly isSendingTicketReminder = signal(false);

  openSendTicketReminderConfirm(): void {
    if (this.isSendReminderDisabled()) return;

    const eventId = this.eventId();
    const recipientCount = this.reminderRecipientCount();
    const recipientLabel = recipientCount === 1 ? 'recipient' : 'recipients';
    const title = this.eventTitle();
    const description = title
      ? `Send this reminder to ${recipientCount} ${recipientLabel} for "${title}"?`
      : `Send this reminder to ${recipientCount} ${recipientLabel}?`;

    this.dialogService.create({
      zTitle: 'Send Ticket Reminder',
      zDescription: description,
      zOkText: 'Send Reminder',
      zCancelText: 'Cancel',
      zOnOk: async () => {
        await this.sendTicketReminder(eventId);
      },
    });
  }

  private async sendTicketReminder(eventId: string): Promise<void> {
    if (this.isSendingTicketReminder()) return;

    const subject = this.reminderSubjectTrimmed();
    const message = this.reminderMessageTrimmed();
    const bodyJson = this.reminderFormModel().bodyJson;
    if (!subject || !message) return;

    this.isSendingTicketReminder.set(true);
    try {
      // Backend re-derives the canonical plaintext from bodyJson; the trimmed
      // message is sent as a best-effort fallback for the text part.
      const result = await this.adminEventsService.sendTicketPurchaseReminder(
        eventId,
        subject,
        message,
        bodyJson,
      );
      const label = result.recipientCount === 1 ? 'recipient' : 'recipients';
      toast.success(`Reminder sent to ${result.recipientCount} ${label}`);
      this.resetComposeState();
      this.dataChanged.emit();
    } catch (error) {
      logger.error('Failed to send ticket reminder', error);
      const messageText =
        extractErrorMessage(error) || 'Failed to send ticket reminder';
      toast.error(messageText);
    } finally {
      this.isSendingTicketReminder.set(false);
    }
  }

  /** Clears the editor document and compose fields after a successful send. */
  private resetComposeState(): void {
    this.compose.reset(this.bodyEditor());
  }
}
