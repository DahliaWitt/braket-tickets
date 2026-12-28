import {CurrencyPipe, DecimalPipe} from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  resource,
  signal,
} from '@angular/core';
import {injectConvex} from 'convex-angular';
import {api} from '@convex/_generated/api';
import {EmptyStateComponent} from '@ui/components/primitives/empty-state/empty-state.component';
import {ZardSkeletonComponent} from '@ui/components/primitives/skeleton/skeleton.component';
import {WeekChartComponent} from './week-chart.component';

const dayFormat = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
});

/**
 * App-wide totals for the root admin. Pick a week on either chart and every
 * number on the page switches to it.
 */
@Component({
  selector: 'app-admin-overview',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CurrencyPipe,
    DecimalPipe,
    EmptyStateComponent,
    WeekChartComponent,
    ZardSkeletonComponent,
  ],
  templateUrl: './overview.component.html',
})
export class AdminOverviewComponent {
  private readonly convex = injectConvex();
  /** Midnight tonight, so each week covers seven whole days. */
  private readonly weeksEndAt = new Date().setHours(24, 0, 0, 0);

  // Loaded once per visit: a live subscription would re-read every order on
  // each checkout for as long as the tab stays open.
  protected readonly stats = resource({
    loader: () =>
      this.convex.query(api.root_admin.stats.getPlatformStats, {
        weeksEndAt: this.weeksEndAt,
      }),
  });

  /** Index into the weeks, or null for all time. */
  protected readonly selected = signal<number | null>(null);

  protected readonly charts = computed(() => {
    if (!this.stats.hasValue()) return null;
    const {total, weeks} = this.stats.value();
    const joined = weeks.map(({people}) => people);
    let usersSoFar = total.people - sum(joined);

    return {
      users: joined.map((added) => {
        const base = usersSoFar;
        usersSoFar += added;
        return {base, added, removed: 0};
      }),
      joined: joined.map((added) => ({base: 0, added, removed: 0})),
      sales: weeks.map(({grossCents, refundedCents}) => ({
        base: 0,
        added: grossCents,
        removed: refundedCents,
      })),
      hasSales: total.grossCents > 0,
      since: dayFormat.format(this.daysBeforeEnd(weeks.length * 7)),
      joinedLately: sum(joined.slice(-4)),
      joinedBefore: sum(joined.slice(-8, -4)),
    };
  });

  protected readonly week = computed(() => {
    const index = this.selected();
    const charts = this.charts();
    if (index === null || !charts || !this.stats.hasValue()) return null;

    const daysToEnd = (charts.users.length - index) * 7;
    const start = this.daysBeforeEnd(daysToEnd);
    const lastDay = this.daysBeforeEnd(daysToEnd - 6);
    const {base, added} = charts.users[index];
    return {
      figures: this.stats.value().weeks[index],
      users: base + added,
      lastDay: dayFormat.format(lastDay),
      dates: dayFormat.formatRange(start, lastDay),
    };
  });

  protected readonly view = computed(() => {
    if (!this.stats.hasValue()) return null;
    const {total, activeTickets, upcomingEvents, draftCommunities} =
      this.stats.value();
    const week = this.week();
    const figures = week?.figures ?? total;

    return {
      ...figures,
      users: week?.users ?? total.people,
      netCents: figures.grossCents - figures.refundedCents,
      lineup: [
        {
          name: 'tickets',
          count: figures.ticketsSold,
          note: week
            ? 'sold that week'
            : `sold, ${activeTickets.toLocaleString()} not refunded`,
        },
        {
          name: 'events',
          count: figures.events,
          note: week
            ? 'happened that week'
            : `${upcomingEvents.toLocaleString()} coming up`,
        },
        {
          name: 'communities',
          count: figures.communities,
          note: week
            ? 'created that week'
            : `${draftCommunities.toLocaleString()} still in draft`,
        },
      ],
    };
  });

  /** Counts calendar days, because a week with a clock change is not 168 hours. */
  private daysBeforeEnd(days: number): Date {
    const date = new Date(this.weeksEndAt);
    date.setDate(date.getDate() - days);
    return date;
  }
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
