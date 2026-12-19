import {v} from 'convex/values';
import {internalQuery} from '../_generated/server';

/**
 * Database reachability probe for `GET /api/health`.
 *
 * One indexed read, capped at a single document, against a tiny table
 * (`emailProviderCircuit` holds at most one row per email provider). The row,
 * or its absence, is discarded: the probe only proves the query runtime can
 * reach the database. It never writes, so unauthenticated callers cannot
 * cause contention.
 */
export const probeDatabase = internalQuery({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    await ctx.db.query('emailProviderCircuit').withIndex('by_provider').first();
    return null;
  },
});
