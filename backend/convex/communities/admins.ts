import {v} from 'convex/values';
import {mutation, query} from '../_generated/server';
import {communityUserRowValidator} from '../lib/users/validators';
import {
  grantCommunityAdmin,
  isCommunityMemberOf,
  listCommunityAdmins,
  getCommunityAdminContext,
  revokeCommunityAdmin,
} from './_impl/admins';

export const grant = mutation({
  args: {userId: v.id('users'), organizerId: v.optional(v.id('organizers'))},
  returns: v.null(),
  handler: async (ctx, args) => grantCommunityAdmin(ctx, args),
});

export const revoke = mutation({
  args: {userId: v.id('users'), organizerId: v.optional(v.id('organizers'))},
  returns: v.null(),
  handler: async (ctx, args) => revokeCommunityAdmin(ctx, args),
});

export const listByCommunity = query({
  args: {organizerId: v.id('organizers')},
  returns: v.array(communityUserRowValidator),
  handler: async (ctx, args) => listCommunityAdmins(ctx, args),
});

// Read the caller and their access together so a reconnect cannot pair a
// different user's community list with the previous user's settings draft.
export const getMyAdminContext = query({
  args: {},
  returns: v.object({
    userId: v.id('users'),
    communityIds: v.array(v.id('organizers')),
  }),
  handler: getCommunityAdminContext,
});

// Older clients expect a bare list of IDs.
export const listMyCommunities = query({
  args: {},
  returns: v.array(v.id('organizers')),
  handler: async (ctx) => (await getCommunityAdminContext(ctx)).communityIds,
});

export const isMemberOf = query({
  args: {organizerId: v.id('organizers')},
  returns: v.boolean(),
  handler: async (ctx, args) => isCommunityMemberOf(ctx, args),
});
