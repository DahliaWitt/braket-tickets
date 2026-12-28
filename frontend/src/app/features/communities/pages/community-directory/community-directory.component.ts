import {
  Component,
  ChangeDetectionStrategy,
  computed,
  inject,
  resource,
  signal,
} from '@angular/core';
import {ContentLayoutComponent} from '@/layout/content-layout/content-layout.component';
import {RouterLink} from '@angular/router';
import {PublicCommunitiesService} from '@/core/services/public-communities.service';
import {api} from '@convex/_generated/api';
import {type FunctionReturnType} from 'convex/server';
import {injectQueries, skipToken} from 'convex-angular';
import {injectConvexAuthSettled} from '@/core/utils/convex-auth-ready';
import {AuthService} from '@/core/services/auth.service';
import {ZardSkeletonComponent} from '@ui/components/primitives/skeleton/skeleton.component';
import {BraCommunityAvatarComponent} from '@ui/components/primitives/community-avatar/community-avatar.component';
import {BraStatusBadgeComponent} from '@ui/components/primitives/status-badge/status-badge.component';
import {ZardAlertComponent} from '@ui/components/primitives/alert/alert.component';
import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {EmptyStateComponent} from '@ui/components/primitives/empty-state/empty-state.component';
import {safeResourceValue} from '@/utils/resource';

type CommunityListItem = FunctionReturnType<
  typeof api.communities.list.list
>[number];

