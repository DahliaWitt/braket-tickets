import {v} from 'convex/values';
import {query} from '../_generated/server';
import {requirePlatformAdmin} from '../lib/access';
import {requireUser} from '../lib/auth_identity';
import {loadPlatformStats} from './_impl/stats';

const figuresValidator = v.object({
  grossCents: v.number(),
  refundedCents: v.number(),
  /** What Braket keeps. Its own events pay no platform fee. */
  platformFeeCents: v.number(),
  ticketsSold: v.number(),
  people: v.number(),
  events: v.number(),
  communities: v.number(),
});

/** App-wide totals, plus the same figures for each week since the first signup. */
export const getPlatformStats = query({
  args: {weeksEndAt: v.number()},
  returns: v.object({
    total: figuresValidator,
    /** Oldest first. Each entry covers seven days; the last one ends at `weeksEndAt`. */
    weeks: v.array(figuresValidator),
    activeTickets: v.number(),
    upcomingEvents: v.number(),
    draftCommunities: v.number(),
  }),
  handler: async (ctx, {weeksEndAt}) => {
    const {_id: callerId} = await requireUser(ctx);
    await requirePlatformAdmin(ctx, callerId);
    return await loadPlatformStats(ctx.db, weeksEndAt);
  },
});
