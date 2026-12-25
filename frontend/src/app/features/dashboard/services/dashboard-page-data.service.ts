import {computed, inject, Injectable, resource} from '@angular/core';
import {PublicCommunitiesService} from '@/core/services/public-communities.service';
import {
  CONVEX_AUTH_FAILED,
  injectConvexAuthReady,
} from '@/core/utils/convex-auth-ready';
import {safeResourceValue} from '@/utils/resource';
import {api} from '@convex/_generated/api';
import {injectQueries, skipToken} from 'convex-angular';
import type {FunctionReturnType} from 'convex/server';

export type DashboardApproval = FunctionReturnType<
  typeof api.communities.trust_links.getUserApprovals
>[number];
export type DashboardApplication = FunctionReturnType<
  typeof api.communities.applications.getMyApplications
>[number];

@Injectable()
export class DashboardPageDataService {
  private readonly publicCommunitiesService = inject(PublicCommunitiesService);
  private readonly convexAuthReady = injectConvexAuthReady();
  private readonly convexAuthFailed = inject(CONVEX_AUTH_FAILED);

  // Community approvals + all user applications — one realtime multi-query
  // subscription for dashboard status links and pending/rejected state.
  // Gated on Convex auth confirmation so cold loads and anonymous views do not
  // fire unauthenticated subscriptions.
  private readonly relationshipQueries = injectQueries(() => {
    const ready = this.convexAuthReady();
    return {
      approvals: ready
        ? {
            query: api.communities.trust_links.getUserApprovals,
            args: {},
          }
        : skipToken,
      myApplications: ready
        ? {
            query: api.communities.applications.getMyApplications,
            args: {},
          }
        : skipToken,
    };
  });

  readonly approvals = computed<DashboardApproval[]>(
    () => this.relationshipQueries.results().approvals ?? [],
  );
  readonly approvalsLoading = computed(() => {
    if (!this.convexAuthReady()) {
      return !this.convexAuthFailed();
    }
    const status = this.relationshipQueries.statuses().approvals;
    return status !== 'success' && status !== 'error';
  });

  readonly myApplications = computed<DashboardApplication[]>(
    () => this.relationshipQueries.results().myApplications ?? [],
  );
  readonly myApplicationsLoading = computed(() => {
    if (!this.convexAuthReady()) {
      return !this.convexAuthFailed();
    }
    const status = this.relationshipQueries.statuses().myApplications;
    return status !== 'success' && status !== 'error';
  });

  private readonly publicCommunitiesResource = resource({
    params: () => ({}),
    loader: async () => this.publicCommunitiesService.listDirectory(),
  });
  readonly publicCommunities = computed(
    () => safeResourceValue(this.publicCommunitiesResource) ?? [],
  );
  readonly publicCommunitiesLoading = this.publicCommunitiesResource.isLoading;
}
