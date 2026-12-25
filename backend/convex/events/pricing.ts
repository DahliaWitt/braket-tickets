import {v} from 'convex/values';

import {query} from '../_generated/server';
import {getEventTierPricingStats as loadEventTierPricingStats} from './_impl/pricing';
import {tierPricingStatsValidator} from '../lib/events/validators';

export const getEventTierPricingStats = query({
  args: {
    eventId: v.id('events'),
  },
  returns: v.object({
    tiers: tierPricingStatsValidator,
  }),
  handler: async (ctx, args) => await loadEventTierPricingStats(ctx, args),
});
