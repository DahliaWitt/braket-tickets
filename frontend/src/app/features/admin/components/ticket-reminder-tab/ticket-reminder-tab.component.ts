import {DatePipe} from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  resource,
  signal,
  viewChild,
} from '@angular/core';
import {FormField} from '@angular/forms/signals';
import {RichTextEditorComponent} from '../rich-text-editor/rich-text-editor.component';
import {toast} from 'ngx-sonner';
import {
  injectConvex,
  injectMutation,
  injectQuery,
  skipToken,
} from 'convex-angular';
import {injectConvexAuthSettled} from '@/core/utils/convex-auth-ready';
import {AdminEventsService} from '@/features/admin/services/admin-events.service';
import {ADMIN_DATETIME} from '@/features/admin/utils/date-formats';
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
import {safeResourceValue} from '@/utils/resource';

@Component({
  selector: 'app-ticket-reminder-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DatePipe,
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
  protected readonly ADMIN_DATETIME = ADMIN_DATETIME;

  private readonly convex = injectConvex();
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

  private readonly latestReminderQuery = injectQuery(
    api.events.reminders.getLatestTicketReminder,
    () => {
      if (!this.convexAuthSettled()) return skipToken;
      const eventId = this.eventId();
      return eventId ? {eventId: eventId as Id<'events'>} : skipToken;
    },
  );
  /** Live, so it follows a send while the emails go out. */
  readonly latestReminder = computed(
    () => this.latestReminderQuery.data() ?? null,
  );
  readonly latestReminderError = computed(() =>
    this.latestReminderQuery.error()
      ? "couldn't load the last reminder. refresh to try again"
      : null,
  );

  /** Changes when a send starts or finishes, not as its count goes up. */
  private readonly latestSendState = computed(() => {
    const latest = this.latestReminder();
    return latest ? `${latest._id}:${latest.status}` : null;
  });

  // The count is an action, not a live query: a large community takes several
  // reads. It runs again whenever a send starts or finishes.
  private readonly reminderAudienceResource = resource({
    params: () => {
      const eventId = this.eventId();
      if (
        !this.convexAuthSettled() ||
        !eventId ||
        this.latestReminderQuery.isLoading()
      ) {
        return undefined;
      }
      return {eventId, sendState: this.latestSendState()};
    },
    loader: async ({params}) => {
      try {
        return await this.convex.action(
          api.events.reminders.getTicketReminderAudience,
          {eventId: params.eventId as Id<'events'>},
        );
      } catch (error) {
        logger.error('Failed to load ticket reminder audience', error);
        throw error;
      }
    },
  });

  readonly reminderAudience = computed(
    () => safeResourceValue(this.reminderAudienceResource) ?? null,
  );
  readonly isLoadingReminderAudience = computed(
    () =>
      !this.convexAuthSettled() ||
      this.latestReminderQuery.isLoading() ||
      this.reminderAudienceResource.isLoading(),
  );
  /** People the latest reminder should have reached but did not. */
  readonly missedCount = computed(
    () => this.reminderAudience()?.missedCount ?? null,
  );

  readonly reminderSubjectLength = this.compose.subjectLength;
  readonly reminderMessageLength = this.compose.messageLength;
  readonly reminderSubjectTrimmed = this.compose.subjectTrimmed;
  readonly reminderMessageTrimmed = this.compose.messageTrimmed;

  readonly reminderRecipientCount = computed(
    () => this.reminderAudience()?.recipientCount ?? 0,
  );
  readonly reminderAudienceError = computed(() => {
    return this.reminderAudienceResource.error()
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
      if (result.outcome === 'duplicate') {
        toast.error(
          'you already sent this subject in the last 24 hours. change the subject to send another reminder',
        );
        return;
      }
      toast.success('sending your reminder. follow its progress below');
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

  private readonly retryMutation = injectMutation(
    api.events.reminders.retryTicketPurchaseReminder,
  );
  readonly isRetrying = this.retryMutation.isLoading;

  async sendToMissed(): Promise<void> {
    const latest = this.latestReminder();
    if (latest?.status !== 'partial' || this.isRetrying()) return;
    try {
      await this.retryMutation.mutate({sendId: latest._id});
    } catch (error) {
      logger.error('Failed to retry ticket reminder', error);
      toast.error(
        extractErrorMessage(error) ||
          "couldn't send to the people we missed. try again",
      );
    }
  }

  /** Clears the editor document and compose fields after a successful send. */
  private resetComposeState(): void {
    this.compose.reset(this.bodyEditor());
  }
}
