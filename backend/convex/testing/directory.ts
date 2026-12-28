import type {Doc, Id} from '../_generated/dataModel';
import type {MutationCtx} from '../_generated/server';

/**
 * Inserts one organizer directory row as given, without deriving it from the
 * application or membership. For stale rows, which production writes cannot
 * produce, and for large directories, where deriving each row is too slow.
 */
export async function insertSeedDirectoryRow(
  ctx: MutationCtx,
  row: {
    organizerId: Id<'organizers'>;
    userId: Id<'users'>;
    applicationId: Id<'applications'>;
    applicationStatus: Doc<'applications'>['status'];
    sortTime: number;
    communityAccessSource?: Doc<'organizer_user_directory'>['communityAccessSource'];
  },
): Promise<void> {
  // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Rows that skip the production projection
  await ctx.db.insert('organizer_user_directory', {
    ...row,
    applicationCreationTime: row.sortTime,
    applicationAnswers: {},
  });
}

/** Marks a queued rebuild as running, without starting its scheduled work. */
export async function markSeedDirectoryRebuildRunning(
  ctx: MutationCtx,
  rebuildId: Id<'organizer_user_directory_rebuilds'>,
): Promise<void> {
  // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Holds a scheduled job mid-run
  await ctx.db.patch('organizer_user_directory_rebuilds', rebuildId, {
    status: 'running',
  });
}

/** Marks a queued membership update as running, without starting its work. */
export async function markSeedMembershipPropagationRunning(
  ctx: MutationCtx,
  propagationId: Id<'organizer_user_directory_membership_propagations'>,
): Promise<void> {
  // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Holds a scheduled job mid-run
  await ctx.db.patch(
    'organizer_user_directory_membership_propagations',
    propagationId,
    {status: 'running'},
  );
}
