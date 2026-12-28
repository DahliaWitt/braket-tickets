import {computed, inject, Injectable, resource} from '@angular/core';
import {PublicCommunitiesService} from '@/core/services/public-communities.service';
import {injectConvexAuthSettled} from '@/core/utils/convex-auth-ready';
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
  private readonly convexAuthSettled = injectConvexAuthSettled();

  // Community approvals + all user applications — one realtime multi-query
  // subscription for dashboard status links and pending/rejected state.
  // The route can open on a cached session, so wait for the first token.
  private readonly relationshipQueries = injectQueries(() => {
    const settled = this.convexAuthSettled();
    return {
      approvals: settled
        ? {query: api.communities.trust_links.getUserApprovals, args: {}}
        : skipToken,
      myApplications: settled
        ? {query: api.communities.applications.getMyApplications, args: {}}
        : skipToken,
    };
  });

  readonly approvals = computed<DashboardApproval[]>(
    () => this.relationshipQueries.results().approvals ?? [],
  );
  readonly approvalsLoading = computed(
    () => this.relationshipQueries.statuses().approvals === 'pending',
  );

  readonly myApplications = computed<DashboardApplication[]>(
    () => this.relationshipQueries.results().myApplications ?? [],
  );
  readonly myApplicationsLoading = computed(
    () => this.relationshipQueries.statuses().myApplications === 'pending',
  );

  /**
   * True when approvals or applications failed to load. Their lists read as
   * empty then, which must not be taken for a user with no communities.
   */
  readonly hasLoadError = computed(() => {
    const errors = this.relationshipQueries.errors();
    return errors.approvals != null || errors.myApplications != null;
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
