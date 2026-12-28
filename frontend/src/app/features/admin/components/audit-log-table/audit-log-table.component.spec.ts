import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {provideRouter} from '@angular/router';
import {vi} from 'vitest';
import {CONVEX} from 'convex-angular';
import {type Id} from '@convex/_generated/dataModel';
import {createMockConvexClient} from '@/testing/mock-types';
import {
  AuditLogTableComponent,
  type AuditLogEntry,
} from './audit-log-table.component';
import {AuditLogTableHarness} from './audit-log-table.harness';

type PageStatus = 'LoadingFirstPage' | 'CanLoadMore' | 'Exhausted';

async function setup(
  results: AuditLogEntry[],
  status: PageStatus = 'Exhausted',
) {
  const convex = createMockConvexClient();
  const loadMore = vi.fn().mockReturnValue(true);
  const subscribe = vi.fn(
    (
      _query: unknown,
      _args: unknown,
      _options: unknown,
      onData: (data: unknown) => void,
    ) => {
      onData({results, status, loadMore});
      return () => undefined;
    },
  );
  convex.onPaginatedUpdate_experimental = subscribe;
  convex.client.onPaginatedUpdate_experimental = subscribe;

  TestBed.configureTestingModule({
    imports: [AuditLogTableComponent],
    providers: [provideRouter([]), {provide: CONVEX, useValue: convex}],
  });
  const fixture: ComponentFixture<AuditLogTableComponent> =
    TestBed.createComponent(AuditLogTableComponent);
  fixture.componentRef.setInput('organizerId', 'org1');
  await fixture.whenStable();
  const harness = await TestbedHarnessEnvironment.harnessForFixture(
    fixture,
    AuditLogTableHarness,
  );
  return {harness, subscribe, loadMore};
}

describe('AuditLogTableComponent', () => {
  it('shows who did what, and links entries about an event to it', async () => {
    const {harness} = await setup([
      {
        _id: 'entry1',
        createdAt: new Date(2026, 5, 15, 21, 30).getTime(),
        actorName: 'Jane',
        summary: 'Updated event "Afters"',
        eventId: 'event1' as Id<'events'>,
      },
      {
        _id: 'entry2',
        createdAt: new Date(2026, 5, 14, 9, 5).getTime(),
        actorName: 'Sam',
        summary: 'Made Jane an admin',
      },
    ]);

    const [eventRow, roleRow] = await harness.getRowTexts();
    expect(eventRow).toContain('Jun 15');
    expect(eventRow).toContain('Jane');
    expect(eventRow).toContain('Updated event "Afters"');
    expect(roleRow).toContain('Sam');
    expect(roleRow).toContain('Made Jane an admin');
    expect(await harness.getRowLinks()).toEqual([
      '/community-admin/events/event1/manage',
    ]);
    expect(await harness.hasLoadMoreButton()).toBe(false);
  });

  it('asks only for entries inside the chosen time window', async () => {
    const {harness, subscribe} = await setup([]);
    const lastSince = () =>
      (subscribe.mock.lastCall?.[1] as {sinceTimestamp?: number})
        .sinceTimestamp;
    expect(lastSince()).toBeUndefined();

    await harness.selectTimeWindow(1);

    const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    expect(Math.abs((lastSince() ?? 0) - sevenDaysAgo)).toBeLessThan(60_000);
  });

  it('loads older entries on request', async () => {
    const {harness, loadMore} = await setup(
      [{_id: 'entry1', createdAt: 0, actorName: 'Jane', summary: 'Did it'}],
      'CanLoadMore',
    );

    await harness.clickLoadMore();

    expect(loadMore).toHaveBeenCalledOnce();
  });

  it('tells loading apart from having no entries', async () => {
    const loading = await setup([], 'LoadingFirstPage');
    expect(await loading.harness.hasSkeletons()).toBe(true);
    expect(await loading.harness.hasEmptyState()).toBe(false);

    TestBed.resetTestingModule();
    const empty = await setup([]);
    expect(await empty.harness.hasSkeletons()).toBe(false);
    expect(await empty.harness.hasEmptyState()).toBe(true);
  });
});
