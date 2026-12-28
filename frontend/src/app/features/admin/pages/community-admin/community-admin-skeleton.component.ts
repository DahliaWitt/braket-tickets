import {ChangeDetectionStrategy, Component} from '@angular/core';
import {CardListSkeletonComponent} from '@/features/admin/components/card-list-skeleton/card-list-skeleton.component';
import {DashboardShellComponent} from '@ui/components/composites/dashboard-shell/dashboard-shell.component';
import {ZardSkeletonComponent} from '@ui/components/primitives/skeleton/skeleton.component';
import {COMMUNITY_ADMIN_TABS} from './community-admin-tabs';

/**
 * Stands in for the community admin page while its code downloads. Everyone
 * downloads it with the layout, so import only small components here.
 */
@Component({
  selector: 'app-community-admin-skeleton',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CardListSkeletonComponent,
    DashboardShellComponent,
    ZardSkeletonComponent,
  ],
  template: `
    <app-dashboard-shell [showDefaultTitle]="false" [tabs]="tabs">
      <div dashboardHeader class="flex min-w-0 flex-col gap-4">
        <p
          class="font-mono text-2xs tracking-widest text-muted-foreground uppercase"
        >
          Community Admin
        </p>
        <div class="flex items-center gap-4">
          <z-skeleton class="h-10 w-48 rounded sm:h-12 sm:w-64" />
          <z-skeleton class="h-5 w-20 rounded" />
        </div>
      </div>
      <app-card-list-skeleton />
    </app-dashboard-shell>
  `,
})
export class CommunityAdminSkeletonComponent {
  protected readonly tabs = COMMUNITY_ADMIN_TABS;
}
