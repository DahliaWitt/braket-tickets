import {v} from 'convex/values';
import {pick} from 'convex-helpers';
import {literals, systemFields} from 'convex-helpers/validators';
import {
  applicationAnswersValidator,
  applicationStatusValidator,
} from '../../lib/validators/applications';

/** `users` table columns; schema.ts builds the table from these. */
export const userFields = {
  name: v.optional(v.string()),
  image: v.optional(v.string()), // Standard auth field
  email: v.optional(v.string()),
  /**
   * Stable Better Auth user id for primary auth identity lookup.
   */
  betterAuthUserId: v.optional(v.string()),

  // Account attributes
  /**
   * Temporary storage for new email address during change flow.
   */
  pendingEmail: v.optional(v.string()),
  /**
   * Secure token to verify email change request.
   */
  emailChangeToken: v.optional(v.string()),
  /**
   * Expiration timestamp (ms since epoch) for the email change token.
   * Tokens are valid for 1 hour after creation.
   */
  emailChangeTokenExpiry: v.optional(v.number()),
  /**
   * Timestamp (ms since epoch) when the auth email was verified.
   */
  emailVerificationTime: v.optional(v.number()),
  /**
   * Whether the Better Auth user email is currently verified.
   */
  authEmailVerified: v.optional(v.boolean()),
  /**
   * Timestamp (ms since epoch) when the user accepted terms during social signup completion.
   */
  termsAcceptedAt: v.optional(v.number()),
  /**
   * Durable gate for first-time social users who have not completed post-auth setup yet.
   */
  socialSignupCompletionRequired: v.optional(v.boolean()),
  /**
   * If true, the user has opted out of all marketing emails platform-wide.
   * Takes precedence over per-organizer preferences.
   */
  globalMarketingOptOut: v.optional(v.boolean()),
  /**
   * Preferred community-admin landing community.
   */
  defaultCommunityAdminOrganizerId: v.optional(v.id('organizers')),
};

/**
 * User fields returned to clients. Lists each field on purpose: a new column
 * stays private until it is added here.
 */
export const userProfileFields = {
  ...systemFields('users'),
  ...pick(userFields, [
    'name',
    'image',
    'email',
    'betterAuthUserId',
    'authEmailVerified',
    'pendingEmail',
    'emailVerificationTime',
    'termsAcceptedAt',
    'socialSignupCompletionRequired',
    'globalMarketingOptOut',
  ]),
};

export const currentUserFields = {
  ...userProfileFields,
  isRootAdmin: v.boolean(),
  communityAdminOrganizerIds: v.array(v.id('organizers')),
  defaultCommunityAdminOrganizerId: v.optional(v.id('organizers')),
};

export const userProfileValidator = v.object(userProfileFields);

export const currentUserValidator = v.object({
  ...currentUserFields,
  id: v.id('users'),
});

/** Raw `users` document, for internal functions that return it unstripped. */
export const internalUserValidator = v.object({
  ...systemFields('users'),
  ...userFields,
});

export const connectedAccountValidator = v.object({
  id: v.string(),
  provider: v.string(),
  providerId: v.string(),
  providerEmail: v.optional(v.string()),
  isEmailVerified: v.optional(v.boolean()),
  created: v.string(),
  updated: v.optional(v.string()),
});

export const communityAccessSourceValidator = literals(
  'approved_application',
  'magic_link',
  'direct_member',
  'shared',
);

export const communityMemberListSourceValidator = v.union(
  v.literal('ours'),
  v.literal('shared'),
);

export const userApplicationValidator = v.object({
  _id: v.id('applications'),
  _creationTime: v.number(),
  userId: v.id('users'),
  organizerId: v.optional(v.id('organizers')),
  status: applicationStatusValidator,
  processedBy: v.optional(v.id('users')),
  denyReason: v.optional(v.string()),
  reason: v.optional(v.string()),
  answers: applicationAnswersValidator,
});

export const userApplicationRowValidator = v.object({
  user: userProfileValidator,
  application: v.nullable(userApplicationValidator),
  isCommunityAdmin: v.optional(v.boolean()),
  communityAccessSource: v.optional(communityAccessSourceValidator),
  trustedViaOrganizerName: v.optional(v.string()),
});

export const userApplicationPageValidator = v.object({
  page: v.array(userApplicationRowValidator),
  isDone: v.boolean(),
  continueCursor: v.string(),
});

export const userApplicationSearchResultValidator = v.object({
  results: v.array(userApplicationRowValidator),
  searchCapped: v.boolean(),
});

export const communityUserRowValidator = v.object({
  _id: v.id('users'),
  userId: v.id('users'),
  organizerId: v.id('organizers'),
  displayName: v.string(),
  email: v.optional(v.string()),
});

export const communityUserSearchResultValidator = v.object({
  results: v.array(communityUserRowValidator),
  searchCapped: v.boolean(),
});
