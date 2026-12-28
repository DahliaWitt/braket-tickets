import {DatePipe} from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import {
  injectAction,
  injectMutation,
  injectQueries,
  skipToken,
} from 'convex-angular';
import {type FunctionReturnType} from 'convex/server';
import {injectConvexAuthSettled} from '@/core/utils/convex-auth-ready';
import {toast} from 'ngx-sonner';
import {api} from '@convex/_generated/api';
import {type Id} from '@convex/_generated/dataModel';
import {extractConvexErrorMessage} from '@/core/utils/error-message.utils';
import {BraAlertDialogService} from '@ui/components/composites/alert-dialog/alert-dialog.service';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardCardComponent} from '@ui/components/primitives/card/card.component';
import {ZardInputDirective} from '@ui/components/primitives/input/input.directive';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {logger} from '@/utils/logger';
import {readInputValue} from '@ui/utils/dom-event';
import {announcementSentText} from '@/features/admin/utils/announcement-sent-text';
import {ADMIN_DATETIME} from '@/features/admin/utils/date-formats';
import {
  buildLocalScheduledForMs,
  formatLocalDateInput,
  getDefaultScheduleState,
  getScheduleStateForTimestamp,
  parseLocalDateInput,
} from '@/features/admin/utils/marketing-schedule.utils';

function humanizeMarketingError(
  message: string | null,
  fallback: string,
): string {
  if (!message) return fallback;

  const knownMessages: Record<string, string> = {
    already_sent: 'This marketing announcement has already been sent.',
    not_scheduled: 'This marketing announcement is no longer scheduled.',
    record_not_found: 'Marketing announcement not found.',
    scheduled_too_far: 'Choose a send time within the next 90 days.',
    scheduled_too_soon: 'Choose a send time at least 1 minute from now.',
  };

  return knownMessages[message] ?? fallback;
}

