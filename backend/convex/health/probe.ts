import {v} from 'convex/values';
import {internalQuery} from '../_generated/server';

/**
 * Database read probe for `GET /api/health`.
 *
 * One indexed read, capped at a single document, against a tiny table
 * (`emailProviderCircuit` holds at most one row per email provider). The row,
 * or its absence, is discarded. It never writes.
 *
 * `minuteBucket` is unused by the handler on purpose. Convex caches query
 * results by function, args, and caller identity, so a no-arg probe would be
 * served from cache after its first run and prove nothing about the database.
 * The caller passes the current minute, so the probe runs for real at most
 * once per minute and repeat calls within that minute hit the cache.
 */
export const probeDatabase = internalQuery({
  args: {minuteBucket: v.number()},
  returns: v.null(),
  handler: async (ctx) => {
    await ctx.db.query('emailProviderCircuit').withIndex('by_provider').first();
    return null;
  },
});
