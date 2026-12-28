import {Events} from '@vllnt/convex-events';
import {v, type Infer} from 'convex/values';
import {components} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import type {MutationCtx} from '../_generated/server';

export const AUDIT_LOG_RETENTION_MS = 365 * 24 * 60 * 60 * 1000;

/** Names are copied in at write time, so entries outlive renames and deletes. */
export const auditLogMetadataValidator = v.object({
  actorName: v.string(),
  summary: v.string(),
  eventId: v.optional(v.id('events')),
});

/** Each community's audit log is one event feed, keyed by its organizer ID. */
export const auditLog = new Events<Infer<typeof auditLogMetadataValidator>>(
  components.auditLog,
);

type AuditLogWriteCtx = {
  db: Pick<MutationCtx['db'], 'get'>;
  runMutation: MutationCtx['runMutation'];
};

/**
 * Records something an admin did, for the other admins of the same community.
 * Entries commit or roll back with the calling mutation.
 */
export async function recordAuditLog(
  ctx: AuditLogWriteCtx,
  entry: {
    organizerId: Id<'organizers'>;
    actorId: Id<'users'>;
    type: string;
    /** Past-tense sentence shown in the audit log, e.g. `Updated event "Afters"`. */
    summary: string;
    /** Links the entry to the event's manage page. Omit once it is deleted. */
    eventId?: Id<'events'>;
  },
): Promise<void> {
  const {organizerId, actorId, type, summary, eventId} = entry;
  await auditLog.record(ctx, organizerId, type, {
    actorRef: actorId,
    metadata: {
      actorName: await auditUserName(ctx, actorId),
      summary,
      ...(eventId !== undefined ? {eventId} : {}),
    },
  });
}

export async function auditUserName(
  ctx: Pick<AuditLogWriteCtx, 'db'>,
  userId: Id<'users'>,
): Promise<string> {
  const user = await ctx.db.get('users', userId);
  return user?.name ?? 'Unknown';
}