@Component({
  selector: 'app-marketing-announcement-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {class: 'block'},
  imports: [
    DatePipe,
    ZardButtonComponent,
    ZardCardComponent,
    ZardIconComponent,
    ZardInputDirective,
  ],
  template: `
    <z-card
      class="border-border bg-card/80 py-0 [&>[data-slot=card-content]]:p-6"
      data-testid="marketing-announcement-card"
    >
      <div class="space-y-4">
        <div>
          <p class="mono-label text-xs text-muted-foreground">
            Marketing Announcement
          </p>
          <p class="font-mono text-xs text-muted-foreground">
            Notify vetted, opted-in community members about this event.
          </p>
        </div>

        @if (statusError()) {
          <p
            class="font-mono text-xs text-destructive-text"
            data-testid="marketing-announcement-error"
            role="alert"
          >
            {{ statusError() }}
          </p>
        } @else if (isLoadingAnnouncementStatus()) {
          <p
            class="font-mono text-xs text-muted-foreground"
            data-testid="marketing-announcement-loading"
          >
            Loading announcement status...
          </p>
        } @else if (announcementStatus(); as status) {
          <div
            class="space-y-2 rounded-lg border border-border/60 bg-muted/40 p-4"
            data-testid="marketing-announcement-status-card"
          >
            <div class="flex items-center justify-between gap-3">
              <div class="flex items-center gap-2">
                <z-icon
                  [zType]="
                    status.status === 'sent'
                      ? 'badge-check'
                      : status.status === 'scheduled' ||
                          status.status === 'sending'
                        ? 'clock'
                        : status.status === 'partial'
                          ? 'triangle-alert'
                          : 'circle-x'
                  "
                  class="h-4 w-4"
                />
                <p
                  class="text-sm font-medium text-foreground"
                  data-testid="marketing-announcement-status"
                >
                  {{
                    status.status === 'scheduled'
                      ? 'Scheduled'
                      : status.status === 'sending'
                        ? 'Sending'
                        : status.status === 'sent'
                          ? 'Sent'
                          : status.status === 'partial'
                            ? 'Partially sent'
                            : 'Cancelled'
                  }}
                </p>
              </div>
              <span
                class="font-mono text-2xs tracking-widest lowercase"
                [class.text-success]="status.status === 'sent'"
                [class.text-primary]="
                  status.status === 'scheduled' || status.status === 'sending'
                "
                [class.text-warning]="status.status === 'partial'"
                [class.text-muted-foreground]="status.status === 'cancelled'"
              >
                {{ status.status }}
              </span>
            </div>

            @if (status.status === 'scheduled') {
              <p
                class="font-mono text-xs text-muted-foreground lowercase"
                data-testid="marketing-announcement-scheduled-for"
              >
                Sends {{ status.scheduledFor | date: ADMIN_DATETIME }}
              </p>
            }

            @if (status.status === 'sending') {
              <p
                class="font-mono text-xs text-muted-foreground"
                data-testid="marketing-announcement-sending"
              >
                Sending announcement now. {{ status.recipientCount ?? 0 }} sent
                so far.
              </p>
            }

            @if (status.status === 'partial') {
              <p
                role="alert"
                class="font-mono text-xs text-warning"
                data-testid="marketing-announcement-partial"
              >
                Sent to {{ status.recipientCount ?? 0 }} recipient{{
                  (status.recipientCount ?? 0) === 1 ? '' : 's'
                }}, but {{ status.failedBatchCount ?? 1 }} batch{{
                  (status.failedBatchCount ?? 1) === 1 ? '' : 'es'
                }}
                failed. Check logs before resending.
              </p>
            }

            @if (status.status === 'sent' || status.status === 'partial') {
              @if (status.status === 'sent') {
                <p
                  class="font-mono text-xs text-muted-foreground"
                  data-testid="marketing-announcement-sent-at"
                >
                  {{
                    announcementSentText(
                      status.sentAt ?? status.scheduledFor,
                      status.recipientCount
                    )
                  }}
                </p>
              }
              <div
                class="grid gap-2 font-mono text-2xs text-muted-foreground sm:grid-cols-2"
                data-testid="marketing-announcement-tracking"
              >
                <p>
                  Opens {{ status.uniqueOpenCount }}
                  @if (status.recipientCount !== undefined) {
                    / {{ status.recipientCount }}
                  }
                  · {{ status.totalOpenCount }} total
                </p>
                <p>
                  Clicks {{ status.uniqueClickCount }}
                  @if (status.recipientCount !== undefined) {
                    / {{ status.recipientCount }}
                  }
                  · {{ status.totalClickCount }} total
                </p>
              </div>
              <p
                class="text-2xs text-muted-foreground"
                data-testid="marketing-announcement-tracking-disclaimer"
              >
                Open and click metrics are directional. Link scanners and
                privacy proxies can inflate them.
              </p>
            }

            @if (status.status === 'cancelled') {
              <p
                class="font-mono text-xs text-muted-foreground"
                data-testid="marketing-announcement-cancelled"
              >
                The last scheduled announcement was cancelled.
              </p>
            }

            @if (
              status.status !== 'sent' &&
                status.status !== 'sending' &&
                status.status !== 'partial' &&
                status.lastSent;
              as sent
            ) {
              <p
                class="flex items-center gap-2 pt-2 text-sm font-medium text-foreground"
              >
                <z-icon zType="badge-check" class="h-4 w-4" />
                Already sent
              </p>
              <p class="font-mono text-xs text-muted-foreground">
                {{ announcementSentText(sent.sentAt, sent.recipientCount) }}
              </p>
            }
          </div>
        } @else {
          <p
            class="font-mono text-xs text-muted-foreground"
            data-testid="marketing-announcement-empty"
          >
            No marketing announcement is scheduled yet.
          </p>
        }

        @if (hasTrustLinks()) {
          <fieldset class="space-y-2" data-testid="audience-scope-fieldset">
            <legend class="mono-label text-2xs text-muted-foreground">
              send to
            </legend>
            <label
              class="flex cursor-pointer items-center gap-2 text-sm text-foreground"
            >
              <input
                type="radio"
                name="audienceScope"
                value="community"
                [checked]="audienceScope() === 'community'"
                (change)="audienceScope.set('community')"
                class="accent-primary"
              />
              My community
            </label>
            <label
              class="flex cursor-pointer items-center gap-2 text-sm text-foreground"
            >
              <input
                type="radio"
                name="audienceScope"
                value="community_and_trusted"
                [checked]="audienceScope() === 'community_and_trusted'"
                (change)="audienceScope.set('community_and_trusted')"
                class="accent-primary"
              />
              My community + trusted communities
            </label>
          </fieldset>
        }

        @if (recipientCountError()) {
          <div class="flex flex-wrap items-center gap-2">
            <p
              class="font-mono text-xs text-destructive-text"
              data-testid="marketing-recipient-error"
              role="alert"
            >
              {{ recipientCountError() }}
            </p>
            <button
              z-button
              zType="ghost"
              zSize="sm"
              type="button"
              (click)="retryRecipientCount()"
              data-testid="marketing-recipient-retry"
            >
              Try again
            </button>
          </div>
        } @else if (isLoadingRecipientCount()) {
          <p
            class="font-mono text-xs text-muted-foreground"
            data-testid="marketing-recipient-loading"
          >
            Counting opted-in members...
          </p>
        } @else if (recipientCountState(); as audience) {
          <p
            class="font-mono text-xs text-muted-foreground"
            data-testid="marketing-recipient-count"
          >
            {{ audience.count }} opted-in member{{
              audience.count === 1 ? '' : 's'
            }}
            will receive this.
          </p>
          @if (
            audienceScope() === 'community_and_trusted' &&
            audience.trustLinkedCount
          ) {
            <p
              class="text-xs text-muted-foreground"
              data-testid="marketing-recipient-breakdown"
            >
              {{ audience.directCount }} from your community +
              {{ audience.trustLinkedCount }} via trusted communities
            </p>
          }
        }

        @if (canManageAnnouncement()) {
          <div class="grid gap-3 md:grid-cols-[1fr_1fr_auto]">
            <div class="space-y-1.5">
              <label
                for="marketing-schedule-date"
                class="mono-label block pl-1 text-2xs text-muted-foreground"
                data-testid="marketing-schedule-date-label"
                >send date</label
              >
              <input
                id="marketing-schedule-date"
                type="date"
                zInput
                [value]="scheduledDateIso()"
                (change)="onScheduledDateChange($event)"
                class="w-full"
                data-testid="marketing-schedule-date"
              />
            </div>
            <div class="space-y-1.5">
              <label
                for="marketing-schedule-time"
                class="mono-label block pl-1 text-2xs text-muted-foreground"
                data-testid="marketing-schedule-time-label"
                >send time</label
              >
              <input
                id="marketing-schedule-time"
                type="time"
                zInput
                [value]="scheduledTime()"
                (input)="onScheduledTimeChange($event)"
                class="w-full"
                data-testid="marketing-schedule-time"
              />
            </div>
            <button
              z-button
              zType="outline"
              type="button"
              (click)="scheduleForLater()"
              [zDisabled]="isScheduleDisabled()"
              data-testid="marketing-schedule-submit"
              class="w-full self-end border-primary/50 text-primary hover:bg-primary/10 md:w-auto"
            >
              {{ isScheduled() ? 'Reschedule' : 'Schedule' }}
            </button>
          </div>

          <div class="flex flex-wrap gap-3">
            <button
              z-button
              zType="outline"
              zSize="sm"
              type="button"
              (click)="queueNow()"
              [zDisabled]="isQueueNowDisabled()"
              data-testid="marketing-queue-now"
              class="border-primary/50 text-primary hover:bg-primary/10"
            >
              <z-icon zType="send" class="mr-2 h-4 w-4" />
              {{ isScheduled() ? 'Queue instead' : 'Queue now' }}
            </button>

            @if (isScheduled()) {
              <button
                z-button
                zType="ghost"
                zSize="sm"
                type="button"
                (click)="cancelScheduledAnnouncement()"
                [zDisabled]="isActionLoading()"
                data-testid="marketing-cancel-scheduled"
                class="text-destructive-text hover:text-destructive-text"
              >
                Cancel scheduled send
              </button>
            }
          </div>

          <p class="font-mono text-2xs text-muted-foreground lowercase">
            Timezone: {{ userTimezone }}
          </p>
        }
      </div>
    </z-card>
  `,
})
export class MarketingAnnouncementCardComponent {
  protected readonly ADMIN_DATETIME = ADMIN_DATETIME;
  protected readonly announcementSentText = announcementSentText;

