import type {WithoutSystemFields} from 'convex/server';
import type {Doc, Id} from '../_generated/dataModel';
import type {MutationCtx} from '../_generated/server';

/** Seeds a row in the retired audit table, which production no longer writes. */
export async function insertSeedLegacyAuditLog(
  ctx: MutationCtx,
  row: WithoutSystemFields<Doc<'adminAuditLogs'>>,
): Promise<Id<'adminAuditLogs'>> {
  // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Retired table with no writer left
  return await ctx.db.insert('adminAuditLogs', row);
}
