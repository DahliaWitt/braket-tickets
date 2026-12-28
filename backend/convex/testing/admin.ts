import {v} from 'convex/values';
import type {Doc, Id} from '../_generated/dataModel';
import type {MutationCtx} from '../_generated/server';
import {digestBearerToken, tokenPrefix} from '../lib/token_digests';
import {adminInviteStatusValidator} from '../lib/validators/admin_invites';
import {adminNotificationPreferenceModeValidator} from '../lib/validators/admin_notification_preferences';
import {testingMutation} from './wrappers';

interface InsertSeedAdminInviteArgs {
  email: string;
  organizerId: Id<'organizers'>;
  communityName: string;
  invitedBy: Id<'users'>;
  status?: Doc<'admin_invites'>['status'];
  expiresAt?: number;
  token?: string;
  redeemedBy?: Id<'users'>;
  redeemedAt?: number;
}

interface UpsertSeedAdminNotificationPreferenceArgs {
  userId: Id<'users'>;
  organizerId: Id<'organizers'>;
  mode?: Doc<'adminNotificationPreferences'>['mode'];
  digestHour?: number;
}

export async function insertSeedAdminInvite(
  {db}: MutationCtx,
  args: InsertSeedAdminInviteArgs,
): Promise<Id<'admin_invites'>> {
  const token = args.token ?? crypto.randomUUID();
  // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Test composite: direct insert with full control over invite state
  return await db.insert('admin_invites', {
    email: args.email,
    organizerId: args.organizerId,
    communityName: args.communityName,
    invitedBy: args.invitedBy,
    status: args.status ?? 'pending',
    expiresAt: args.expiresAt ?? Date.now() + 7 * 24 * 60 * 60 * 1000,
    tokenDigest: await digestBearerToken('admin_invite', token),
    tokenPrefix: tokenPrefix(token),
    redeemedBy: args.redeemedBy,
    redeemedAt: args.redeemedAt,
  });
}

export async function upsertSeedAdminNotificationPreference(
  {db}: MutationCtx,
  args: UpsertSeedAdminNotificationPreferenceArgs,
): Promise<Id<'adminNotificationPreferences'>> {
  const existing = await db
    .query('adminNotificationPreferences')
    .withIndex('by_user_and_community', (q) =>
      q.eq('userId', args.userId).eq('organizerId', args.organizerId),
    )
    .unique();

  /* eslint-disable no-raw-db-mutations/no-raw-db-mutation -- Upsert pattern: update-or-create with no corresponding mutation */
  if (existing) {
    await db.patch('adminNotificationPreferences', existing._id, {
      mode: args.mode ?? 'all',
      digestHour: args.digestHour ?? 9,
    });
    return existing._id;
  }

  return await db.insert('adminNotificationPreferences', {
    userId: args.userId,
    organizerId: args.organizerId,
    mode: args.mode ?? 'all',
    digestHour: args.digestHour ?? 9,
  });
  /* eslint-enable no-raw-db-mutations/no-raw-db-mutation */
}

/**
 * Seeds an admin invite directly into the database, bypassing RLS.
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const seedAdminInvite = testingMutation({
  args: {
    email: v.string(),
    organizerId: v.id('organizers'),
    communityName: v.string(),
    invitedBy: v.id('users'),
    status: v.optional(adminInviteStatusValidator),
    expiresAt: v.optional(v.number()),
    token: v.optional(v.string()),
    redeemedBy: v.optional(v.id('users')),
    redeemedAt: v.optional(v.number()),
  },
  returns: v.id('admin_invites'),
  handler: insertSeedAdminInvite,
});

/**
 * Seeds an admin notification preference row directly into the database.
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const seedAdminNotificationPreference = testingMutation({
  args: {
    userId: v.id('users'),
    organizerId: v.id('organizers'),
    mode: v.optional(adminNotificationPreferenceModeValidator),
    digestHour: v.optional(v.number()),
  },
  returns: v.id('adminNotificationPreferences'),
  handler: upsertSeedAdminNotificationPreference,
});
