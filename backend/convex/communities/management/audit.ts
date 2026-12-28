import {
  paginationOptsValidator,
  paginationResultValidator,
} from 'convex/server';
import {v} from 'convex/values';
import {internalMutation, query} from '../../_generated/server';
import {requireManageCommunity} from '../../lib/access';
import {
  AUDIT_LOG_RETENTION_MS,
  auditLog,
  auditLogMetadataValidator,
} from '../../lib/audit_log';
import {requireUser} from '../../lib/auth_identity';

/** Lists what a community's admins did, newest first. */
export const listAuditLogs = query({
  args: {
    organizerId: v.id('organizers'),
    sinceTimestamp: v.optional(v.number()),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(
    auditLogMetadataValidator.extend({
      _id: v.string(),
      createdAt: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    const {_id: userId} = await requireUser(ctx);
    await requireManageCommunity(ctx, userId, args.organizerId);

    const result = await auditLog.paginate(
      ctx,
      args.organizerId,
      args.paginationOpts,
      {since: args.sinceTimestamp},
    );
    const page = await Promise.all(
      result.page.map(async ({_id, createdAt, metadata}) => {
        if (!metadata) return [];
        const {eventId, ...entry} = metadata;
        // Link only to events these admins can still open. The event may have
        // been deleted or moved to another community since.
        const event = eventId ? await ctx.db.get('events', eventId) : null;
        const isLinked = event?.organizerId === args.organizerId;
        return [{_id, createdAt, ...entry, ...(isLinked ? {eventId} : {})}];
      }),
    );
    return {...result, page: page.flat()};
  },
});

/**
 * Sets how long entries are kept. The component deletes nothing until this has
 * run, so the deploy workflows run it after every Convex deploy.
 */
export const configureRetention = internalMutation({
  args: {},
  returns: v.null(),
  handler: (ctx) => auditLog.configure(ctx, AUDIT_LOG_RETENTION_MS),
});
