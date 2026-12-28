import type {Id} from '../_generated/dataModel';
import type {MutationCtx} from '../_generated/server';

/**
 * Seeds an upload record from before uploads stored their owner. It has no
 * `uploaderUserId`, so confirming it must be refused.
 */
export async function insertSeedLegacyUpload(
  ctx: MutationCtx,
  storageId: Id<'_storage'>,
): Promise<void> {
  // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Legacy shape that production no longer writes
  await ctx.db.insert('confirmedUploads', {
    storageId,
    confirmedAt: Date.now(),
  });
}
