import {v} from 'convex/values';
import {internalMutation} from '../_generated/server';
import {logger} from '../lib/logger';
import {opsInvariantNameValidator} from '../lib/validators/ops_health';
import {
  findOpsInvariantBreach,
  opsInvariantBreachMessage,
} from './_impl/invariants';

/**
 * Check one business invariant and throw when it is broken. `crons.ts` runs
 * this once per invariant every 15 minutes.
 *
 * The throw is the alert: Convex's exception reporting sends thrown errors to
 * Sentry and nothing else. One invariant per run, because a run can throw
 * only once and one breach must not hide another. Counts and the runbook link
 * go in the log line, which shares the failed run's request id.
 *
 * A mutation only because crons cannot call queries; it writes nothing, so
 * the rollback on throw loses nothing.
 */
export const checkOpsInvariant = internalMutation({
  args: {invariant: opsInvariantNameValidator},
  returns: v.null(),
  handler: async (ctx, {invariant}) => {
    const breach = await findOpsInvariantBreach(ctx.db, invariant, Date.now());
    if (breach === null) return null;
    logger.error('ops-health', `invariant breach: ${invariant}`, {
      count: breach.count,
      capped: breach.capped,
      runbook: breach.runbook,
    });
    throw new Error(opsInvariantBreachMessage(invariant));
  },
});
