import {inject, type Signal, type Type} from '@angular/core';
import {toSignal} from '@angular/core/rxjs-interop';
import {
  type ActivatedRouteSnapshot,
  type Data,
  GuardsCheckEnd,
  GuardsCheckStart,
  NavigationStart,
  PRIMARY_OUTLET,
  Router,
} from '@angular/router';
import {EMPTY, type Observable, of, timer} from 'rxjs';
import {filter, map, switchMap} from 'rxjs/operators';
import {isNavigationTerminalEvent} from '@/core/utils/navigation';
import {PAGE_SKELETONS, type PageSkeleton} from './page-skeletons';

type Skeleton = Type<unknown> | null;

/** Fast navigations finish within this time and never show a skeleton. */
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
  let startedAt = 0;

  const showAfterDelay = (skeleton: Skeleton): Observable<Skeleton> =>
    skeleton
      ? timer(Math.max(0, startedAt + SKELETON_DELAY_MS - Date.now())).pipe(
          map(() => skeleton),
        )
      : of(null);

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
          startedAt = Date.now();
          return showAfterDelay(sectionSkeleton(router, event.url));
        }
        // An unsaved-changes prompt may open now, so stop a pending skeleton
        // from covering the page it asks about.
        if (event instanceof GuardsCheckStart) return EMPTY;
        if (event instanceof GuardsCheckEnd) {
          return showAfterDelay(pageSkeleton(event.state.root));
        }
        return of(null);
      }),
    ),
    {initialValue: null},
  );
}

/**
 * The router cannot match a URL inside a `loadChildren` section until the
 * section's routes file arrives, so find the section by its first segment.
 */
function sectionSkeleton(router: Router, url: string): Skeleton {
  const firstSegment =
    router.parseUrl(url).root.children[PRIMARY_OUTLET]?.segments[0]?.path;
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