@Component({
  selector: 'app-community-directory',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ContentLayoutComponent,
    RouterLink,
    ZardSkeletonComponent,
    BraCommunityAvatarComponent,
    BraStatusBadgeComponent,
    EmptyStateComponent,
    ZardAlertComponent,
    ZardButtonComponent,
  ],
  template: `
    <app-content-layout>
      <div class="space-y-6 py-16 md:py-24">
        <h1
          class="animate-in font-display text-2xl font-bold tracking-tight text-foreground duration-300 ease-out fade-in slide-in-from-bottom-2 sm:text-3xl lg:text-4xl"
        >
          community directory
        </h1>

        @if (isLoading()) {
          <div
            data-testid="community-directory-skeleton"
            class="grid gap-3 md:grid-cols-2 lg:grid-cols-3"
          >
            @for (i of [1, 2, 3, 4, 5, 6]; track i) {
              <div
                data-testid="skeleton-card"
                class="flex flex-col gap-4 bg-card/40 p-6"
              >
                <div class="flex items-center gap-4">
                  <z-skeleton
                    zAnimation="shimmer"
                    class="h-16 w-16 shrink-0 rounded-lg"
                  />
                  <z-skeleton zAnimation="shimmer" class="h-5 w-1/2" />
                </div>
                <div class="space-y-1.5">
                  <z-skeleton zAnimation="shimmer" class="h-3 w-full" />
                  <z-skeleton zAnimation="shimmer" class="h-3 w-5/6" />
                  <z-skeleton zAnimation="shimmer" class="h-3 w-2/3" />
                </div>
                <z-skeleton zAnimation="shimmer" class="h-3 w-24" />
                <div
                  class="mt-auto flex min-h-9 items-center justify-between gap-4"
                >
                  <z-skeleton zAnimation="shimmer" class="h-4 w-28" />
                </div>
              </div>
            }
          </div>
        } @else if (hasLoadError()) {
          <div
            data-testid="community-directory-error-state"
            class="mx-auto flex max-w-xl flex-col items-center justify-center gap-4 py-16 text-center"
            role="alert"
            aria-live="assertive"
          >
            <div
              aria-hidden="true"
              class="flex h-16 w-16 items-center justify-center rounded-full bg-destructive/15 text-destructive-text"
            >
              <span class="font-display text-3xl font-bold">!</span>
            </div>
            <div class="space-y-2">
              <h2
                class="font-display text-2xl font-bold tracking-tight text-foreground"
              >
                couldn&apos;t load communities
              </h2>
            </div>
            <button
              data-testid="community-directory-retry"
              type="button"
              (click)="retryDirectoryLoad()"
              class="inline-flex min-h-6 cursor-pointer items-center font-mono text-sm tracking-widest text-muted-foreground lowercase transition-colors hover:text-foreground"
            >
              &#8635; Try Again
            </button>
          </div>
        } @else if (communities().length > 0) {
          @if (hasRelationshipError()) {
            <z-alert
              zType="error"
              zAppearance="soft"
              data-testid="community-relationship-error"
              class="border-destructive/40"
            >
              <div
                class="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
              >
                <div class="space-y-1 font-sans">
                  <p class="font-medium">
                    couldn&apos;t load your vetting status
                  </p>
                  <p class="text-foreground">
                    you can still view events, but you can&apos;t apply until
                    this loads.
                  </p>
                </div>
                <button
                  type="button"
                  z-button
                  zType="outline"
                  zSize="sm"
                  data-testid="community-relationship-retry"
                  (click)="retryDirectoryLoad()"
                  class="font-mono text-xs tracking-widest text-foreground lowercase"
                >
                  try again
                </button>
              </div>
            </z-alert>
          }
          <div
            data-testid="community-list"
            class="grid animate-in grid-cols-1 gap-3 wrap-break-word duration-300 ease-out fade-in slide-in-from-bottom-2 md:grid-cols-2 lg:grid-cols-3"
          >
            @for (community of communities(); track community._id) {
              @let status = statusMap().get(community._id);
              <div
                data-testid="community-card"
                class="group flex flex-col gap-4 bg-card/40 p-6 transition-colors hover:bg-card/70"
              >
                <div class="flex items-center gap-4">
                  <a
                    data-testid="community-logo-slot"
                    [routerLink]="['/c', community.slug]"
                    [attr.aria-label]="'View ' + community.name + ' community'"
                    class="shrink-0 self-start"
                  >
                    <bra-community-avatar
                      [name]="community.name"
                      [logoUrl]="community.logoUrl"
                      size="2xl"
                      shape="rounded-lg"
                      class="transition-opacity group-hover:opacity-90"
                    />
                  </a>
                  <div class="min-w-0 space-y-1">
                    <h2
                      class="font-display text-lg leading-snug font-bold tracking-wide text-foreground"
                    >
                      <a
                        data-testid="community-name-link"
                        [routerLink]="['/c', community.slug]"
                        class="transition-colors hover:text-primary"
                      >
                        {{ community.name }}
                      </a>
                    </h2>
                    @if (showRelationship()) {
                      @if (isRelationshipLoading()) {
                        <z-skeleton
                          data-testid="community-relationship-skeleton"
                          zAnimation="shimmer"
                          class="h-4 w-20"
                        />
                      } @else if (status === 'access') {
                        <bra-status-badge
                          data-testid="status-access"
                          status="success"
                          size="md"
                          >vetted</bra-status-badge
                        >
                      } @else if (status === 'pending') {
                        <bra-status-badge
                          data-testid="status-pending"
                          status="warning"
                          size="md"
                          >application pending</bra-status-badge
                        >
                      } @else if (status === 'revoked') {
                        <bra-status-badge
                          data-testid="status-revoked"
                          status="destructive"
                          size="md"
                          >access revoked</bra-status-badge
                        >
                      } @else if (status === 'rejected') {
                        <bra-status-badge
                          data-testid="status-rejected"
                          status="destructive"
                          size="md"
                          >application rejected</bra-status-badge
                        >
                      }
                    }
                  </div>
                </div>
                @if (community.description) {
                  <p
                    data-testid="community-description"
                    class="line-clamp-3 font-sans text-sm leading-relaxed text-muted-foreground"
                  >
                    {{ community.description }}
                  </p>
                } @else {
                  <p
                    data-testid="community-description-fallback"
                    class="line-clamp-3 font-sans text-sm leading-relaxed text-muted-foreground"
                  >
                    {{ fallbackDescription }}
                  </p>
                }
                @let website = toWebsiteLink(community.website);
                @if (website) {
                  <a
                    data-testid="community-website-link"
                    [href]="website.href"
                    target="_blank"
                    rel="noopener noreferrer"
                    [attr.aria-label]="
                      community.name + ' website (opens in a new tab)'
                    "
                    class="group mono-label flex min-h-6 max-w-full items-center gap-1 self-start text-xs text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <span
                      class="min-w-0 truncate py-0.5 underline-offset-2 group-hover:underline"
                      >{{ website.label }}</span
                    >
                    <span aria-hidden="true" class="shrink-0">&nearr;</span>
                  </a>
                } @else if (community.website) {
                  <p
                    data-testid="community-website-text"
                    class="mono-label truncate text-xs text-muted-foreground"
                  >
                    {{ community.website }}
                  </p>
                }

                <div
                  class="mt-auto flex min-h-9 items-center justify-between gap-4"
                >
                  <a
                    data-testid="cta-view-events"
                    [routerLink]="['/events']"
                    [queryParams]="{community: community.slug}"
                    [attr.aria-label]="'View events for ' + community.name"
                    class="inline-flex min-h-6 shrink-0 items-center gap-1 font-mono text-xs tracking-widest text-primary lowercase transition-colors hover:text-foreground"
                  >
                    View Events
                    <span aria-hidden="true">&rarr;</span>
                  </a>
                  @if (showRelationship() && !isRelationshipLoading()) {
                    <!-- statusMap only yields 'rejected' when the newest
                         application is rejected (revoked maps to its own
                         status), so publication is the only gate here. -->
                    @if (status === 'rejected') {
                      @if (community.status === 'published') {
                        <a
                          z-button
                          zType="outline"
                          zSize="sm"
                          data-testid="cta-revise"
                          [routerLink]="[
                            '/vetting',
                            community.slug ?? community._id,
                          ]"
                          [attr.aria-label]="
                            'Revise application for ' + community.name
                          "
                          class="font-mono text-xs tracking-widest lowercase"
                        >
                          Revise
                        </a>
                      }
                    } @else if (!status) {
                      <a
                        z-button
                        zType="outline"
                        zSize="sm"
                        data-testid="cta-apply"
                        [routerLink]="[
                          '/vetting',
                          community.slug ?? community._id,
                        ]"
                        [attr.aria-label]="'Apply to ' + community.name"
                        class="font-mono text-xs tracking-widest lowercase"
                      >
                        Apply
                      </a>
                    }
                  }
                </div>
              </div>
            }
          </div>
        } @else {
          <app-empty-state
            data-testid="empty-state"
            class="block py-16"
            title="no communities listed yet"
          >
            <a
              routerLink="/"
              class="mt-2 inline-flex min-h-6 items-center font-mono text-sm tracking-widest text-primary lowercase transition-colors hover:text-foreground"
            >
              &larr; back home
            </a>
          </app-empty-state>
        }
      </div>
    </app-content-layout>
  `,
})
export class CommunityDirectoryComponent {
  protected readonly auth = inject(AuthService);
  private readonly convexAuthSettled = injectConvexAuthSettled();
  protected readonly fallbackDescription = 'profile coming soon.';
  private readonly publicCommunitiesService = inject(PublicCommunitiesService);
  private readonly publicDirectoryAttempt = signal(0);

