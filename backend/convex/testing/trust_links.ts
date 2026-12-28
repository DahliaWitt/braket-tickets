import {v} from 'convex/values';
import {literals} from 'convex-helpers/validators';
import {testingMutation} from './wrappers';
import {addSeedTrustLink} from './communities';

/**
 * Seeds a vetting trust link directly into the database, bypassing RLS.
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const seedTrustLink = testingMutation({
  args: {
    trustingOrganizerId: v.id('organizers'),
    trustedOrganizerId: v.id('organizers'),
    createdBy: v.id('users'),
    status: v.optional(literals('active', 'paused', 'revoked')),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (args.status && args.status !== 'active') {
      return null;
    }
    await addSeedTrustLink(
      ctx,
      args.trustingOrganizerId,
      args.trustedOrganizerId,
    );
    return null;
  },
});
