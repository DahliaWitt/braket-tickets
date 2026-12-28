'use node';

/* eslint-disable @convex-dev/import-wrong-runtime -- importer is 'use node'; plugin heuristic misses that. Same pattern as stripe/actions.ts. */

import type {Doc, Id} from '../../_generated/dataModel';
import type {ActionCtx} from '../../_generated/server';
import {internal} from '../../_generated/api';
import {isTestEnvironment} from '../../lib/environment';
import {logger} from '../../lib/logger';
import {summarizeStripeError} from '../../lib/stripe';
import {getStripeClient} from '../../lib/stripe_node';

/**
 * Stripe pays each organizer's balance to their bank every business day.
 *
 * Resale needs some of it to stay: the seller is refunded right away, often
 * before the buyer's payment has cleared, and on a sliding scale the buyer can
 * pay less than the seller did. So while an organizer has a resale event coming
 * up, Stripe holds back $200. It is a buffer, not a guarantee.
 */
const RESALE_MINIMUM_CENTS = 20_000;

/** A buyer waits for this at checkout, and the next checkout tries again. */
const SETTINGS_REQUEST = {timeout: 10_000, maxNetworkRetries: 1};

type ConnectedOrganizer = Pick<
  Doc<'organizers'>,
  '_id' | 'stripeConnectedAccountId' | 'stripeHoldsResaleMinimum'
>;

async function setResaleMinimum(
  ctx: Pick<ActionCtx, 'runMutation'>,
  organizer: ConnectedOrganizer,
  holdsMinimum: boolean,
  schedule?: {interval: 'daily'},
): Promise<void> {
  const {stripeConnectedAccountId} = organizer;
  if (!stripeConnectedAccountId || isTestEnvironment()) return;
  const record = () =>
    ctx.runMutation(internal.stripe.payouts.recordResaleMinimum, {
      organizerId: organizer._id,
      holdsMinimum,
    });
  // The hourly job releases only what is recorded. Record a hold first, or a
  // lost answer from Stripe would leave the money held for good.
  if (holdsMinimum) await record();
  await getStripeClient().balanceSettings.update(
    {
      payments: {
        payouts: {
          // Sent together with the minimum, so a payout can't run in between.
          ...(schedule ? {schedule} : {}),
          // An empty string is how Stripe clears one currency's minimum.
          minimum_balance_by_currency: {
            usd: holdsMinimum ? RESALE_MINIMUM_CENTS : '',
          },
        },
      },
    },
    {stripeAccount: stripeConnectedAccountId, ...SETTINGS_REQUEST},
  );
  if (!holdsMinimum) await record();
}

/**
 * Checkout calls this before a buyer can pay for an event with resale. By then
 * `stripeHoldsResaleMinimum` is only true if Stripe says so too.
 */
export async function holdResaleMinimum(
  ctx: Pick<ActionCtx, 'runMutation'>,
  organizer: ConnectedOrganizer,
): Promise<void> {
  if (organizer.stripeHoldsResaleMinimum) return;
  try {
    await setResaleMinimum(ctx, organizer, true);
  } catch (error: unknown) {
    // Only a buffer, so it must not stop ticket sales. The next checkout for a
    // resale event tries again.
    logger.error(
      'stripe',
      'Could not hold back money for resale refunds',
      summarizeStripeError(error),
      {organizerId: organizer._id},
    );
  }
}

export async function releaseResaleMinimumImpl(
  ctx: ActionCtx,
  args: {organizerId: Id<'organizers'>},
): Promise<null> {
  const [organizer, isNeededAgain] = await Promise.all([
    ctx.runQuery(internal.stripe.connect.getOrganizerInternal, args),
    ctx.runQuery(internal.stripe.payouts.hasUpcomingResale, args),
  ]);
  if (organizer && !isNeededAgain) {
    await setResaleMinimum(ctx, organizer, false);
  }
  return null;
}

/**
 * Moves one organizer from payouts Braket creates to daily payouts by Stripe.
 * The deploy runs it once for each organizer. Remove it with the old payout
 * code.
 */
export async function startDailyPayoutsImpl(
  ctx: ActionCtx,
  args: {organizerId: Id<'organizers'>},
): Promise<null> {
  const [organizer, holdsMinimum] = await Promise.all([
    ctx.runQuery(internal.stripe.connect.getOrganizerInternal, args),
    ctx.runQuery(internal.stripe.payouts.hasUpcomingResale, args),
  ]);
  if (organizer) {
    await setResaleMinimum(ctx, organizer, holdsMinimum, {interval: 'daily'});
  }
  return null;
}
