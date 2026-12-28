import {
  Component,
  ChangeDetectionStrategy,
  type ElementRef,
  effect,
  signal,
  computed,
  inject,
  viewChild,
  DestroyRef,
  untracked,
} from '@angular/core';
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import {type Id} from '@convex/_generated/dataModel';
import {api} from '@convex/_generated/api';
import {injectAction, injectQuery, skipToken} from 'convex-angular';
import {injectConvexAuthSettled} from '@/core/utils/convex-auth-ready';
import {toast} from 'ngx-sonner';
import {readInputValue} from '@ui/utils/dom-event';
import {BraDialogRef} from '@ui/components/composites/dialog/dialog-ref';
import {
  BRA_MODAL_DATA,
  BraDialogService,
} from '@ui/components/composites/dialog/dialog.service';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {announcementSentText} from '@/features/admin/utils/announcement-sent-text';
import {
  buildLocalScheduledForMs,
  formatLocalDateInput,
  parseLocalDateInput,
} from '@/features/admin/utils/marketing-schedule.utils';
import {logger} from '@/utils/logger';
import {isRecord} from '@shared/type-guards';

interface EventPublishDialogData {
  eventId?: Id<'events'>;
  communityId: string;
}

export type PublishedEvent =
  {mode: 'skip'} | {mode: 'now'} | {mode: 'scheduled'; scheduledFor: number};

function isPublishedEvent(value: unknown): value is PublishedEvent {
  if (!isRecord(value)) return false;
  const mode = value['mode'];
  return (
    mode === 'skip' ||
    mode === 'now' ||
    (mode === 'scheduled' && Number.isFinite(value['scheduledFor']))
  );
}

@Component({
  selector: 'app-event-publish-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ZardButtonComponent, ZardIconComponent],
  template: `
    <div class="space-y-5" data-testid="publish-dialog">
      <div class="space-y-3 rounded-lg border border-border p-4">
        <p class="mono-label text-xs text-muted-foreground">
          Send announcement email
        </p>

        @if (announcementStatus.error()) {
          <p class="font-mono text-sm text-destructive-text" role="alert">
            Couldn't check for earlier announcements. One may already be sent or
            scheduled. Pick an option to publish.
          </p>
        } @else if (lastSent(); as sent) {
          <div
            class="space-y-1 rounded-lg border border-border/60 bg-muted/40 p-3"
          >
            <p
              class="flex items-center gap-2 text-sm font-medium text-foreground"
            >
              <z-icon zType="badge-check" class="h-4 w-4" />
              Already sent
            </p>
            <p
              class="font-mono text-xs text-muted-foreground"
              data-testid="announcement-last-sent"
            >
              {{ announcementSentText(sent.sentAt, sent.recipientCount) }}
            </p>
          </div>
        }

        <label
          class="flex cursor-pointer items-center gap-3"
          data-testid="announcement-skip-label"
        >
          <input
            type="radio"
            name="announcement"
            value="skip"
            [checked]="announcementChoice() === 'skip'"
            (change)="pickedChoice.set('skip')"
            class="accent-primary"
          />
          <span class="text-sm text-foreground">Don't send</span>
        </label>

        <label
          class="flex cursor-pointer items-center gap-3"
          data-testid="announcement-now-label"
        >
          <input
            type="radio"
            name="announcement"
            value="now"
            [checked]="announcementChoice() === 'now'"
            (change)="pickedChoice.set('now')"
            class="accent-primary"
          />
          <span class="text-sm text-foreground">Send now</span>
        </label>

        <label
          class="flex cursor-pointer items-center gap-3"
          data-testid="announcement-scheduled-label"
        >
          <input
            type="radio"
            name="announcement"
            value="scheduled"
            [checked]="announcementChoice() === 'scheduled'"
            (change)="pickedChoice.set('scheduled')"
            class="accent-primary"
          />
          <span class="text-sm text-foreground">Schedule for later</span>
        </label>

        @if (announcementChoice() === 'scheduled') {
          <div class="space-y-2 pl-7">
            <input
              type="date"
              aria-label="Announcement date"
              [value]="scheduledDateIso()"
              (change)="onScheduledDateChange($event)"
              class="w-full rounded border border-border px-3 py-2 font-mono text-sm text-foreground"
              data-testid="schedule-date"
            />
            <input
              #scheduleTimeInput
              type="time"
              aria-label="Announcement time"
              [value]="scheduledTime()"
              (blur)="onScheduledTimeChange($event)"
              class="w-full rounded border border-border px-3 py-2 font-mono text-sm text-foreground"
              data-testid="schedule-time"
            />
            <p class="font-mono text-xs text-muted-foreground lowercase">
              Timezone: {{ userTimezone }}
            </p>
          </div>
        }
      </div>

      @if (
        announcementChoice() === 'now' || announcementChoice() === 'scheduled'
      ) {
        @if (recipientCount.data(); as audience) {
          <p
            class="font-mono text-sm text-muted-foreground"
            data-testid="recipient-count"
          >
            {{ audience.count }} opted-in member{{
              audience.count === 1 ? '' : 's'
            }}
            will receive this.
          </p>
        } @else if (recipientCount.error()) {
          <div class="space-y-2">
            <p class="font-mono text-sm text-destructive-text" role="alert">
              Couldn't load how many members will get this. Try again, or pick
              "Don't send" to publish now.
            </p>
            <button
              type="button"
              z-button
              zType="outline"
              zSize="sm"
              (click)="loadRecipientCount()"
              data-testid="recipient-count-retry"
            >
              Try again
            </button>
          </div>
        } @else {
          <p class="animate-pulse font-mono text-sm text-muted-foreground">
            Counting opted-in members...
          </p>
        }
      }

      <div class="flex justify-end gap-3">
        <button
          type="button"
          z-button
          zType="outline"
          cdkFocusInitial
          (click)="dialogRef.close()"
          data-testid="publish-dialog-cancel"
        >
          Cancel
        </button>
        <button
          type="button"
          z-button
          [zDisabled]="!canPublish()"
          (click)="confirmPublish()"
          data-testid="publish-dialog-confirm"
        >
          Publish →
        </button>
      </div>
    </div>
  `,
})
export class EventPublishDialogComponent {
  private readonly data = inject<EventPublishDialogData>(BRA_MODAL_DATA);
  protected readonly convexAuthSettled = injectConvexAuthSettled();
  protected readonly dialogRef =
    inject<BraDialogRef<EventPublishDialogComponent, PublishedEvent>>(
      BraDialogRef,
    );