  private readonly cancelAnnouncementMutation = injectMutation(
    api.marketing.emails.cancelAnnouncement,
  );
  private readonly scheduleAnnouncementMutation = injectMutation(
    api.marketing.emails.scheduleAnnouncement,
  );
  private readonly getRecipientCountAction = injectAction(
    api.marketing.emails.getRecipientCount,
  );
  private readonly recipientCountAttempt = signal(0);
  private readonly loadedRecipientCount = signal<{
    key: string;
    data: FunctionReturnType<typeof api.marketing.emails.getRecipientCount>;
  } | null>(null);
  private readonly failedRecipientCountKey = signal<string | null>(null);
  private readonly convexAuthSettled = injectConvexAuthSettled();
  private readonly alertDialog = inject(BraAlertDialogService);
  private readonly destroyRef = inject(DestroyRef);

  readonly eventId = input.required<string>();
  readonly organizerId = input<string | null>(null);
  readonly dataChanged = output<void>();

  readonly userTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  private readonly defaultScheduleState = getDefaultScheduleState();
  readonly scheduledDate = signal<Date | null>(this.defaultScheduleState.date);
  readonly scheduledTime = signal(this.defaultScheduleState.time);
  readonly audienceScope = signal<'community' | 'community_and_trusted'>(
    'community',
  );
  private readonly isConfirmingAudience = signal(false);
  readonly isActionLoading = computed(
    () =>
      this.isConfirmingAudience() ||
      this.cancelAnnouncementMutation.isLoading() ||
      this.scheduleAnnouncementMutation.isLoading(),
  );
  private readonly lastSyncedScheduleKey = signal<string | null>(null);

