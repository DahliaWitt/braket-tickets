import {computed, Injectable, type Signal} from '@angular/core';
import {injectQueries, skipToken} from 'convex-angular';
import {api} from '@convex/_generated/api';
import type {Id} from '@convex/_generated/dataModel';
import {injectConvexAuthSettled} from '@/core/utils/convex-auth-ready';
import {logger} from '@/utils/logger';
import type {SettlementExportInput} from '../models/event-management.model';
import {
  getManagementAccessDeniedMessage,
  getManagementDataTooLargeMessage,
} from '../utils/management-data-errors';

@Injectable()
export class EventManagementDataService {
  // Call during page initialization so Angular tears down the subscriptions with the page.
  forEvent(eventId: Signal<string | undefined>) {
    const convexAuthSettled = injectConvexAuthSettled();
    const queries = injectQueries(
      () => {
        const rawId = eventId();
        if (!rawId || !convexAuthSettled()) {
          return {
            summary: skipToken,
            purchases: skipToken,
            resale: skipToken,
            guests: skipToken,
            importedTickets: skipToken,
          };
        }
        const args = {eventId: rawId as Id<'events'>};
        return {
          summary: {query: api.events.management.getManagementSummary, args},
          purchases: {
            query: api.events.management.getManagementPurchases,
            args,
          },
          resale: {query: api.events.management.getManagementResale, args},
          guests: {query: api.events.guests.listByEvent, args},
          importedTickets: {
            query: api.events.imported_tickets.listByEvent,
            args,
          },
        };
      },
      {
        onError: (key, error) => {
          logger.error(`Failed to load event management ${key}`, error);
        },
      },
    );

    // Convex can retain the previous event's results while the route changes.
    const payload = <K extends 'summary' | 'purchases' | 'resale'>(key: K) =>
      computed(() => {
        const id = eventId();
        if (!id || queries.statuses()[key] !== 'success') return null;
        const result = queries.results()[key];
        return result?.event._id === id ? result : null;
      });

    const roster = <K extends 'guests' | 'importedTickets'>(key: K) =>
      computed(() => {
        const id = eventId();
        if (!id || queries.statuses()[key] !== 'success') return [];
        const rows = queries.results()[key];
        return rows?.every((row) => row.eventId === id) ? rows : [];
      });

    const summary = payload('summary');
    const purchases = payload('purchases');
    const resale = payload('resale');

    const loadErrorState = computed<{
      message: string;
      canRetry: boolean;
    } | null>(() => {
      const errors = Object.values(queries.errors());
      for (const error of errors) {
        if (!error) continue;
        const message =
          getManagementDataTooLargeMessage(error) ??
          getManagementAccessDeniedMessage(error);
        if (message) return {message, canRetry: false};
      }
      return errors.some(Boolean)
        ? {
            message: "couldn't load this event. try again or refresh",
            canRetry: true,
          }
        : null;
    });
    const loadError = computed(() => loadErrorState()?.message ?? null);
    const canRetry = computed(() => loadErrorState()?.canRetry ?? false);

    const settlement = computed<SettlementExportInput | null>(() => {
      const data = summary();
      const purchasesPayload = purchases();
      const resalePayload = resale();
      if (!data || !purchasesPayload || !resalePayload) return null;
      return {
        event: {
          _id: data.event._id,
          title: data.event.title,
          date: data.event.date,
          location: data.event.location,
        },
        revenue: data.revenue,
        tierBreakdown: data.tierBreakdown,
        purchases: purchasesPayload.purchases,
        resaleMetrics: resalePayload.resaleMetrics,
        resaleListings: resalePayload.resaleListings,
      };
    });

    return {
      summary,
      purchases: computed(() => purchases()?.purchases ?? []),
      resaleListings: computed(() => resale()?.resaleListings ?? []),
      resaleMetrics: computed(() => resale()?.resaleMetrics ?? null),
      guests: roster('guests'),
      importedTickets: roster('importedTickets'),
      settlement,
      loadError,
      canRetry,
      retry: () => queries.refetch(),
      isLoading: computed(
        () => !!eventId() && !loadError() && (!summary() || !purchases()),
      ),
      isLoadingGuests: computed(() => {
        const status = queries.statuses().guests;
        return !!eventId() && status !== 'success' && status !== 'error';
      }),
      checkInPercentage: computed(() =>
        Math.round((summary()?.checkInStats.checkInRate ?? 0) * 100),
      ),
      notYetScannedCount: computed(() => {
        const data = summary();
        return data
          ? Math.max(0, data.soldCount - data.checkInStats.checkedIn)
          : 0;
      }),
    };
  }
}
