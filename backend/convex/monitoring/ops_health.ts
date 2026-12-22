import {v} from 'convex/values';
import {internalMutation} from '../_generated/server';
import {logger} from '../lib/logger';
import {opsInvariantNameValidator} from '../lib/validators/ops_health';
import {findOpsInvariantBreach} from './_impl/invariants';

/**
 * Check one business invariant and log an ERROR line when it is broken.
 * `crons.ts` runs this once per invariant every 15 minutes, so a check that
 * fails to run does not stop the others.
 *
 * The log line is the alert: Convex streams it to Axiom, whose production
 * errors monitor emails on any ERROR line. It does not throw. A thrown error
 * would reach Sentry on every run while the breach stands, about 2,900 events
 * a month per standing breach, which the free Sentry plan's 5,000 error cap
 * cannot absorb.
 *
 * A mutation only because crons cannot call queries; it writes nothing.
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
    return null;
  },
});
