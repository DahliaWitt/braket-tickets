import {v} from 'convex/values';
import {paginationOptsValidator} from 'convex/server';
import {
  action,
  internalQuery,
  mutation,
  query,
  type QueryCtx,
} from '../_generated/server';
import type {Doc, Id} from '../_generated/dataModel';
import {
  getAuthUser,
  getAuthUserInAction,
  requireUser,
} from '../lib/auth_identity';
import {adapterFindMany} from '../lib/better_auth_adapter';
import {normalizeEmail, sanitizeName} from '../lib/validation';
import {isPlatformAdmin, requireManageCommunity} from '../lib/access';
import {
  communityMemberListSourceValidator,
  connectedAccountValidator,
  currentUserValidator,
  internalUserValidator,
  userApplicationPageValidator,
  userApplicationSearchResultValidator,
  userProfileValidator,
} from '../lib/users/validators';
import {
  resolveNonRootOrganizerScope,
  stripSensitiveUserFields,
} from '../lib/users/helpers';
import {throwInvalidInput, throwNotFound} from '../lib/errors';
import {
  assertCanRevokeMembership,
  revokeMembershipAndCreateAuditLog,
} from '../lib/users/membership';
import {getUserCommunities} from '../lib/authz';
import {
  EMPTY_USER_APPLICATION_PAGE,
  loadDirectCommunityMemberPage,
  loadSharedCommunityMemberPage,
  searchCommunityMembers,
} from '../lib/users/community_members';

const teamManagementUserLookupValidator = v.object({
  _id: v.id('users'),
  email: v.optional(v.string()),
});

async function resolveCurrentUserDefaultCommunityAdminOrganizerId(
  ctx: QueryCtx,
  user: Doc<'users'>,
  communityAdminOrganizerIds: Id<'organizers'>[],
  rootAdmin: boolean,
): Promise<Id<'organizers'> | undefined> {
  const defaultOrganizerId = user.defaultCommunityAdminOrganizerId;
  if (!defaultOrganizerId) return undefined;

  if (rootAdmin) {
    const organizer = await ctx.db.get('organizers', defaultOrganizerId);
    return organizer ? defaultOrganizerId : undefined;
  }

  return communityAdminOrganizerIds.includes(defaultOrganizerId)
    ? defaultOrganizerId
    : undefined;
}

/**
 * Returns the currently authenticated user.
 *
 * @returns The user document if authenticated, otherwise null.
 */
export const current = query({
  args: {},
  returns: v.union(currentUserValidator, v.null()),
  handler: async (ctx) => {
    const user = await getAuthUser(ctx);
    if (!user) return null;
    const safeUser = stripSensitiveUserFields(user);
    const communityAdminOrganizerIds = await getUserCommunities(ctx, user._id);
    const rootAdmin = await isPlatformAdmin(ctx, user._id);
    const defaultCommunityAdminOrganizerId =
      await resolveCurrentUserDefaultCommunityAdminOrganizerId(
        ctx,
        user,
        communityAdminOrganizerIds,
        rootAdmin,
      );
    return {
      ...safeUser,
      ...(defaultCommunityAdminOrganizerId
        ? {defaultCommunityAdminOrganizerId}
        : {}),
      isRootAdmin: rootAdmin,
      communityAdminOrganizerIds,
      id: user._id, // Compatibility with frontend expecting .id
    };
  },
});

/**
 * Retrieves a user by ID with privacy controls.
 *
 * - If the requester is the user themselves or an admin, returns the full user object.
 * - If the requester is a third party, returns a filtered "Public Profile" object
 *   containing only non-sensitive fields (name, image).
 * - Throws if unauthenticated; returns null if user is not found.
 *
 * @param id - The ID of the user to fetch.
 */
export const get = query({
  args: {id: v.id('users')},
  returns: v.union(userProfileValidator, v.null()),
  handler: async (ctx, args) => {
    const requester = await requireUser(ctx);

    const user = await ctx.db.get('users', args.id);
    if (!user) return null;

    const safeUser = stripSensitiveUserFields(user);

    if (user._id === requester._id) {
      return safeUser;
    }

    // Check if requester is root admin (only root admins get full profile access)
    if (await isPlatformAdmin(ctx, requester._id)) {
      return safeUser;
    }

    // Public Profile Filtering
    return {
      _id: user._id,
      _creationTime: user._creationTime,
      name: user.name,
      image: user.image,
      // Explicitly exclude sensitive fields like email and roles.
    };
  },
});

