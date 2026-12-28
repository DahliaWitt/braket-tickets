import {
  type CanActivateFn,
  type CanMatchFn,
  Router,
  type RouterStateSnapshot,
  type Routes,
} from '@angular/router';
import {inject} from '@angular/core';
import {of, type Observable} from 'rxjs';
import {catchError, map, switchMap} from 'rxjs/operators';
import {AuthService} from '@/core/services/auth.service';
import {
  createAccessDeniedRedirect,
  createSocialSignupCompletionUrlTree,
  requiresSocialSignupCompletion,
  waitForAuthSettled$,
} from '@/core/guards/auth.guards';
import {isConvexId} from '@/core/utils/convex-id';
import {unsavedChangesGuard} from '@/features/admin/guards/unsaved-changes.guard';
import {BraToastService} from '@ui/components/composites/toast/toast.service';
import {logger} from '@/utils/logger';

export type CommunityAdminTab =
  | 'magic-links'
  | 'pending'
  | 'history'
  | 'members'
  | 'events'
  | 'audit-log'
  | 'settings'
  | 'shared-vetting';

export const COMMUNITY_ADMIN_VALID_TABS: ReadonlySet<CommunityAdminTab> =
  new Set<CommunityAdminTab>([
    'magic-links',
    'pending',
    'history',
    'members',
    'events',
    'audit-log',
    'settings',
    'shared-vetting',
  ]);

export function isCommunityAdminTab(value: string): value is CommunityAdminTab {
  return COMMUNITY_ADMIN_VALID_TABS.has(value as CommunityAdminTab);
}

export interface RoleGuardOptions {
  guardName: string;
  allowedRoles: readonly string[];
  /** When true (default), displays an access-denied toast when denying access. */
  showAccessDeniedToast?: boolean;
  /**
   * Optional factory invoked inside the guard's injection context to create an
   * async fallback authorization check when the user's role is not in
   * `allowedRoles` (for example, scanner assignment lookup).
   */
  createFallbackCheck?: () => () => Observable<boolean>;
}

/**
 * Factory for admin/community-admin/scanner `CanActivateFn` guards.
 *
 * Tri-state decision after `waitForAuthSettled$`:
 * - unauthenticated -> `/login` (preserving `returnUrl` and query params)
 * - authenticated + sync-failed (no user profile) -> fail closed to `/`
 *   without forcing re-login
 * - authenticated + profile -> social-signup gate, then role / fallback check
 */
export function createRoleGuard(options: RoleGuardOptions): CanActivateFn {
  const {
    guardName,
    allowedRoles,
    showAccessDeniedToast = true,
    createFallbackCheck,
  } = options;

  return (route, state: RouterStateSnapshot) => {
    const auth = inject(AuthService);
    const router = inject(Router);
    const toast = showAccessDeniedToast ? inject(BraToastService) : null;
    const fallbackCheck = createFallbackCheck?.();

    const redirectToLogin = () =>
      router.createUrlTree(['/login'], {
        queryParams: {...route.queryParams, returnUrl: state.url},
      });
    const denyAccess = () =>
      toast
        ? createAccessDeniedRedirect(router, toast)
        : router.createUrlTree(['/']);

    return waitForAuthSettled$(auth).pipe(
      switchMap((user) => {
        if (!auth.isAuthenticated()) {
          logger.debug(`${guardName}: unauthenticated, redirecting to login`);
          return of(redirectToLogin());
        }
        if (!user) {
          logger.warn(
            `${guardName}: authenticated session with no user profile (sync failed); denying access without re-login`,
          );
          return of(denyAccess());
        }
        if (requiresSocialSignupCompletion(user)) {
          logger.debug(
            `${guardName}: user must complete social signup, redirecting`,
          );
          return of(createSocialSignupCompletionUrlTree(router, state));
        }
        const role = auth.userRole();
        if (role !== null && allowedRoles.includes(role)) {
          logger.debug(`${guardName}: authorized, allowing access`);
          return of(true as const);
        }
        if (fallbackCheck) {
          return fallbackCheck().pipe(
            map((allowed) => {
              if (!allowed) {
                logger.debug(
                  `${guardName}: fallback check denied, redirecting to dashboard`,
                );
                return denyAccess();
              }
              logger.debug(
                `${guardName}: authorized via fallback check, allowing access`,
              );
              return true as const;
            }),
          );
        }
        logger.debug(`${guardName}: unauthorized role, redirecting`);
        return of(denyAccess());
      }),
      catchError((err) => {
        logger.error(`${guardName}: Error during auth check`, err);
        return of(redirectToLogin());
      }),
    );
  };
}

export const eventIdMatchGuard: CanMatchFn = (_route, segments) =>
  segments.length >= 2 && isConvexId(segments[1]?.path);

/** Event create/edit/manage child routes shared by `/admin` and `/community-admin`. */
export const sharedEventAdminRoutes: Routes = [
  {
    path: 'events/new',
    loadComponent: () =>
      import('./pages/event-editor/event-editor.component').then(
        (m) => m.EventEditorComponent,
      ),
    canDeactivate: [unsavedChangesGuard],
  },
  {
    path: 'events/:id/manage',
    canMatch: [eventIdMatchGuard],
    loadComponent: () =>
      import('./pages/event-management/event-management').then(
        (m) => m.EventManagement,
      ),
  },
  {
    path: 'events/:id/edit',
    canMatch: [eventIdMatchGuard],
    loadComponent: () =>
      import('./pages/event-editor/event-editor.component').then(
        (m) => m.EventEditorComponent,
      ),
    canDeactivate: [unsavedChangesGuard],
  },
];
