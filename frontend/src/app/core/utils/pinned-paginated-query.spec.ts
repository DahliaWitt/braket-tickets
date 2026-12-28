import {Injectable} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {CONVEX} from 'convex-angular';
import {type PaginationOptions} from 'convex/server';
import {describe, expect, it} from 'vitest';
import {api} from '@convex/_generated/api';
import {type Id} from '@convex/_generated/dataModel';
import {createMockConvexClient} from '@/testing/mock-types';
import {injectPinnedPaginatedQuery} from './pinned-paginated-query';

/**
 * Live rows, newest first, paged the way the convex-helpers `paginator` pages:
 * every push recomputes the page from its cursor, and only `endCursor` fixes
 * where it stops.
 */
class LiveRows {
  private readonly subscriptions = new Set<() => void>();
  constructor(private rows: number[]) {}

  set(rows: number[]): void {
    this.rows = rows;
    for (const push of this.subscriptions) push();
  }

  readonly onUpdate = (
    _query: unknown,
    args: {paginationOpts: PaginationOptions},
    onData: (data: unknown) => void,
  ) => {
    const push = () => {
      const {cursor, endCursor, numItems} = args.paginationOpts;
      const after = this.rows.filter((row) => !cursor || row < Number(cursor));
      const page = endCursor
        ? after.filter((row) => row >= Number(endCursor))
        : after.slice(0, numItems);
      const isDone = !endCursor && page.length === after.length;
      onData({
        page,
        isDone,
        continueCursor: endCursor ?? (isDone ? '[]' : String(page.at(-1))),
      });
    };
    this.subscriptions.add(push);
    queueMicrotask(push);
    return () => this.subscriptions.delete(push);
  };
}

describe('injectPinnedPaginatedQuery', () => {
  it('never repeats or drops rows when they change with several pages loaded', async () => {
    const live = new LiveRows([9, 8, 7, 6, 5, 4, 3, 2, 1]);
    const convexMock = createMockConvexClient();
    convexMock.onUpdate.mockImplementation(live.onUpdate);

    @Injectable()
    class Host {
      readonly query = injectPinnedPaginatedQuery(
        api.users.profile.listWithApplications,
        () => ({organizerId: 'org' as Id<'organizers'>}),
        {pageSize: 2},
      );
    }
    TestBed.configureTestingModule({
      providers: [Host, {provide: CONVEX, useValue: convexMock}],
    });
    const {query} = TestBed.inject(Host);
    const settle = async () => {
      TestBed.tick();
      await Promise.resolve();
    };

    await settle();
    for (let pagesToLoad = 0; pagesToLoad < 2; pagesToLoad += 1) {
      query.loadMore();
      await settle();
    }
    expect(query.results()).toEqual([9, 8, 7, 6, 5, 4]);

    live.set([11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    expect(query.results()).toEqual([11, 10, 9, 8, 7, 6, 5, 4]);

    // 8 and 6 are the rows the first two pages end on.
    live.set([11, 10, 9, 7, 5, 4, 3, 2, 1]);
    expect(query.results()).toEqual([11, 10, 9, 7, 5, 4]);
  });
});
