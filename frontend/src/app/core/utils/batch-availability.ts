import {computed, type Signal} from '@angular/core';
import {injectQueries} from 'convex-angular';
import {api} from '@convex/_generated/api';
import {type Id} from '@convex/_generated/dataModel';
import {type FunctionArgs, type FunctionReturnType} from 'convex/server';
import {MAX_EVENT_IDS_PER_BATCH} from '@/core/models/event.types';

export type BatchAvailabilityMap = FunctionReturnType<
  typeof api.events.public.getBatchAvailability
>;

export type EventAvailability = NonNullable<BatchAvailabilityMap[string]>;

export interface BatchAvailabilityOptions {
  onError?: (key: string, error: Error) => void;
}

export interface BatchAvailabilityState {
  /** Merged availability map across all settled chunks, omitting null entries. */
  readonly availability: Signal<Record<string, EventAvailability>>;
  /** True while any expected chunk for the current event id set has neither settled nor errored. */
  readonly isAwaiting: Signal<boolean>;
}

/**
 * Live availability subscriptions chunked by {@link MAX_EVENT_IDS_PER_BATCH}.
 * `now` is frozen at subscribe time (`Date.now()` is not a signal), so the
 * callback re-runs only when `eventIds` changes (no minute-timer resubscribe).
 * Returns `{}` when `eventIds` is empty so zero queries stay open.
 */
export function injectBatchAvailability(
  eventIds: Signal<readonly Id<'events'>[]>,
  options?: BatchAvailabilityOptions,
): BatchAvailabilityState {
  const queries = injectQueries(
    () => {
      const ids = eventIds();
      if (ids.length === 0) return {};
      const now = Math.floor(Date.now() / 60000) * 60000;
      const defs: Record<
        string,
        {
          query: typeof api.events.public.getBatchAvailability;
          args: FunctionArgs<typeof api.events.public.getBatchAvailability>;
        }
      > = {};
      for (let i = 0; i < ids.length; i += MAX_EVENT_IDS_PER_BATCH) {
        const chunk = ids.slice(i, i + MAX_EVENT_IDS_PER_BATCH);
        defs[`chunk_${i / MAX_EVENT_IDS_PER_BATCH}`] = {
          query: api.events.public.getBatchAvailability,
          args: {eventIds: chunk, now},
        };
      }
      return defs;
    },
    options?.onError ? {onError: options.onError} : undefined,
  );

  const availability = computed<Record<string, EventAvailability>>(() => {
    const merged: Record<string, EventAvailability> = {};
    for (const chunk of Object.values(queries.results())) {
      if (!chunk) continue;
      for (const [eventId, entry] of Object.entries(chunk)) {
        if (entry) {
          merged[eventId] = entry;
        }
      }
    }
    return merged;
  });

  const isAwaiting = computed(() => {
    const results = queries.results();
    const statuses = queries.statuses();
    const chunkCount = Math.ceil(eventIds().length / MAX_EVENT_IDS_PER_BATCH);
    return Array.from({length: chunkCount}, (_, i) => `chunk_${i}`).some(
      (key) => results[key] === undefined && statuses[key] !== 'error',
    );
  });

  return {availability, isAwaiting};
}
