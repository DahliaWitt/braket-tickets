import type {Type} from '@angular/core';
import {CommunityAdminSkeletonComponent} from '@/features/admin/pages/community-admin/community-admin-skeleton.component';

/**
 * Skeletons that routes name in `data: {skeleton}`. They ship with the layout,
 * so they are ready before the page they stand in for. Routes should import
 * only the `PageSkeleton` type, to keep them out of the main bundle.
 */
export const PAGE_SKELETONS = {
  'community-admin': CommunityAdminSkeletonComponent,
} satisfies Record<string, Type<unknown>>;

export type PageSkeleton = keyof typeof PAGE_SKELETONS;
