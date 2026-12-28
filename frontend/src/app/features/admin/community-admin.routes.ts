import {type CanMatchFn, type Routes} from '@angular/router';
import {
  createRoleGuard,
  isCommunityAdminTab,
  sharedEventAdminRoutes,
} from '@/features/admin/admin-route-guards';
import type {PageSkeleton} from '@/layout/main-layout/page-skeletons';
import {preloadFor} from '@/core/services/role-preloading-strategy';
import {CommunityContextService} from '@/features/admin/services/community-context.service';
import {unsavedChangesGuard} from '@/features/admin/guards/unsaved-changes.guard';

const communityAdminGuard = createRoleGuard({
  guardName: 'CommunityAdminGuard',
  allowedRoles: ['root_admin', 'community_admin'],
});

const communityAdminTabGuard: CanMatchFn = (_route, segments) => {
  const tab = segments[0]?.path;
  return !!tab && isCommunityAdminTab(tab);
};

export const COMMUNITY_ADMIN_ROUTES: Routes = [
  {
    path: '',
    canActivate: [communityAdminGuard],
    providers: [CommunityContextService],
    children: [
      {path: '', redirectTo: 'pending', pathMatch: 'full'},
      ...sharedEventAdminRoutes,
      {
        path: ':tab',
        data: {
          skeleton: 'community-admin' satisfies PageSkeleton,
          ...preloadFor((auth) => auth.canOpenCommunityAdmin()),
        },
        canMatch: [communityAdminTabGuard],
        canDeactivate: [unsavedChangesGuard],
        loadComponent: () =>
          import('./pages/community-admin/community-admin.component').then(
            (m) => m.CommunityAdminComponent,
          ),
      },
      {path: '**', redirectTo: '/not-found'},
    ],
  },
];
