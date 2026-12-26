import {v, type Infer} from 'convex/values';
import type {AssertEqual} from '../type_utils';

/**
 * How often each ops health cron runs. `crons.ts` reads it for the schedule
 * and the checks read it to size their lookback windows.
 */
export const OPS_HEALTH_SWEEP_INTERVAL_MINUTES = 15;

/**
 * Business invariants the ops health sweep checks. `crons.ts` registers one
 * cron per name, so a new name here needs only its check in
 * `monitoring/_impl/invariants.ts`.
 */
export const OPS_INVARIANT_NAMES = [
  'stripe_webhook_failed',
  'stripe_webhook_stuck_pending',
  'order_stuck_open',
  'refund_confirmation_exhausted',
  'email_delivery_failures',
  'checkout_needs_review',
] as const;
export type OpsInvariantName = (typeof OPS_INVARIANT_NAMES)[number];

export const opsInvariantNameValidator = v.union(
  v.literal(OPS_INVARIANT_NAMES[0]),
  v.literal(OPS_INVARIANT_NAMES[1]),
  v.literal(OPS_INVARIANT_NAMES[2]),
  v.literal(OPS_INVARIANT_NAMES[3]),
  v.literal(OPS_INVARIANT_NAMES[4]),
  v.literal(OPS_INVARIANT_NAMES[5]),
);

const _opsInvariantNameValidatorMatchesType: AssertEqual<
  Infer<typeof opsInvariantNameValidator>,
  OpsInvariantName
> = true;
