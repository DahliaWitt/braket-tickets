import {
  type InjectionToken,
  type Provider,
  ɵDEFER_BLOCK_DEPENDENCY_INTERCEPTOR as DEFER_BLOCK_DEPENDENCY_INTERCEPTOR,
} from '@angular/core';

type DeferBlockDependencyInterceptor =
  typeof DEFER_BLOCK_DEPENDENCY_INTERCEPTOR extends InjectionToken<infer T>
    ? T
    : never;

/** Safari's message for a failed dynamic import; Chrome says "Failed to fetch dynamically imported module". */
export const SAFARI_CHUNK_LOAD_ERROR_MESSAGE =
  'Importing a module script failed.';

/**
 * Makes every `@defer` block fail its dependency load, the way a dropped or
 * stale chunk request does in production. Angular only consults this
 * interceptor in dev mode, which is how specs run.
 *
 * Angular caches a block's load state on the component's shared TView, so a
 * failure (or a success) from one test sticks for the rest of the spec file.
 * Keep failure tests in their own spec file.
 */
export function provideFailingDeferBlockLoads(): Provider {
  const interceptor: DeferBlockDependencyInterceptor = {
    intercept: () => () => [
      Promise.reject(new TypeError(SAFARI_CHUNK_LOAD_ERROR_MESSAGE)),
    ],
    setInterceptor: () => undefined,
  };
  return {provide: DEFER_BLOCK_DEPENDENCY_INTERCEPTOR, useValue: interceptor};
}