/**
 * Updates the authenticated user's profile information.
 *
 * Only the fields the caller sends are written; an omitted field keeps its
 * stored value. The name is trimmed and capped at 100 chars.
 *
 * @param name - (Optional) New display name. Must not be blank.
 * @param image - (Optional) Profile image URL/ID.
 * @throws INVALID_INPUT if `name` is sent blank.
 */
export const update = mutation({
  args: {
    name: v.optional(v.string()),
    image: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const {_id: userId} = await requireUser(ctx);

    // Build the patch from the fields the caller actually sent. Convex `patch`
    // deletes any field set to `undefined`, so an omitted arg must not appear
    // as a key at all.
    // SECURITY: Explicit field mapping instead of spread to prevent accidental
    // inclusion of new sensitive fields if the args type ever expands.
    const updates: Partial<Pick<Doc<'users'>, 'name' | 'image'>> = {};
    if (args.name !== undefined) {
      // Trim and length-cap the name. It is stored as typed; sinks escape it.
      const safeName = sanitizeName(args.name);
      if (safeName === undefined) {
        throwInvalidInput('Name is required', {fieldName: 'name'});
      }
      updates.name = safeName;
    }
    if (args.image !== undefined) {
      updates.image = args.image;
    }

    await ctx.db.patch('users', userId, updates);
    return null;
  },
});

/**
 * Saves the authenticated user's preferred community-admin landing community.
 */
export const setDefaultCommunityAdminOrganizer = mutation({
  args: {
    organizerId: v.id('organizers'),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const {_id: userId} = await requireUser(ctx);
    const organizer = await ctx.db.get('organizers', args.organizerId);
    if (!organizer) {
      throwNotFound('Community');
    }

    await requireManageCommunity(ctx, userId, args.organizerId);
    await ctx.db.patch('users', userId, {
      defaultCommunityAdminOrganizerId: args.organizerId,
    });
    return null;
  },
});

/**
 * Resolves an existing platform user by exact email for community team
 * management flows. The organizer argument gates access to callers who can
 * manage that community, but the lookup is intentionally not scoped to current
 * community members.
 */
export const findByExactEmailForAdmin = query({
  args: {email: v.string(), organizerId: v.id('organizers')},
  returns: v.union(teamManagementUserLookupValidator, v.null()),
  handler: async (ctx, args) => {
    const user = await getAuthUser(ctx);
    if (!user) return null;

    await requireManageCommunity(ctx, user._id, args.organizerId);

    const email = normalizeEmail(args.email);
    if (!email) return null;

    const match = await ctx.db
      .query('users')
      .withIndex('email', (q) => q.eq('email', email))
      .first();

    return match ? {_id: match._id, email: match.email} : null;
  },
});

/**
 * Lists active community members with their latest application snapshot directly
 * from authz via scoped cursor pagination. Admin only.
 *
 * Supports direct members (`source: 'ours'`, default) and members of a specific
 * trusted community (`source: 'shared'` + `trustedOrganizerId`).
 */
export const listWithApplications = query({
  args: {
    paginationOpts: paginationOptsValidator,
    organizerId: v.id('organizers'),
    source: v.optional(communityMemberListSourceValidator),
    trustedOrganizerId: v.optional(v.id('organizers')),
  },
  returns: userApplicationPageValidator,
  handler: async (ctx, args) => {
    const user = await getAuthUser(ctx);
    if (!user) return EMPTY_USER_APPLICATION_PAGE;

    const organizerScope = await resolveNonRootOrganizerScope(
      ctx,
      user,
      args.organizerId,
    );
    if (!organizerScope) {
      return EMPTY_USER_APPLICATION_PAGE;
    }

    if (args.source === 'shared') {
      if (!args.trustedOrganizerId) {
        return EMPTY_USER_APPLICATION_PAGE;
      }
      return await loadSharedCommunityMemberPage(
        ctx,
        organizerScope,
        args.trustedOrganizerId,
        args.paginationOpts,
      );
    }

    return await loadDirectCommunityMemberPage(
      ctx,
      organizerScope,
      args.paginationOpts,
    );
  },
});

/**
 * Searches active community members by exact email, email prefix, or name.
 * Sets `searchCapped: true` whenever a broad global query cannot exhaustively
 * check every candidate so the UI can prompt the admin to narrow the search.
 */
