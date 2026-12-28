import {inject} from '@angular/core';
import {
  type ActivatedRouteSnapshot,
  type CanMatchFn,
  Router,
  type Routes,
  type UrlTree,
} from '@angular/router';
import {
  createRoleGuard,
  sharedEventAdminRoutes,
} from '@/features/admin/admin-route-guards';
import {unsavedChangesGuard} from '@/features/admin/guards/unsaved-changes.guard';

const adminGuard = createRoleGuard({
  guardName: 'AdminGuard',
  allowedRoles: ['root_admin'],
});

const ADMIN_VALID_TABS = new Set(['overview', 'communities']);

const adminTabGuard: CanMatchFn = (_route, segments) => {
  const tab = segments[0]?.path;
  return !!tab && ADMIN_VALID_TABS.has(tab);
};

function redirectToCommunitySettings({
  paramMap,
}: Pick<ActivatedRouteSnapshot, 'paramMap'>): UrlTree {
  return inject(Router).createUrlTree(['/community-admin/settings'], {
    queryParams: {communityId: paramMap.get('id')},
  });
}

export const ADMIN_ROUTES: Routes = [
  {
    path: '',
    canActivate: [adminGuard],
    children: [
      {path: '', redirectTo: 'overview', pathMatch: 'full'},
      {
        path: 'check-in',
        redirectTo: '/scanner',
        pathMatch: 'full',
      },
      {
        path: 'communities/new',
        loadComponent: () =>
          import('./pages/communities/create-community/create-community.component').then(
            (m) => m.AdminCreateCommunityComponent,
          ),
        canDeactivate: [unsavedChangesGuard],
      },
      {
        path: 'communities/:id/edit',
        redirectTo: redirectToCommunitySettings,
        pathMatch: 'full',
      },
      ...sharedEventAdminRoutes,
      {
        path: ':tab',
        canMatch: [adminTabGuard],
        loadComponent: () =>
          import('./pages/admin.component').then((m) => m.AdminComponent),
      },
      {path: '**', redirectTo: '/not-found'},
    ],
  },
];