  readonly scheduledDateIso = computed(() => {
    const current = this.scheduledDate();
    return current ? formatLocalDateInput(current) : '';
  });

  readonly queries = injectQueries(() => {
    const authSettled = this.convexAuthSettled();
    const eventId = authSettled ? this.eventId() || null : null;
    const organizerId = authSettled ? this.organizerId() || null : null;
    return {
      hasTrustLinks: organizerId
        ? {
            query: api.communities.trust_links.hasOutgoing,
            args: {
              organizerId: organizerId as Id<'organizers'>,
            },
          }
        : skipToken,
      announcementStatus: eventId
        ? {
            query: api.marketing.emails.getAnnouncementStatus,
            args: {eventId: eventId as Id<'events'>},
          }
        : skipToken,
    };
  });

  private readonly currentAudienceKey = computed(() => {
    if (!this.convexAuthSettled()) return null;
    const eventId = this.eventId() || null;
    return eventId ? `${eventId}:${this.audienceScope()}` : null;
  });

  readonly recipientCountState = computed(() => {
    const key = this.currentAudienceKey();
    const loaded = this.loadedRecipientCount();
    return key && loaded?.key === key ? loaded.data : null;
  });
  private readonly recipientCountFailed = computed(() => {
    const key = this.currentAudienceKey();
    return key !== null && this.failedRecipientCountKey() === key;
  });
  readonly announcementStatus = computed(
    () => this.queries.results().announcementStatus ?? null,
  );
  readonly isLoadingRecipientCount = computed(() => {
    if (!this.convexAuthSettled()) return true;
    const key = this.currentAudienceKey();
    if (!key) return false;
    return this.recipientCountState() === null && !this.recipientCountFailed();
  });
  readonly isLoadingAnnouncementStatus = computed(
    () =>
      !this.convexAuthSettled() ||
      this.queries.statuses().announcementStatus === 'pending',
  );