export const searchMembers = query({
  args: {
    organizerId: v.id('organizers'),
    search: v.string(),
    source: v.optional(communityMemberListSourceValidator),
    trustedOrganizerId: v.optional(v.id('organizers')),
  },
  returns: userApplicationSearchResultValidator,
  handler: async (ctx, args) => {
    const user = await getAuthUser(ctx);
    if (!user) return {results: [], searchCapped: false};

    const organizerScope = await resolveNonRootOrganizerScope(
      ctx,
      user,
      args.organizerId,
    );
    if (!organizerScope) {
      return {results: [], searchCapped: false};
    }

    const searchTerm = args.search.trim();
    if (!searchTerm) {
      return {results: [], searchCapped: false};
    }

    if (args.source === 'shared') {
      if (!args.trustedOrganizerId) {
        return {results: [], searchCapped: false};
      }
      return await searchCommunityMembers(ctx, organizerScope, searchTerm, {
        source: 'shared',
        trustedOrganizerId: args.trustedOrganizerId,
      });
    }

    return await searchCommunityMembers(ctx, organizerScope, searchTerm, {
      source: 'ours',
    });
  },
});

/**
 * Revokes a user's membership. Admin only.
 *
 * Community-scoped revocations are recorded on the user's application history.
 * Root admins can revoke for any organizer, and community admins must provide
 * their own organizerId to scope the action.
 *
 * @param userId - The ID of the user to revoke.
 * @param organizerId - Required organizer scope for the revocation.
 */
export const revokeMembership = mutation({
  args: {userId: v.id('users'), organizerId: v.id('organizers')},
  returns: v.null(),
  handler: async (ctx, args) => {
    const {_id: adminId} = await requireUser(ctx);

    await assertCanRevokeMembership(ctx, {
      adminId,
      organizerId: args.organizerId,
    });

    await revokeMembershipAndCreateAuditLog(ctx, {
      adminId,
      userId: args.userId,
      organizerId: args.organizerId,
    });
  },
});

/**
 * Retrieves all connected auth accounts (e.g., Google) for the current user.
 *
 * Note: This is an ACTION (not a query) because it needs to use ctx.runQuery()
 * to access the Better Auth component's adapter. Component adapters can only be
 * accessed via runQuery/runMutation from action context.
 *
 * @returns Array of account details including provider name and provider-specific ID.
 */
export const getConnectedAccounts = action({
  args: {},
  returns: v.array(connectedAccountValidator),
  handler: async (ctx) => {
    type ConnectedAccount = {
      id: string;
      provider: string;
      providerId: string;
      providerEmail?: string;
      isEmailVerified?: boolean;
      created: string;
      updated?: string;
    };

    const betterAuthUser = await getAuthUserInAction(ctx);
    if (!betterAuthUser?._id) return [];

    const accounts = await adapterFindMany(ctx, {
      model: 'account',
      where: [{field: 'userId', value: betterAuthUser._id}],
      paginationOpts: {
        numItems: 100,
        cursor: null,
      },
    });

    const normalizedAccounts: ConnectedAccount[] = [];

    for (const [index, account] of accounts.entries()) {
      const connectedProvider = account['providerId'];
      const accountIdentifier = account['accountId'];
      const providerEmail = account['email'];
      const emailVerified = account['emailVerified'];
      const createdAt = account['createdAt'];
      const updatedAt = account['updatedAt'];
      if (
        typeof connectedProvider !== 'string' ||
        typeof accountIdentifier !== 'string' ||
        typeof createdAt !== 'number'
      ) {
        continue;
      }

      normalizedAccounts.push({
        id: `${connectedProvider}-${accountIdentifier}-${index}`,
        provider: connectedProvider,
        providerId: accountIdentifier,
        ...(typeof providerEmail === 'string' ? {providerEmail} : {}),
        ...(typeof emailVerified === 'boolean'
          ? {isEmailVerified: emailVerified}
          : {}),
        created: new Date(createdAt).toISOString(),
        ...(typeof updatedAt === 'number'
          ? {updated: new Date(updatedAt).toISOString()}
          : {}),
      });
    }

    return normalizedAccounts;
  },
});

/**
 * Internal query to fetch a user by ID.
 *
 * @param id - User ID.
 * @returns User document.
 */
export const getInternal = internalQuery({
  args: {id: v.id('users')},
  returns: v.union(internalUserValidator, v.null()),
  handler: async (ctx, args) => {
    return await ctx.db.get('users', args.id);
  },
});
