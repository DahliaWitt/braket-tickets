import {computed, inject, Injectable, resource} from '@angular/core';
import {PublicCommunitiesService} from '@/core/services/public-communities.service';
import {injectConvexAuthConfirmed} from '@/core/utils/convex-auth-ready';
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
  private readonly convexAuthConfirmed = injectConvexAuthConfirmed();

  // Community approvals + all user applications — one realtime multi-query
  // subscription for dashboard status links and pending/rejected state.
  // The route can open on a cached session, so wait for the first token.
  private readonly relationshipQueries = injectQueries(() => {
    const confirmed = this.convexAuthConfirmed();
    return {
      approvals: confirmed
        ? {query: api.communities.trust_links.getUserApprovals, args: {}}
        : skipToken,
      myApplications: confirmed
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

  private readonly publicCommunitiesResource = resource({
    params: () => ({}),
    loader: async () => this.publicCommunitiesService.listDirectory(),
  });
  readonly publicCommunities = computed(
    () => safeResourceValue(this.publicCommunitiesResource) ?? [],
  );
  readonly publicCommunitiesLoading = this.publicCommunitiesResource.isLoading;
}
