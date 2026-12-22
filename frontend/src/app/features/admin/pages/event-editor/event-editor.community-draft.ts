import {computed, type Signal} from '@angular/core';
import {injectQuery, skipToken} from 'convex-angular';
import {api} from '@convex/_generated/api';
import {type Id} from '@convex/_generated/dataModel';
import {injectConvexAuthReady} from '@/core/utils/convex-auth-ready';
import {logger} from '@/utils/logger';

/**
 * Whether the event's community is a draft, kept live so publishing opens up
 * as soon as the community is published, even from another tab. The backend
 * refuses to publish events while the community is a draft
 * (lib/events/community_guards.ts).
 *
 * A failed read is neither draft nor pending, so publish stays available and
 * the backend's own error is the fallback.
 */
export function injectCommunityDraft(organizerId: Signal<string>) {
  const authReady = injectConvexAuthReady();
  const query = injectQuery(
    api.communities.public.get,
    () => {
      const id = organizerId();
      return id && authReady() ? {id: id as Id<'organizers'>} : skipToken;
    },
    {
      onError: (error) =>
        logger.warn('Could not read community status for the editor', error),
    },
  );

  /** A community is set, but its status is not known yet. */
  const isPending = computed(
    () =>
      organizerId() !== '' &&
      !query.error() &&
      (query.isLoading() || query.data() === undefined),
  );
  const isDraft = computed(
    () => !isPending() && !query.error() && query.data()?.status === 'draft',
  );
  /**
   * Platform-owned communities pay no platform fee. False until the community
   * is read, so an estimate of what the organizer earns never runs high.
   */
  const isPlatformOrganizer = computed(
    () => !query.error() && query.data()?.isPlatformOrganizer === true,
  );
  return {isDraft, isPending, isPlatformOrganizer};
}