  readonly hasTrustLinks = computed(
    () => this.queries.results().hasTrustLinks === true,
  );

  readonly recipientCountError = computed(() => {
    return this.recipientCountFailed()
      ? "Couldn't load the recipient count for this audience, so sending is disabled until it loads."
      : null;
  });

  readonly statusError = computed(() => {
    return this.queries.errors().announcementStatus
      ? "couldn't load the announcement status. refresh to try again"
      : null;
  });

  readonly hasResolvedAnnouncementStatus = computed(
    () => !this.isLoadingAnnouncementStatus() && this.statusError() === null,
  );
  readonly isScheduled = computed(
    () => this.announcementStatus()?.status === 'scheduled',
  );
  readonly canManageAnnouncement = computed(() => {
    const status = this.announcementStatus()?.status;
    return (
      this.hasResolvedAnnouncementStatus() &&
      status !== 'sent' &&
      status !== 'sending' &&
      status !== 'partial'
    );
  });

  readonly isScheduleDisabled = computed(() => {
    const audience = this.recipientCountState();
    return (
      this.isActionLoading() ||
      this.isLoadingRecipientCount() ||
      !this.scheduledDate() ||
      !this.scheduledTime() ||
      !audience ||
      audience.cappedAt500 ||
      audience.count === 0
    );
  });

  readonly isQueueNowDisabled = computed(() => {
    const audience = this.recipientCountState();
    return (
      this.isActionLoading() ||
      this.isLoadingRecipientCount() ||
      !audience ||
      audience.cappedAt500 ||
      audience.count === 0
    );
  });

  constructor() {
    effect((onCleanup) => {
      const authSettled = this.convexAuthSettled();
      const eventId = this.eventId() || null;
      const audienceScope = this.audienceScope();
      const audienceKey = this.currentAudienceKey();
      this.recipientCountAttempt();
      if (!authSettled || !eventId || !audienceKey) {
        this.loadedRecipientCount.set(null);
        this.failedRecipientCountKey.set(null);
        return;
      }

      let active = true;
      onCleanup(() => {
        active = false;
      });
      this.failedRecipientCountKey.set(null);
      void this.getRecipientCountAction
        .run({
          eventId: eventId as Id<'events'>,
          audienceScope,
        })
        .then((result) => {
          if (!active) return;
          this.loadedRecipientCount.set({key: audienceKey, data: result});
          this.failedRecipientCountKey.set(null);
        })
        .catch((error: unknown) => {
          if (!active) return;
          logger.error('Failed to load marketing recipient count', error);
          this.loadedRecipientCount.set(null);
          this.failedRecipientCountKey.set(audienceKey);
        });
    });

    effect(() => {
      if (!this.hasResolvedAnnouncementStatus()) return;

      const status = this.announcementStatus();
      const nextSyncKey = status
        ? `${status._id}:${status.status}:${status.scheduledFor}`
        : 'none';
      if (nextSyncKey === this.lastSyncedScheduleKey()) return;

      if (status?.status === 'scheduled') {
        const scheduleState = getScheduleStateForTimestamp(status.scheduledFor);
        this.scheduledDate.set(scheduleState.date);
        this.scheduledTime.set(scheduleState.time);
      } else {
        this.resetScheduleState();
      }

      this.lastSyncedScheduleKey.set(nextSyncKey);
    });
  }

