import {type Routes} from '@angular/router';
import {from} from 'rxjs';
import {injectConvex} from 'convex-angular';
import {api} from '@convex/_generated/api';
import {createRoleGuard} from '@/features/admin/admin-route-guards';

/**
 * Scanner guard that allows both admins and assigned door staff.
 *
 * Scanner-assignment state is fetched as a one-shot Convex RPC rather than
 * sourced from `AuthService.isScannerStaff` (which is subscription-backed) to
 * avoid the pre-subscription `skipToken` race on route activation.
 */
const scannerGuard = createRoleGuard({
  guardName: 'ScannerGuard',
  allowedRoles: ['root_admin'],
  showAccessDeniedToast: false,
  createFallbackCheck: () => {
    const convex = injectConvex();
    return () =>
      from(convex.query(api.communities.scanners.hasAnyAssignment, {}));
  },
});

export const SCANNER_ROUTES: Routes = [
  {
    path: '',
    canActivate: [scannerGuard],
    loadComponent: () =>
      import('./pages/check-in/check-in.component').then(
        (m) => m.CheckInComponent,
      ),
  },
];
