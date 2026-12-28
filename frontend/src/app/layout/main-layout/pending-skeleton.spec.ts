import {Component, type Signal, type Type} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {provideRouter, Router, type Routes} from '@angular/router';
import {RouterTestingHarness} from '@angular/router/testing';
import {ReplaySubject} from 'rxjs';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {PAGE_SKELETONS} from './page-skeletons';
import {injectPendingSkeleton} from './pending-skeleton';

@Component({template: 'page'})
class PageComponent {}

const SKELETON = PAGE_SKELETONS['community-admin'];
const data = {skeleton: 'community-admin'};

describe('injectPendingSkeleton', () => {
  let routesFile: ReplaySubject<Routes>;
  let pageFile: ReplaySubject<Type<unknown>>;
  let leavePrompt: ReplaySubject<boolean> | null;
  let skeleton: Signal<Type<unknown> | null>;

  const elapse = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  beforeEach(async () => {
    vi.useFakeTimers();
    routesFile = new ReplaySubject(1);
    pageFile = new ReplaySubject(1);
    leavePrompt = null;
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          {
            path: 'old',
            component: PageComponent,
            canDeactivate: [() => leavePrompt ?? true],
          },
          {path: 'section', data, loadChildren: () => routesFile},
        ]),
      ],
    });
    await RouterTestingHarness.create('/old');
    skeleton = TestBed.runInInjectionContext(() => injectPendingSkeleton());
  });

  afterEach(() => vi.useRealTimers());

  const openSection = () => {
    const done = TestBed.inject(Router).navigateByUrl('/section/page');
    done.catch(() => undefined);
  };
  const routesArrive = () =>
    routesFile.next([{path: 'page', data, loadComponent: () => pageFile}]);

  it('covers both downloads of a lazy section, then clears', async () => {
    openSection();
    await elapse(199);
    expect(skeleton()).toBeNull();
    await elapse(1);
    expect(skeleton()).toBe(SKELETON);

    routesArrive();
    await elapse(1000);
    expect(skeleton()).toBe(SKELETON);

    pageFile.next(PageComponent);
    await elapse(0);
    expect(skeleton()).toBeNull();
  });

  it('brings the old page back when the download fails', async () => {
    openSection();
    await elapse(200);
    expect(skeleton()).toBe(SKELETON);

    routesFile.error(new Error('offline'));
    await elapse(0);
    expect(skeleton()).toBeNull();
  });

  it('waits for an unsaved-changes prompt before starting its delay', async () => {
    leavePrompt = new ReplaySubject(1);
    routesArrive();
    openSection();
    await elapse(5000);
    expect(skeleton()).toBeNull();

    leavePrompt.next(true);
    await elapse(199);
    expect(skeleton()).toBeNull();
    await elapse(1);
    expect(skeleton()).toBe(SKELETON);
  });
});