  retryRecipientCount(): void {
    this.failedRecipientCountKey.set(null);
    this.recipientCountAttempt.update((attempt) => attempt + 1);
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

  async queueNow(): Promise<void> {
    const eventId = this.eventId();
    if (!eventId || !this.canManageAnnouncement() || this.isQueueNowDisabled())
      return;

    await this.scheduleAnnouncement(
      'now',
      this.isScheduled()
        ? 'Marketing announcement moved to the queue.'
        : 'Marketing announcement queued.',
    );
  }

  async scheduleForLater(): Promise<void> {
    const eventId = this.eventId();
    const scheduledFor = this.buildScheduledForMs();
    if (
      !eventId ||
      !this.canManageAnnouncement() ||
      this.isScheduleDisabled() ||
      scheduledFor === null
    )
      return;

    await this.scheduleAnnouncement(
      scheduledFor,
      this.isScheduled()
        ? 'Marketing announcement rescheduled.'
        : 'Marketing announcement scheduled.',
    );
  }

  async cancelScheduledAnnouncement(): Promise<void> {
    const status = this.announcementStatus();
    if (!status || status.status !== 'scheduled' || this.isActionLoading())
      return;

    try {
      await this.cancelAnnouncementMutation.mutate({
        eventMarketingEmailId: status._id,
      });
      toast.success('Scheduled marketing announcement cancelled.');
      this.dataChanged.emit();
    } catch (error) {
      logger.error('Failed to cancel marketing announcement', error);
      toast.error(
        humanizeMarketingError(
          extractConvexErrorMessage(error),
          'Failed to cancel the scheduled marketing announcement.',
        ),
      );
    }
  }

  buildScheduledForMs(): number | null {
    return buildLocalScheduledForMs(this.scheduledDate(), this.scheduledTime());
  }

  private resetScheduleState(): void {
    const defaultScheduleState = getDefaultScheduleState();
    this.scheduledDate.set(defaultScheduleState.date);
    this.scheduledTime.set(defaultScheduleState.time);
  }

  private confirmAudience(
    scheduledFor: number | 'now',
    description: string,
  ): Promise<boolean> {
    let unregister: (() => void) | undefined;
    return new Promise<boolean>((resolve) => {
      const dialog = this.alertDialog.confirm({
        zTitle:
          scheduledFor === 'now'
            ? 'Queue announcement now?'
            : 'Schedule announcement?',
        zDescription: description,
        zOkText: scheduledFor === 'now' ? 'Queue now' : 'Schedule',
        zMaskClosable: false,
        zOnOk: () => resolve(true),
        zOnCancel: () => resolve(false),
      });
      unregister = this.destroyRef.onDestroy(() => {
        dialog.close();
        resolve(false);
      });
    }).finally(() => unregister?.());
  }

  private async scheduleAnnouncement(
    scheduledFor: number | 'now',
    successMessage: string,
  ): Promise<void> {
    const eventId = this.eventId();
    const audienceScope = this.audienceScope();
    const count = this.recipientCountState();
    if (
      !eventId ||
      this.isActionLoading() ||
      this.isLoadingRecipientCount() ||
      !count ||
      count.cappedAt500 ||
      count.count === 0
    ) {
      return;
    }

    try {
      if (
        audienceScope === 'community_and_trusted' &&
        count.totalCount >= 50 &&
        count.trustLinkedCount > 0
      ) {
        this.isConfirmingAudience.set(true);
        let confirmed: boolean;
        try {
          confirmed = await this.confirmAudience(
            scheduledFor,
            `About ${count.totalCount} people will receive this announcement. That includes ${count.directCount} from your community and ${count.trustLinkedCount} via trusted communities.`,
          );
        } finally {
          this.isConfirmingAudience.set(false);
        }
        if (
          !confirmed ||
          this.destroyRef.destroyed ||
          this.eventId() !== eventId
        )
          return;
      }

      await this.scheduleAnnouncementMutation.mutate({
        eventId: eventId as Id<'events'>,
        scheduledFor:
          scheduledFor === 'now' ? Date.now() + 61_000 : scheduledFor,
        audienceScope,
      });
      toast.success(successMessage);
      this.dataChanged.emit();
    } catch (error) {
      logger.error('Failed to schedule marketing announcement', error);
      toast.error(
        humanizeMarketingError(
          extractConvexErrorMessage(error),
          'Failed to schedule the marketing announcement.',
        ),
      );
    }
  }
}
