import type {Id} from '../../_generated/dataModel';
import type {MutationCtx, QueryCtx} from '../../_generated/server';
import {recordAuditLog} from '../../lib/audit_log';
import {
  requirePlatformAdmin,
  isPlatformAdmin,
  canManageCommunity,
} from '../../lib/access';
import {requireUser} from '../../lib/auth_identity';
import {derivePublicationStatus} from '../../lib/community_status';
import {rateLimiter} from '../../lib/rate_limits';
import {
  cascadeUnpublishEvents,
  deleteOrganizerTrustLinks,
} from '../../lib/communities/lifecycle';
import {
  findOrganizerBySlugOrId,
  mapAdminCommunitiesWithLogoUrls,
} from '../../lib/communities/read_models';
import {
  cleanupRemovedVettingQuestionAnswers,
  getRemovedVettingQuestionIds,
} from '../../lib/communities/vetting';
import {
  type CommunityCreateFields,
  type CommunityUpdateFields,
  buildCommunityUpdatePatch,
  prepareCommunityCreateData,
} from '../../lib/communities/writes';
import {throwAppError, throwInvalidState} from '../../lib/errors';
import {releaseImage} from '../../lib/images';

export async function getAdminCommunity(
  ctx: QueryCtx,
  args: {id: Id<'organizers'>},
) {
  const {_id: userId} = await requireUser(ctx);

  const organizer = await ctx.db.get('organizers', args.id);
  if (!organizer) return null;

  if (!(await canManageCommunity(ctx, userId, organizer._id))) {
    return null;
  }

  const [communityWithLogoUrl] = await mapAdminCommunitiesWithLogoUrls(ctx, [
    organizer,
  ]);
  return communityWithLogoUrl ?? null;
}

export async function getAdminCommunityBySlugOrId(
  ctx: QueryCtx,
  args: {slugOrId: string},
) {
  const {_id: userId} = await requireUser(ctx);

  const organizer = await findOrganizerBySlugOrId(ctx.db, args.slugOrId);
  if (!organizer) return null;

  if (!(await canManageCommunity(ctx, userId, organizer._id))) {
    return null;
  }

  const [communityWithLogoUrl] = await mapAdminCommunitiesWithLogoUrls(ctx, [
    organizer,
  ]);
  return communityWithLogoUrl ?? null;
}

export async function createCommunity(
  ctx: MutationCtx,
  args: CommunityCreateFields,
): Promise<Id<'organizers'>> {
  const {_id: userId} = await requireUser(ctx);
  await requirePlatformAdmin(ctx, userId);

  const organizerId = await ctx.db.insert(
    'organizers',
    await prepareCommunityCreateData(ctx.db, args),
  );
  return organizerId;
}

export async function updateCommunity(
  ctx: MutationCtx,
  args: CommunityUpdateFields & {id: Id<'organizers'>},
): Promise<null> {
  const {_id: userId} = await requireUser(ctx);

  const organizer = await ctx.db.get('organizers', args.id);
  if (!organizer) {
    throwAppError('NOT_FOUND', 'Community not found');
  }

  if (!(await isPlatformAdmin(ctx, userId))) {
    const hasCommunityAdminAccess = await canManageCommunity(
      ctx,
      userId,
      args.id,
    );
    if (!hasCommunityAdminAccess) {
      throwAppError('NOT_FOUND', 'Community not found');
    }
  }

  await rateLimiter.limit(ctx, 'updateOrganizer', {
    key: userId,
    throws: true,
  });

  const updates = await buildCommunityUpdatePatch(
    ctx.db,
    userId,
    organizer,
    args.id,
    args,
  );

  if (Object.keys(updates).length > 0) {
    await ctx.db.patch('organizers', args.id, updates);
  }

  if (
    updates.logoStorageId !== undefined &&
    organizer.logoStorageId &&
    organizer.logoStorageId !== updates.logoStorageId
  ) {
    await releaseImage(ctx, organizer.logoStorageId);
  }

  const changes = ['Updated community settings'];

  if (args.status === 'draft') {
    const previousStatus = derivePublicationStatus(organizer);
    if (previousStatus === 'published') {
      const unpublishedCount = await cascadeUnpublishEvents({
        db: ctx.db,
        scheduler: ctx.scheduler,
        organizerId: args.id,
      });
      if (unpublishedCount > 0) {
        changes.push(`unpublished ${unpublishedCount} event(s)`);
      }
    }
  }

  if (args.vettingQuestions !== undefined) {
    const removedIds = getRemovedVettingQuestionIds(
      organizer.vettingQuestions,
      args.vettingQuestions,
    );

    if (removedIds.length > 0) {
      const cleanedCount = await cleanupRemovedVettingQuestionAnswers(
        ctx.db,
        args.id,
        new Set(removedIds),
      );

      if (cleanedCount > 0) {
        changes.push(
          `removed answers to deleted questions from ${cleanedCount} application(s)`,
        );
      }
    }
  }

  await recordAuditLog(ctx, {
    organizerId: args.id,
    actorId: userId,
    type: 'organizer.update',
    summary: changes.join('; '),
  });

  return null;
}

export async function removeCommunity(
  ctx: MutationCtx,
  args: {id: Id<'organizers'>},
): Promise<null> {
  const {_id: userId} = await requireUser(ctx);
  await requirePlatformAdmin(ctx, userId);

  const organizer = await ctx.db.get('organizers', args.id);
  if (!organizer) {
    throwAppError('NOT_FOUND', 'Community not found');
  }

  const events = await ctx.db
    .query('events')
    .withIndex('by_organizer_status', (q) => q.eq('organizerId', args.id))
    .first();

  if (events) {
    throwInvalidState('Cannot delete community with associated events');
  }
  // Only this row tells the hourly job which account to release it on.
  if (organizer.stripeHoldsResaleMinimum) {
    throwInvalidState(
      'Stripe is still holding $200 for this community. Try again in an hour.',
    );
  }

  await deleteOrganizerTrustLinks({
    ctx,
    adminId: userId,
    organizer,
  });

  for await (const user of ctx.db
    .query('users')
    .withIndex('by_defaultCommunityAdminOrganizerId', (q) =>
      q.eq('defaultCommunityAdminOrganizerId', args.id),
    )) {
    await ctx.db.patch('users', user._id, {
      defaultCommunityAdminOrganizerId: undefined,
    });
  }

  await ctx.db.delete('organizers', args.id);

  if (organizer.logoStorageId) {
    await releaseImage(ctx, organizer.logoStorageId);
  }

  return null;
}

export async function setPlatformOrganizer(
  ctx: MutationCtx,
  args: {
    organizerId: Id<'organizers'>;
    isPlatformOrganizer: boolean;
  },
): Promise<null> {
  const {_id: userId} = await requireUser(ctx);
  await requirePlatformAdmin(ctx, userId);

  await ctx.db.patch('organizers', args.organizerId, {
    isPlatformOrganizer: args.isPlatformOrganizer,
  });

  await recordAuditLog(ctx, {
    organizerId: args.organizerId,
    actorId: userId,
    type: 'organizer.setPlatformOrganizer',
    summary: args.isPlatformOrganizer
      ? 'Made this the platform community'
      : 'Stopped this being the platform community',
  });

  return null;
}
