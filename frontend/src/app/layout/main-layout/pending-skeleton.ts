import {ViewportScroller} from '@angular/common';
import {
  afterNextRender,
  inject,
  Injector,
  type Signal,
  type Type,
} from '@angular/core';
import {toSignal} from '@angular/core/rxjs-interop';
import {
  type ActivatedRouteSnapshot,
  type Data,
  GuardsCheckEnd,
  GuardsCheckStart,
  NavigationEnd,
  NavigationStart,
  PRIMARY_OUTLET,
  Router,
} from '@angular/router';
import {EMPTY, type Observable, of, timer} from 'rxjs';
import {filter, map, switchMap, tap} from 'rxjs/operators';
import {isNavigationTerminalEvent} from '@/core/utils/navigation';
import {PAGE_SKELETONS, type PageSkeleton} from './page-skeletons';

type Skeleton = Type<unknown> | null;

/** Downloads that finish within this time never show a skeleton. */
const SKELETON_DELAY_MS = 200;

/**
 * The skeleton to show in place of the current page while the next page's code
 * downloads, or `null`. A route opts in by naming one in `data: {skeleton}`.
 *
 * A `loadChildren` section needs the entry twice: on the section, to cover the
 * download of its routes file, and on each page inside it.
 */
export function injectPendingSkeleton(): Signal<Skeleton> {
  const router = inject(Router);
  const viewport = inject(ViewportScroller);
  const injector = inject(Injector);
  let oldPageScroll: [number, number] | null = null;

  const scrollAfterRender = (position: [number, number]) =>
    afterNextRender(
      () => viewport.scrollToPosition(position, {behavior: 'instant'}),
      {injector},
    );

  const showAfterDelay = (skeleton: Skeleton): Observable<Skeleton> =>
    timer(SKELETON_DELAY_MS).pipe(
      tap(() => {
        if (oldPageScroll) return;
        oldPageScroll = viewport.getScrollPosition();
        scrollAfterRender([0, 0]);
      }),
      map(() => skeleton),
    );

  const hide = (): Observable<Skeleton> => {
    if (oldPageScroll) scrollAfterRender(oldPageScroll);
    oldPageScroll = null;
    return of(null);
  };

  return toSignal(
    router.events.pipe(
      filter(
        (event) =>
          event instanceof NavigationStart ||
          event instanceof GuardsCheckStart ||
          event instanceof GuardsCheckEnd ||
          isNavigationTerminalEvent(event),
      ),
      switchMap((event) => {
        if (event instanceof NavigationStart) {
          const skeleton = sectionSkeleton(router);
          return skeleton ? showAfterDelay(skeleton) : hide();
        }
        // Guards can wait on an unsaved-changes prompt. Do not cover the page
        // it asks about, unless the section's download already did.
        if (event instanceof GuardsCheckStart) return EMPTY;
        if (event instanceof GuardsCheckEnd) {
          const skeleton = pageSkeleton(event.state.root);
          return skeleton ? showAfterDelay(skeleton) : EMPTY;
        }
        // The router sets the scroll position of a page that arrived.
        if (event instanceof NavigationEnd) oldPageScroll = null;
        return hide();
      }),
    ),
    {initialValue: null},
  );
}

/**
 * The router cannot match a URL inside a `loadChildren` section until the
 * section's routes file arrives, so find the section by its first segment.
 */
function sectionSkeleton(router: Router): Skeleton {
  const url = router.currentNavigation()?.extractedUrl;
  const firstSegment = url?.root.children[PRIMARY_OUTLET]?.segments[0]?.path;
  const section = router.config
    .flatMap((route) => [route, ...(route.children ?? [])])
    .find((route) => route.loadChildren && route.path === firstSegment);
  return skeletonIn(section?.data);
}

function pageSkeleton(root: ActivatedRouteSnapshot): Skeleton {
  let page = root;
  while (page.firstChild) page = page.firstChild;
  // `routeConfig.data` leaves out what the page inherits from its section.
  return skeletonIn(page.routeConfig?.data);
}

function skeletonIn(data: Data | undefined): Skeleton {
  const name = data?.['skeleton'] as PageSkeleton | undefined;
  return name ? PAGE_SKELETONS[name] : null;
}
