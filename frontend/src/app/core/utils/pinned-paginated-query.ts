import {computed, linkedSignal} from '@angular/core';
import {
  injectQueries,
  skipToken,
  type PaginatedQueryArgs,
  type PaginatedQueryItem,
  type PaginatedQueryReference,
  type PaginatedQueryResult,
  type SkipToken,
} from 'convex-angular';
import {type FunctionArgs, type FunctionReturnType} from 'convex/server';
import {convexToJson, type Value} from 'convex/values';

export interface PinnedPaginatedQueryOptions {
  pageSize: number;
  /** Called once per failure, even when several pages fail together. */
  onError?: (error: Error) => void;
}

export interface PinnedPaginatedQueryResult<
  Query extends PaginatedQueryReference,
> extends Pick<
  PaginatedQueryResult<Query>,
  | 'results'
  | 'error'
  | 'isLoadingFirstPage'
  | 'isLoadingMore'
  | 'canLoadMore'
  | 'isExhausted'
  | 'reset'
> {
  /** Loads the next page, or retries the pages that failed. */
  readonly loadMore: () => boolean;
}

interface PageRange {
  readonly key: string;
  readonly cursor: string | null;
  /** Unset on the last page, which has no next page to stay in line with. */
  readonly endCursor?: string;
}

/**
 * `injectPaginatedQuery` for queries that page with the convex-helpers
 * `paginator` or `stream`, including anything that lists role holders through
 * `@djpanda/convex-authz`. The query must pass `paginationOpts.endCursor` on.
 *
 * Native `.paginate()` remembers where each page ended, so loaded pages stay
 * next to each other when rows come and go. The convex-helpers versions do not,
 * and `injectPaginatedQuery` (convex-angular 1.11) never sends the `endCursor`
 * they need. A page then refills to its original size, which repeats rows from the
 * next page or drops rows between the two.
 *
 * Loading more here first fixes the end of the last page to the point where the
 * next page starts, as `usePaginatedQuery` from `convex-helpers/react` does.
 */
export function injectPinnedPaginatedQuery<
  Query extends PaginatedQueryReference,
>(
  query: Query,
  argsFn: () => PaginatedQueryArgs<Query> | SkipToken,
  options: PinnedPaginatedQueryOptions,
): PinnedPaginatedQueryResult<Query> {
  let keysCreated = 0;
  const newKey = () => `page_${keysCreated++}`;
  const pageFrom = (cursor: string | null): PageRange => ({
    key: newKey(),
    cursor,
  });

  const serialize = (value: PaginatedQueryArgs<Query> | SkipToken) =>
    value === skipToken ? null : JSON.stringify(convexToJson(value as Value));
  const args = computed(argsFn, {
    equal: (a, b) => serialize(a) === serialize(b),
  });
  const pages = linkedSignal<unknown, readonly PageRange[]>({
    source: args,
    computation: () => [pageFrom(null)],
  });

  const queries = injectQueries(
    () => {
      const definitions: Record<
        string,
        {query: Query; args: FunctionArgs<Query>}
      > = {};
      const baseArgs = args();
      if (baseArgs === skipToken) return definitions;
      for (const {key, cursor, endCursor} of pages()) {
        definitions[key] = {
          query,
          args: {
            ...baseArgs,
            paginationOpts: {numItems: options.pageSize, cursor, endCursor},
          },
        };
      }
      return definitions;
    },
    {
      onError: (_key, error) => {
        const failures = Object.values(queries.errors()).filter(Boolean);
        if (failures.length === 1) options.onError?.(error);
      },
    },
  );

  const resultOf = (page: PageRange): FunctionReturnType<Query> | undefined =>
    queries.results()[page.key];
  const errorOf = (page: PageRange) => queries.errors()[page.key];
  const isSettled = (page: PageRange) => {
    const status = queries.statuses()[page.key];
    return status === 'success' || status === 'error';
  };

  const isSkipped = computed(() => args() === skipToken);
  const isLoading = computed(() => !isSkipped() && !pages().every(isSettled));
  const hasFirstPage = computed(() => resultOf(pages()[0]) !== undefined);
  const error = computed(() => pages().map(errorOf).find(Boolean));

  const results = computed(() => {
    const items: PaginatedQueryItem<Query>[] = [];
    for (const page of pages()) {
      const result = resultOf(page);
      if (!result) break;
      items.push(...(result.page as PaginatedQueryItem<Query>[]));
      // A page that is reloading with a fixed end still shows its previous
      // rows, which may not line up with the next page yet.
      if (!isSettled(page)) break;
    }
    return items;
  });

  const isExhausted = computed(
    () =>
      !isLoading() && !error() && resultOf(pages().at(-1)!)?.isDone === true,
  );
  const canLoadMore = computed(
    () => !isSkipped() && !isLoading() && !isExhausted(),
  );

  const loadMore = (): boolean => {
    if (!canLoadMore()) return false;
    if (error()) {
      pages.update((current) =>
        current.map((page) =>
          errorOf(page) ? {...page, key: newKey()} : page,
        ),
      );
      return true;
    }
    const last = pages().at(-1)!;
    const endCursor = resultOf(last)!.continueCursor;
    pages.update((current) => [
      ...current.slice(0, -1),
      {...last, endCursor},
      pageFrom(endCursor),
    ]);
    return true;
  };

  return {
    results,
    error,
    isLoadingFirstPage: computed(() => isLoading() && !hasFirstPage()),
    isLoadingMore: computed(() => isLoading() && hasFirstPage()),
    canLoadMore,
    isExhausted,
    loadMore,
    reset: () => pages.set([pageFrom(null)]),
  };
}