  // Authenticated users see all communities plus their relationship data;
  // unauthenticated users fall back to the public HTTP directory below.
  // Key order (communities -> approvals -> myApplications) is load-bearing:
  // injectQueries subscribes in Object.keys insertion order.
  private readonly queries = injectQueries(() => {
    const authed = this.auth.isAuthenticated() && this.convexAuthSettled();
    return {
      communities: authed
        ? {query: api.communities.list.list, args: {}}
        : skipToken,
      approvals: authed
        ? {query: api.communities.trust_links.getUserApprovals, args: {}}
        : skipToken,
      myApplications: authed
        ? {query: api.communities.applications.getMyApplications, args: {}}
        : skipToken,
    };
  });

  private readonly publicDirectoryResource = resource({
    params: () => ({
      isAuthenticated: this.auth.isAuthenticated(),
      attempt: this.publicDirectoryAttempt(),
    }),
    loader: async ({params}) =>
      params.isAuthenticated
        ? []
        : this.publicCommunitiesService.listDirectory(),
  });

  readonly isLoading = computed(() =>
    this.auth.isAuthenticated()
      ? !this.convexAuthSettled() ||
        this.queries.statuses().communities === 'pending'
      : this.publicDirectoryResource.isLoading(),
  );

  readonly hasLoadError = computed(() =>
    this.auth.isAuthenticated()
      ? this.queries.errors().communities != null
      : this.publicDirectoryResource.error() != null,
  );

