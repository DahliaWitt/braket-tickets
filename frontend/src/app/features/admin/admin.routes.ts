import {type CanMatchFn, type Routes} from '@angular/router';
import {
  createRoleGuard,
  sharedEventAdminRoutes,
} from '@/features/admin/admin-route-guards';

const adminGuard = createRoleGuard({
  guardName: 'AdminGuard',
  allowedRoles: ['root_admin'],
});

const ADMIN_VALID_TABS = new Set(['communities']);

const adminTabGuard: CanMatchFn = (_route, segments) => {
  const tab = segments[0]?.path;
  return !!tab && ADMIN_VALID_TABS.has(tab);
};

export const ADMIN_ROUTES: Routes = [
  {
    path: '',
    canActivate: [adminGuard],
    children: [
      {path: '', redirectTo: 'communities', pathMatch: 'full'},
      {
        path: 'check-in',
        redirectTo: '/scanner',
        pathMatch: 'full',
      },
      {
        path: 'communities/new',
        loadComponent: () =>
          import('./pages/communities/community-editor/community-editor.component').then(
            (m) => m.AdminCommunityEditorComponent,
          ),
      },
      {
        path: 'communities/:id/edit',
        loadComponent: () =>
          import('./pages/communities/community-editor/community-editor.component').then(
            (m) => m.AdminCommunityEditorComponent,
          ),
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
