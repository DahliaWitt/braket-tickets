import {
  type ApplicationConfig,
  ErrorHandler,
  inject,
  provideEnvironmentInitializer,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import {DOCUMENT, IMAGE_CONFIG, IMAGE_LOADER} from '@angular/common';
import {provideHttpClient} from '@angular/common/http';
import {braketImageLoaderFactory} from './core/image-loader/braket-image-loader';
import {
  isActive,
  provideRouter,
  Router,
  withComponentInputBinding,
  withInMemoryScrolling,
  withPreloading,
  withRouterConfig,
  withViewTransitions,
} from '@angular/router';
import {provideConvex, provideConvexAuthFromExisting} from 'convex-angular';

import {routes} from './app.routes';
import {environment} from '../environments/environment';
import {provideBra} from '@ui/core/provider/provide-bra';
import {STRIPE_CONFIG} from './app.tokens';
import {withChunkErrorRecovery} from './core/error-handling/chunk-error-recovery';
import {AppErrorHandler} from './core/error-handling/app-error-handler';
import {AuthService} from './core/services/auth.service';
import {BrowserPlatformService} from './core/services/browser-platform.service';
import {RolePreloadingStrategy} from './core/services/role-preloading-strategy';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideConvex(environment.convexUrl, {initialAuthTokenReuse: true}),
    provideConvexAuthFromExisting(AuthService),
    provideRouter(
      routes,
      withComponentInputBinding(),
      withPreloading(RolePreloadingStrategy),
      withInMemoryScrolling({
        anchorScrolling: 'enabled',
        scrollPositionRestoration: 'enabled',
      }),
      withRouterConfig({
        onSameUrlNavigation: 'reload',
      }),
      withViewTransitions({
        // The first page plays its own entrance animations instead.
        skipInitialTransition: true,
        onViewTransitionCreated: ({transition}) => {
          const router = inject(Router);
          const doc = inject(DOCUMENT);
          const nav = router.currentNavigation();
          const isBack = nav?.trigger === 'popstate';

          // Once a view transition fires, component-level animate-in
          // classes are redundant — the crossfade handles the entrance.
          // Set once, never remove: removing re-triggers CSS animations.
          doc.documentElement.setAttribute('data-nav-transition', '');

          // Same page, only the query changed (a tab, a filter): the
          // crossfade would swallow clicks until it ends.
          const isSamePage =
            !!nav?.finalUrl &&
            isActive(nav.finalUrl, router, {
              paths: 'exact',
              matrixParams: 'exact',
              queryParams: 'ignored',
              fragment: 'ignored',
            })();

          // Back/forward: skip the crossfade entirely — returning to
          // a known page should feel instant.
          if (isBack || isSamePage) {
            transition.skipTransition();
          }
        },
      }),
    ),
    provideHttpClient(),
    provideBra(),
    {provide: STRIPE_CONFIG, useValue: environment.stripe},
    {provide: IMAGE_LOADER, useFactory: braketImageLoaderFactory},
    {
      provide: IMAGE_CONFIG,
      useValue: {breakpoints: [320, 640, 1024, 1600]},
    },
    provideEnvironmentInitializer(() => {
      inject(AuthService);
    }),
    {
      provide: ErrorHandler,
      useFactory: () =>
        withChunkErrorRecovery(
          inject(AppErrorHandler),
          inject(BrowserPlatformService),
        ),
    },
  ],
};
