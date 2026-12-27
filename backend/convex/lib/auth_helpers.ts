/**
 * Internal-query wrapper and compatibility re-export for auth identity helpers.
 *
 * Auth helper implementations live in `./auth_identity` so feature modules do
 * not import a registered-function module. Keep this file limited to
 * `getAuthUserIdInternal` plus thin re-exports.
 */

import {v} from 'convex/values';
import {internalQuery} from '../_generated/server';
import {getAuthUserId} from './auth_identity';

export {
  lookupUserByBetterAuthUserId,
  lookupUserByNormalizedEmail,
  lookupUserByBetterAuthUserIdOrThrow,
  lookupUserByNormalizedEmailOrThrow,
  findConflictingEmailOwner,
  getAuthUser,
  getAuthUserId,
  getAuthUserInAction,
  requireUser,
} from './auth_identity';

/**
 * Internal query to get the current user ID from auth context.
 * For use by actions that need the user ID.
 */
export const getAuthUserIdInternal = internalQuery({
  args: {},
  returns: v.union(v.id('users'), v.null()),
  handler: async (ctx) => {
    return await getAuthUserId(ctx);
  },
});
