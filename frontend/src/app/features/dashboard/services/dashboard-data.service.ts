import {Injectable, inject, computed, linkedSignal} from '@angular/core';
import {injectQueries, skipToken} from 'convex-angular';
import {api} from '@convex/_generated/api';
import {AuthService} from '@/core/services/auth.service';
import {injectScopedQuery} from '@/core/utils/scoped-query';
import {injectConvexAuthSettled} from '@/core/utils/convex-auth-ready';
import {
  injectBatchAvailability,
  type EventAvailability,
} from '@/core/utils/batch-availability';
import {type Community} from '@/core/services/communities.service';
import {type UpcomingEvent} from '@/core/models/event.types';
import {logger} from '@/utils/logger';

export type {EventAvailability};

export interface DashboardData {
  applicationStatus: string | null;
  applicationReason: string | null;
  events: UpcomingEvent[];
  communities: Community[];
}

/**
 * Service responsible for aggregating and providing live reactive data required
 * for the main User Dashboard via convex-angular subscriptions. Provided by
 * DashboardComponent, so the subscriptions end when the user leaves the page.
 */
@Injectable()
export class DashboardDataService {
  private readonly auth = inject(AuthService);
  private readonly convexAuthSettled = injectConvexAuthSettled();

  private readonly userScope = computed(() => this.auth.user()?._id ?? null);

  private readonly applicationQuery = injectScopedQuery(
    api.communities.applications.getMyApplication,
    this.userScope,
    () => (this.convexAuthSettled() ? {} : skipToken),
  );

  private readonly dashboardQueries = injectQueries(() => {
    const active = this.userScope() !== null && this.convexAuthSettled();
    return {
      events: active
        ? {query: api.events.public.upcoming, args: {}}
        : skipToken,
      communities: active
        ? {query: api.communities.list.list, args: {}}
        : skipToken,
    };
  });

  /** Error state — true when any core dashboard subscription failed. */
  readonly hasLoadError = computed(
    () =>
      this.applicationQuery.error() != null ||
      this.dashboardQueries.errors().events != null ||
      this.dashboardQueries.errors().communities != null,
  );

  private readonly isCoreLoading = computed(() => {
    if (this.userScope() === null) return false;
    if (!this.convexAuthSettled()) return true;
    return (
      this.applicationQuery.isLoading() || this.dashboardQueries.isLoading()
    );
  });

  /** Aggregated dashboard snapshot; undefined while core queries load or error. */
  readonly data = computed<DashboardData | undefined>(() => {
    if (this.userScope() === null) {
      return {
        applicationStatus: null,
        applicationReason: null,
        events: [],
        communities: [],
      };
    }

    if (this.isCoreLoading() || this.hasLoadError()) {
      return undefined;
    }

    const app = this.applicationQuery.data();
    return {
      applicationStatus: app?.status ?? null,
      applicationReason: app?.denyReason ?? app?.reason ?? null,
      events: this.dashboardQueries.results().events ?? [],
      communities: this.dashboardQueries.results().communities ?? [],
    };
  });

  // Convenience computed signals for easy consumption in components
  readonly applicationStatus = computed(
    () => this.data()?.applicationStatus ?? null,
  );
  readonly applicationReason = computed(
    () => this.data()?.applicationReason ?? null,
  );
  readonly events = computed(() => this.data()?.events ?? []);
  readonly communities = computed(() => this.data()?.communities ?? []);

  /** Keeps its reference until the set of ids changes, not on every event edit. */
  private readonly eventIds = computed(() => this.events().map((e) => e._id), {
    equal: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]),
  });

  private readonly batchAvailability = injectBatchAvailability(this.eventIds, {
    onError: (_key, err) =>
      logger.error('Failed to load event availabilities', err),
  });

  /**
   * Merged availability map across all chunk subscriptions, applying the same
   * defaulting the old resource loader used. An errored chunk simply drops out
   * of the map (graceful degradation, matching the old try/catch behavior).
   */
  readonly eventAvailability = computed<Record<string, EventAvailability>>(
    () => {
      const merged: Record<string, EventAvailability> = {};
      for (const [eventId, availability] of Object.entries(
        this.batchAvailability.availability(),
      )) {
        merged[eventId] = {
          ...availability,
          userTicketCount: availability.userTicketCount ?? 0,
          ticketSalesStatus: availability.ticketSalesStatus ?? 'active',
        };
      }
      return merged;
    },
  );

  /**
   * True until the first load for this user finishes, availability included.
   * Events listed later load their availability behind the page, so a live
   * update never brings the skeleton back.
   */
  readonly isLoading = computed(
    () => this.isCoreLoading() || !this.initialLoad().done,
  );

  private readonly initialLoad = linkedSignal<
    {user: string | null; settled: boolean},
    {user: string | null; done: boolean}
  >({
    source: () => ({
      user: this.userScope(),
      settled: !this.isCoreLoading() && !this.batchAvailability.isAwaiting(),
    }),
    computation: ({user, settled}, previous) => ({
      user,
      done: settled || (previous?.value.user === user && previous.value.done),
    }),
  });
}
