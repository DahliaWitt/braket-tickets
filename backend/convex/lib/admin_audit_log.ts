import type {Doc, Id} from '../_generated/dataModel';
import type {MutationCtx} from '../_generated/server';
import {
  getAdminAuditCategoryForAction,
  type AdminAuditAction,
} from './admin_audit_actions';
import {getRequestMetadataSafe} from './request_metadata';

export type AdminAuditLogInsert = Omit<
  Doc<'adminAuditLogs'>,
  '_id' | '_creationTime' | 'action'
> & {
  action: AdminAuditAction;
};

type AdminAuditLogDb = Pick<MutationCtx['db'], 'insert'>;
type AdminAuditLogWriteCtx = {
  db: AdminAuditLogDb;
  // When present, platform request metadata (client IP / User-Agent) is
  // captured onto the audit row unless the entry already provides it.
  // Scheduler-deferred writers lose request metadata at execution time —
  // they must capture before scheduling and pass ipAddress/userAgent in args.
  meta?: MutationCtx['meta'];
};

/**
 * Inserts an admin audit log entry, adding its category and any missing
 * request metadata.
 */
export async function insertAdminAuditLog(
  ctx: AdminAuditLogWriteCtx,
  entry: AdminAuditLogInsert,
): Promise<Id<'adminAuditLogs'>> {
  const requestMetadata =
    ctx.meta !== undefined &&
    (entry.ipAddress === undefined || entry.userAgent === undefined)
      ? await getRequestMetadataSafe({meta: ctx.meta})
      : null;

  return await ctx.db.insert('adminAuditLogs', {
    ...entry,
    actionCategory: getAdminAuditCategoryForAction(entry.action),
    ipAddress: entry.ipAddress ?? requestMetadata?.ip ?? undefined,
    userAgent: entry.userAgent ?? requestMetadata?.userAgent ?? undefined,
  });
}
