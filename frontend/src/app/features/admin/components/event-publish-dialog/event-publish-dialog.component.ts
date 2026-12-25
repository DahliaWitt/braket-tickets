import {
  Component,
  ChangeDetectionStrategy,
  signal,
  computed,
  inject,
  DestroyRef,
} from '@angular/core';
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import {type Id} from '@convex/_generated/dataModel';
import {api} from '@convex/_generated/api';
import {injectConvexAuthReady} from '@/core/utils/convex-auth-ready';
import {injectQuery, skipToken} from 'convex-angular';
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

function formatLocalDateInput(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseLocalDateInput(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(year, month - 1, day);

  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day
  ) {
    return null;
  }

  return parsed;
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
              type="time"
              aria-label="Announcement time"
              [value]="scheduledTime()"
              (input)="onScheduledTimeChange($event)"
              class="w-full rounded border border-border px-3 py-2 font-mono text-sm text-foreground"
              data-testid="schedule-time"
            />
            <p class="font-mono text-xs text-muted-foreground">
              Timezone: {{ userTimezone }}
            </p>
          </div>
        }
      </div>

      @if (
        announcementChoice() === 'now' || announcementChoice() === 'scheduled'
      ) {
        @if (isRecipientCountPending()) {
          <p class="animate-pulse font-mono text-sm text-muted-foreground">
            Counting opted-in members...
          </p>
        } @else {
          <p
            class="font-mono text-sm text-muted-foreground"
            data-testid="recipient-count"
          >
            {{ recipientCount.data()?.count ?? 0 }} opted-in member{{
              (recipientCount.data()?.count ?? 0) !== 1 ? 's' : ''
            }}
            will receive this.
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
          [zDisabled]="isAnnouncementStatusPending() || !announcementChoice()"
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
  private readonly convexAuthReady = injectConvexAuthReady();
  protected readonly dialogRef =
    inject<BraDialogRef<EventPublishDialogComponent, PublishedEvent>>(
      BraDialogRef,
    );

  readonly announcementStatus = injectQuery(
    api.marketing.emails.getAnnouncementStatus,
    () =>
      this.convexAuthReady() && this.data.eventId
        ? {eventId: this.data.eventId}
        : skipToken,
  );
  protected readonly lastSent = computed(
    () => this.announcementStatus.data()?.lastSent ?? null,
  );
  protected readonly isAnnouncementStatusPending = computed(() => {
    if (!this.data.eventId) return false;
    if (!this.convexAuthReady()) return true;
    const status = this.announcementStatus.status();
    return status === 'pending' || status === 'skipped';
  });
  protected readonly announcementSentText = announcementSentText;
  protected readonly pickedChoice = signal<'skip' | 'now' | 'scheduled' | null>(
    null,
  );
  readonly announcementChoice = computed(() => {
    const picked = this.pickedChoice();
    if (
      this.announcementStatus.error() ||
      this.isAnnouncementStatusPending()
    ) {
      return picked;
    }
    return picked ?? (this.lastSent() ? 'skip' : 'now');
  });
  readonly scheduledDate = signal<Date | null>(null);
  readonly scheduledTime = signal<string>('12:00');

  readonly userTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  /** ISO date string for the date input's [value] binding, or empty string if unset */
  readonly scheduledDateIso = computed(() => {
    const d = this.scheduledDate();
    return d ? formatLocalDateInput(d) : '';
  });

  // ── Convex ──────────────────────────────────────────────────────────
  readonly recipientCount = injectQuery(
    api.marketing.emails.getRecipientCount,
    () => {
      if (!this.convexAuthReady()) return skipToken;
      const {eventId, communityId} = this.data;
      if (eventId) {
        return {eventId};
      }

      if (!communityId) return skipToken;
      return {
        organizerId: communityId as Id<'organizers'>,
      };
    },
  );
  protected readonly isRecipientCountPending = computed(() => {
    if (!this.data.eventId && !this.data.communityId) return false;
    if (!this.convexAuthReady()) return true;
    const status = this.recipientCount.status();
    return status === 'pending' || status === 'skipped';
  });

  confirmPublish(): void {
    const choice = this.announcementChoice();
    if (!choice) return;
    if (choice === 'scheduled') {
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
    const date = this.scheduledDate();
    const time = this.scheduledTime();
    if (!date || !time) return null;
    const [hours, minutes] = time.split(':').map(Number);
    const d = new Date(date);
    d.setHours(hours, minutes, 0, 0);
    return d.getTime();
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
