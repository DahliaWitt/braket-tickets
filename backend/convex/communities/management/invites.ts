import {v} from 'convex/values';
import {mutation} from '../../_generated/server';
import {redeemInvite as redeemInviteImpl} from './_impl/invites';

/**
 * Redeem an admin invite token. Authenticated user only.
 * Grants community_admin role for the invite's organizer to the caller.
 */
export const redeem = mutation({
  args: {
    token: v.string(),
  },
  returns: v.object({
    organizerId: v.id('organizers'),
  }),
  handler: redeemInviteImpl,
});
