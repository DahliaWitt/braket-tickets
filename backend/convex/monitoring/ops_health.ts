import {v} from 'convex/values';
import {internalMutation} from '../_generated/server';
import {logger} from '../lib/logger';
import {
  findOpsInvariantBreaches,
  opsInvariantNameValidator,
} from './_impl/invariants';

/**
 * Log one error line per broken business invariant. Runs from the
 * `ops health sweep` cron. The message names only the invariant, so Sentry
 * groups each invariant into one issue; counts and the runbook link go in
 * the structured argument. A healthy run logs nothing.
 *
 * A mutation only because crons cannot call queries; it writes nothing.
 */
export const runOpsHealthSweep = internalMutation({
  args: {},
  returns: v.object({breached: v.array(opsInvariantNameValidator)}),
  handler: async (ctx) => {
    const breaches = await findOpsInvariantBreaches(ctx.db, Date.now());
    for (const {invariant, count, capped, runbook} of breaches) {
      logger.error('ops-health', `invariant breach: ${invariant}`, {
        count,
        capped,
        runbook,
      });
    }
    return {breached: breaches.map((b) => b.invariant)};
  },
});
