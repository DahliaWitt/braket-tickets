import {computed, inject, signal} from '@angular/core';
import {form, maxLength, required} from '@angular/forms/signals';
import {
  MAX_TICKET_REMINDER_MESSAGE_LENGTH,
  MAX_TICKET_REMINDER_SUBJECT_LENGTH,
} from '@shared/constants';
import {EventsService} from '@/features/admin/services/events.service';
import {
  type RichTextEditorComponent,
  type RichTextImageUploadFn,
} from '@/features/admin/components/rich-text-editor/rich-text-editor.component';

export interface EmailComposeModel {
  subject: string;
  message: string;
  bodyJson: string;
}

/**
 * Shared compose state for organizer rich-text email tabs (broadcasts and
 * ticket reminders): signal form with subject/message caps, ProseMirror JSON
 * and plaintext mirroring, inline-image upload wiring, and reset helper.
 */
export function injectEmailComposeState() {
  const eventsService = inject(EventsService);

  const imageUpload: RichTextImageUploadFn = async (file, onProgress) => {
    const {storageId, url} = await eventsService.uploadRichTextImage(
      file,
      onProgress,
    );
    return {storageId, previewUrl: url};
  };

  const model = signal<EmailComposeModel>({
    subject: '',
    message: '',
    bodyJson: '',
  });

  const composeForm = form(model, (f) => {
    required(f.subject);
    required(f.message);
    maxLength(f.subject, MAX_TICKET_REMINDER_SUBJECT_LENGTH, {
      message: `Subject cannot exceed ${MAX_TICKET_REMINDER_SUBJECT_LENGTH} characters`,
    });
    maxLength(f.message, MAX_TICKET_REMINDER_MESSAGE_LENGTH, {
      message: `Message cannot exceed ${MAX_TICKET_REMINDER_MESSAGE_LENGTH} characters`,
    });
  });

  const subjectLength = computed(() => model().subject.length);
  const messageLength = computed(() => model().message.length);
  const subjectTrimmed = computed(() => model().subject.trim());
  const messageTrimmed = computed(() => model().message.trim());
  const hasLengthErrors = computed(
    () =>
      subjectLength() > MAX_TICKET_REMINDER_SUBJECT_LENGTH ||
      messageLength() > MAX_TICKET_REMINDER_MESSAGE_LENGTH,
  );
  const isComposeInvalid = computed(
    () =>
      hasLengthErrors() ||
      composeForm().invalid() ||
      !subjectTrimmed() ||
      !messageTrimmed(),
  );

  const onBodyJsonChange = (bodyJson: string): void => {
    model.update((current) => ({...current, bodyJson}));
  };

  const onBodyTextChange = (message: string): void => {
    model.update((current) => ({...current, message}));
  };

  const reset = (editor?: RichTextEditorComponent): void => {
    // reset() also invalidates any in-flight image upload so a late insert
    // cannot land in the cleared draft.
    editor?.reset();
    model.set({subject: '', message: '', bodyJson: ''});
  };

  return {
    imageUpload,
    model,
    form: composeForm,
    subjectLength,
    messageLength,
    subjectTrimmed,
    messageTrimmed,
    hasLengthErrors,
    isComposeInvalid,
    onBodyJsonChange,
    onBodyTextChange,
    reset,
  };
}
