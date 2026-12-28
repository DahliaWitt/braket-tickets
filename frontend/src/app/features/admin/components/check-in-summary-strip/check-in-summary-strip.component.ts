import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import {injectQuery, skipToken} from 'convex-angular';
import {injectConvexAuthSettled} from '@/core/utils/convex-auth-ready';
import {api} from '@convex/_generated/api';
import {type Id} from '@convex/_generated/dataModel';
import {logger} from '@/utils/logger';
import {EVENT_DATE_TIME_ZONE} from '@/utils/event-date-format';

export type CheckInMode = 'pre-event' | 'door-rush' | 'post-event';

function relativeTime(timestamp: number): string {
  const seconds = Math.floor((Date.now() - timestamp) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function formatHour(timestampMs: number): string {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: EVENT_DATE_TIME_ZONE,
    hour: 'numeric',
    hour12: true,
  });
  const partsFor = (value: number) => formatter.formatToParts(new Date(value));
  const part = (
    parts: Intl.DateTimeFormatPart[],
    type: Intl.DateTimeFormatPartTypes,
  ): string => parts.find((candidate) => candidate.type === type)?.value ?? '';
  const startParts = partsFor(timestampMs);
  const endParts = partsFor(timestampMs + 60 * 60 * 1000);
  const start = part(startParts, 'hour');
  const end = part(endParts, 'hour');
  const startSuffix = part(startParts, 'dayPeriod');
  const endSuffix = part(endParts, 'dayPeriod');
  return endSuffix === startSuffix
    ? `${start}–${end} ${endSuffix}`
    : `${start} ${startSuffix} – ${end} ${endSuffix}`;
}

@Component({
  selector: 'app-check-in-summary-strip',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="flex flex-wrap items-center gap-0"
      role="region"
      aria-label="Check-in summary"
    >
      <!-- Dominant check-in rate numeral -->
      <div
        class="flex flex-col items-center justify-center border-r border-border/40 pr-6"
        data-testid="checkin-rate-block"
      >
        <span
          class="font-display text-5xl leading-none font-bold tracking-tight text-foreground sm:text-6xl"
          data-testid="checkin-rate"
          aria-label="Check-in rate"
          >{{ rateDisplay() }}</span
        >
        <span
          class="mt-1 font-mono text-2xs tracking-widest text-muted-foreground lowercase"
        >
          CHECKED IN
        </span>
      </div>

      <!-- Supporting stats -->
      <div class="flex flex-wrap items-stretch divide-x divide-border/40">
        <!-- Total scanned / total active -->
        <div class="flex flex-col items-center justify-center px-5 py-2">
          <span
            class="font-mono text-lg font-semibold text-foreground tabular-nums"
            data-testid="checkin-scanned"
            >{{ summary()?.checkedIn ?? 0 }}</span
          >
          <span
            class="mt-0.5 font-mono text-2xs tracking-widest text-muted-foreground lowercase"
          >
            of {{ summary()?.totalActive ?? 0 }}
          </span>
          <span
            class="font-mono text-2xs tracking-widest text-muted-foreground lowercase"
            >SCANNED</span
          >
        </div>

        <!-- Last scan relative time -->
        <div class="flex flex-col items-center justify-center px-5 py-2">
          @if (summary()?.lastCheckInAt) {
            <span
              class="font-mono text-sm text-foreground tabular-nums"
              data-testid="checkin-last-scan"
              aria-label="Last scan time"
              >{{ lastScanRelative() }}</span
            >
          } @else {
            <span
              class="font-mono text-sm text-muted-foreground"
              data-testid="checkin-last-scan"
              aria-label="Last scan time"
              >—</span
            >
          }
          <span
            class="mt-0.5 font-mono text-2xs tracking-widest text-muted-foreground lowercase"
          >
            LAST SCAN
          </span>
        </div>

        <!-- Peak hour — post-event mode only -->
        @if (mode() === 'post-event') {
          <div class="flex flex-col items-center justify-center px-5 py-2">
            @if (postMortem()?.peakHourStartsAt) {
              <span
                class="font-mono text-sm text-foreground lowercase tabular-nums"
                data-testid="checkin-peak-hour"
                aria-label="Peak check-in hour"
                >{{ formatHour(postMortem()!.peakHourStartsAt!) }}</span
              >
              <span class="mt-0.5 font-mono text-2xs text-muted-foreground">
                {{ postMortem()?.peakHourCount ?? 0 }} scans
              </span>
            } @else {
              <span
                class="font-mono text-sm text-muted-foreground"
                data-testid="checkin-peak-hour"
                aria-label="Peak check-in hour"
                >—</span
              >
            }
            <span
              class="mt-0.5 font-mono text-2xs tracking-widest text-muted-foreground lowercase"
            >
              PEAK HOUR
            </span>
          </div>
        }
      </div>
    </div>
  `,
})
export class CheckInSummaryStripComponent {
  readonly eventId = input.required<Id<'events'>>();
  readonly mode = input.required<CheckInMode>();

  private readonly convexAuthSettled = injectConvexAuthSettled();

  private readonly summaryQuery = injectQuery(
    api.events.analytics.getEventCheckInSummary,
    () => (this.convexAuthSettled() ? {eventId: this.eventId()} : skipToken),
    {
      onError: (err) => {
        logger.error(
          '[CheckInSummaryStrip] Failed to load check-in summary',
          err,
        );
      },
    },
  );

  private readonly postMortemQuery = injectQuery(
    api.events.analytics.getEventCheckInPostMortem,
    () =>
      this.convexAuthSettled() && this.mode() === 'post-event'
        ? {eventId: this.eventId()}
        : skipToken,
    {
      onError: (err) => {
        logger.error(
          '[CheckInSummaryStrip] Failed to load check-in post-mortem',
          err,
        );
      },
    },
  );

  readonly summary = computed(() => this.summaryQuery.data() ?? null);
  readonly postMortem = computed(() => this.postMortemQuery.data() ?? null);

  readonly rateDisplay = computed(() => {
    const s = this.summary();
    if (!s) return '—';
    return `${Math.round(s.rate * 100)}%`;
  });

  readonly lastScanRelative = computed(() => {
    const s = this.summary();
    if (!s?.lastCheckInAt) return null;
    return relativeTime(s.lastCheckInAt);
  });

  readonly formatHour = formatHour;
}