  readonly announcementStatus = injectQuery(
    api.marketing.emails.getAnnouncementStatus,
    () =>
      this.convexAuthSettled() && this.data.eventId
        ? {eventId: this.data.eventId}
        : skipToken,
  );
  /** Block publishing until we know whether an announcement already went out. */
  protected readonly isAnnouncementStatusPending = computed(
    () => !this.convexAuthSettled() || this.announcementStatus.isLoading(),
  );
  protected readonly lastSent = computed(
    () => this.announcementStatus.data()?.lastSent ?? null,
  );
  protected readonly announcementSentText = announcementSentText;
  protected readonly pickedChoice = signal<'skip' | 'now' | 'scheduled' | null>(
    null,
  );
  readonly announcementChoice = computed(() => {
    const picked = this.pickedChoice();
    if (this.announcementStatus.error()) return picked;
    return picked ?? (this.lastSent() ? 'skip' : 'now');
  });
  private readonly scheduleTimeInput =
    viewChild<ElementRef<HTMLInputElement>>('scheduleTimeInput');
  readonly scheduledDate = signal<Date | null>(null);
  readonly scheduledTime = signal<string>('12:00');

  readonly userTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  /** ISO date string for the date input's [value] binding, or empty string if unset */
  readonly scheduledDateIso = computed(() => {
    const d = this.scheduledDate();
    return d ? formatLocalDateInput(d) : '';
  });

  // ── Convex ──────────────────────────────────────────────────────────
  protected readonly recipientCount = injectAction(
    api.marketing.emails.getRecipientCount,
    {
      onError: (error) =>
        logger.error('Failed to load announcement recipient count', error),
    },
  );
  /** Sending needs a loaded recipient count. Publishing without a send doesn't. */
  protected readonly canPublish = computed(() => {
    const choice = this.announcementChoice();
    if (this.isAnnouncementStatusPending() || !choice) return false;
    return choice === 'skip' || this.recipientCount.isSuccess();
  });

  constructor() {
    effect(() => {
      if (this.convexAuthSettled()) untracked(() => this.loadRecipientCount());
    });
  }

  protected loadRecipientCount(): void {
    const {eventId, communityId} = this.data;
    void this.recipientCount
      .run(eventId ? {eventId} : {organizerId: communityId as Id<'organizers'>})
      .catch(() => undefined);
  }

  confirmPublish(): void {
    const choice = this.announcementChoice();
    if (!choice) return;
    if (choice === 'scheduled') {
      const timeInput = this.scheduleTimeInput()?.nativeElement;
      if (timeInput) {
        this.scheduledTime.set(timeInput.value);
      }
      const scheduledFor = this.buildScheduledForMs();
      if (!scheduledFor) {
        toast.error('Choose a valid send time before publishing.');
        return;
      }

      this.dialogRef.close({mode: 'scheduled', scheduledFor});
      return;
    }

    this.dialogRef.close({mode: choice});
  }

  onScheduledDateChange(event: Event): void {
    const value = readInputValue(event.target);
    if (value === null) return;
    this.scheduledDate.set(parseLocalDateInput(value));
  }

  onScheduledTimeChange(event: Event): void {
    const value = readInputValue(event.target);
    if (value === null) return;
    this.scheduledTime.set(value);
  }

  buildScheduledForMs(): number | null {
    return buildLocalScheduledForMs(this.scheduledDate(), this.scheduledTime());
  }
}

export function injectEventPublishDialog() {
  const dialog = inject(BraDialogService);
  const destroyRef = inject(DestroyRef);
  let ref: BraDialogRef<EventPublishDialogComponent> | null = null;
  destroyRef.onDestroy(() => ref?.close());

  return (
    data: EventPublishDialogData,
    onPublish: (event: PublishedEvent) => void,
  ): void => {
    if (ref) return;

    ref = dialog.create({
      zTitle: 'Publish this event?',
      zContent: EventPublishDialogComponent,
      zData: data,
      zHideFooter: true,
    });
    ref.afterClosed$
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe((result) => {
        ref = null;
        if (isPublishedEvent(result)) onPublish(result);
      });
  };
}
