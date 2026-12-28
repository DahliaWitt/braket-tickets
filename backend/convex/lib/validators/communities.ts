import {v, type Infer} from 'convex/values';
import {literals} from 'convex-helpers/validators';
import {
  COMMUNITY_PUBLICATION_STATUSES,
  type CommunityPublicationStatus as SharedCommunityPublicationStatus,
} from '@shared/domain/community-publication-status';
import type {AssertEqual} from '../type_utils';

export type CommunityPublicationStatus = SharedCommunityPublicationStatus;

/** @deprecated Retained only while post-deploy cleanup drains legacy directory job tables. */
export const ORGANIZER_DIRECTORY_JOB_STATUSES = ['queued', 'running'] as const;
/** @deprecated Retained only while post-deploy cleanup drains legacy directory job tables. */
export type OrganizerDirectoryJobStatus =
  (typeof ORGANIZER_DIRECTORY_JOB_STATUSES)[number];

export const communityPublicationStatusValueValidator = literals(
  ...COMMUNITY_PUBLICATION_STATUSES,
);

export const communityPublicationStatusValidator = v.optional(
  communityPublicationStatusValueValidator,
);

const _communityPublicationStatusValidatorMatchesShared: AssertEqual<
  Infer<typeof communityPublicationStatusValueValidator>,
  SharedCommunityPublicationStatus
> = true;

/** @deprecated Retained only while post-deploy cleanup drains legacy directory job tables. */
export const organizerDirectoryJobStatusValidator = literals(
  ...ORGANIZER_DIRECTORY_JOB_STATUSES,
);

const _organizerDirectoryJobStatusValidatorMatchesType: AssertEqual<
  Infer<typeof organizerDirectoryJobStatusValidator>,
  OrganizerDirectoryJobStatus
> = true;