  readonly communities = computed(() => {
    if (this.auth.isAuthenticated()) {
      const all = this.queries.results().communities ?? [];
      return all.map((c: CommunityListItem) => ({
        _id: c._id,
        name: c.name,
        slug: c.slug,
        description: c.description,
        website: c.website,
        logoUrl: c.logoUrl,
        status: c.status,
      }));
    }
    return safeResourceValue(this.publicDirectoryResource) ?? [];
  });

  readonly isRelationshipLoading = computed(() => {
    if (!this.auth.isAuthenticated()) return false;
    if (!this.convexAuthSettled()) return true;
    const statuses = this.queries.statuses();
    return (
      statuses.approvals === 'pending' || statuses.myApplications === 'pending'
    );
  });

  readonly hasRelationshipError = computed(() => {
    if (!this.auth.isAuthenticated()) return false;
    const errors = this.queries.errors();
    return errors.approvals != null || errors.myApplications != null;
  });

  /** Status and apply/revise stay hidden when the relationship can't be read. */
  readonly showRelationship = computed(
    () => this.auth.isAuthenticated() && !this.hasRelationshipError(),
  );

  readonly statusMap = computed(
    (): Map<string, 'access' | 'pending' | 'rejected' | 'revoked'> => {
      const map = new Map<
        string,
        'access' | 'pending' | 'rejected' | 'revoked'
      >();
      if (!this.auth.isAuthenticated()) return map;

      // getMyApplications returns newest-first (desc); track seen organizer IDs
      // so that a newer pending application is not overwritten by an older rejected one.
      const seenOrgIds = new Set<string>();
      const applications = this.queries.results().myApplications ?? [];
      for (const app of applications) {
        if (!app.organizerId) continue;
        if (seenOrgIds.has(app.organizerId)) continue;
        seenOrgIds.add(app.organizerId);
        if (app.status === 'pending') {
          map.set(app.organizerId, 'pending');
        } else if (app.status === 'rejected' || app.status === 'revoked') {
          // Revoked memberships keep the same visibility as rejected ones in
          // the directory, but are labelled accurately as "revoked".
          map.set(app.organizerId, app.status);
        }
      }

      // Approvals override application status
      const approvals = this.queries.results().approvals ?? [];
      for (const approval of approvals) {
        map.set(approval.organizerId, 'access');
      }

      return map;
    },
  );

  /**
   * Returns a link only when the website parses as an http(s) URL. Writes
   * enforce this, but rows saved before that validation existed may hold
   * bare domains or other schemes, which the template shows as plain text.
   * The label drops the scheme and a bare trailing slash so the domain fits
   * on the card.
   */
  protected toWebsiteLink(
    website: string | null | undefined,
  ): {href: string; label: string} | null {
    if (!website) return null;
    let url: URL;
    try {
      url = new URL(website);
    } catch {
      return null;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const path = url.pathname === '/' ? '' : url.pathname;
    return {href: website, label: `${url.host}${path}${url.search}`};
  }

  protected retryDirectoryLoad(): void {
    if (this.auth.isAuthenticated()) {
      this.queries.refetch();
      return;
    }

    this.publicDirectoryAttempt.update((attempt) => attempt + 1);
  }
}
