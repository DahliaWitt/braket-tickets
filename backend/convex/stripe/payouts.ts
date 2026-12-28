import {v} from 'convex/values';
import type {Id} from '../_generated/dataModel';
import {
  internalMutation,
  internalQuery,
  type QueryCtx,
} from '../_generated/server';
import {internal} from '../_generated/api';
import {stripePool} from '../lib/resilience';
import {hasEventEnded} from '../lib/timezone';

/** Whether the organizer can still sell resale tickets, now or later. */
async function readHasUpcomingResale(
  ctx: Pick<QueryCtx, 'db'>,
  organizerId: Id<'organizers'>,
): Promise<boolean> {
  for await (const event of ctx.db
    .query('events')
    .withIndex('by_organizer_status', (q) =>
      q.eq('organizerId', organizerId).eq('status', 'published'),
    )) {
    if (event.resaleEnabled && !hasEventEnded(event)) return true;
  }
  return false;
}

export const hasUpcomingResale = internalQuery({
  args: {organizerId: v.id('organizers')},
  returns: v.boolean(),
  handler: async (ctx, args) =>
    await readHasUpcomingResale(ctx, args.organizerId),
});

export const recordResaleMinimum = internalMutation({
  args: {organizerId: v.id('organizers'), holdsMinimum: v.boolean()},
  returns: v.null(),
  handler: async (ctx, args) => {
    // A checkout for a resale event published since the release began may have
    // set the $200 again, so keep the record that lets the hourly job release it.
    if (
      !args.holdsMinimum &&
      (await readHasUpcomingResale(ctx, args.organizerId))
    ) {
      return null;
    }
    await ctx.db.patch('organizers', args.organizerId, {
      stripeHoldsResaleMinimum: args.holdsMinimum,
    });
    return null;
  },
});

/** Lets Stripe pay out the $200 once an organizer's last resale event ends. */
export const releaseResaleMinimums = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    for await (const organizer of ctx.db
      .query('organizers')
      .withIndex('by_stripeHoldsResaleMinimum', (q) =>
        q.eq('stripeHoldsResaleMinimum', true),
      )) {
      if (await readHasUpcomingResale(ctx, organizer._id)) continue;
      await stripePool.enqueueAction(
        ctx,
        internal.stripe.actions.releaseResaleMinimum,
        {organizerId: organizer._id},
      );
    }
    return null;
  },
});
