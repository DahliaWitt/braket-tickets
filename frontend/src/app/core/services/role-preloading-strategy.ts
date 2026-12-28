import {
  EnvironmentInjector,
  inject,
  onIdle,
  runInInjectionContext,
  Service,
} from '@angular/core';
import {toObservable} from '@angular/core/rxjs-interop';
import type {Data, PreloadingStrategy, Route} from '@angular/router';
import {EMPTY, type Observable} from 'rxjs';
import {catchError, filter, switchMap, take} from 'rxjs/operators';
import {AuthService} from './auth.service';
import {BrowserPlatformService} from './browser-platform.service';

type PreloadCheck = (auth: AuthService) => boolean;

/**
 * Route `data` that downloads a lazy route in the background for the people
 * `check` allows. Routes inside a `loadChildren` file need their own entry.
 */
export function preloadFor(check: PreloadCheck): Data {
  return {preloadFor: check};
}

/**
 * Downloads routes marked with `preloadFor` before anyone clicks them. Waits
 * for auth to settle, so the role is known, then for the browser to be idle.
 */
@Service()
export class RolePreloadingStrategy implements PreloadingStrategy {
  private readonly auth = inject(AuthService);
  private readonly injector = inject(EnvironmentInjector);
  private readonly browser = inject(BrowserPlatformService);
  private readonly authSettled$ = toObservable(this.auth.authSettled);

  preload(route: Route, load: () => Observable<unknown>): Observable<unknown> {
    const check = route.data?.['preloadFor'] as PreloadCheck | undefined;
    if (!check || this.browser.prefersReducedData()) return EMPTY;

    return this.authSettled$.pipe(
      filter(Boolean),
      take(1),
      filter(() => check(this.auth)),
      switchMap(() => runInInjectionContext(this.injector, () => onIdle())),
      switchMap(() => load()),
      // A click loads the route again and reports a failure that persists.
      catchError(() => EMPTY),
    );
  }
}
