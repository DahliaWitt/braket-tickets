import {vOnEmailEventArgs} from '@convex-dev/resend';
import {v} from 'convex/values';
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
} from '../_generated/server';
import type {EmailDeliverySource} from '../lib/validators/email_delivery';

// A v0.1.18 action can call these functions across the deploy, even after
// Resend accepts its message. Retire them once those actions finish.
export const getCircuitState = internalQuery({
  args: {},
  returns: v.object({}),
  handler: () => ({}),
});

export const recordResendSuccess = internalMutation({
  args: {},
  returns: v.null(),
  handler: () => null,
});

export const recordTransientFailure = internalMutation({
  args: {},
  returns: v.null(),
  handler: () => null,
});

async function recordTerminalProviderFailure(
  ctx: MutationCtx,
  args: {
    source: EmailDeliverySource;
    sourceId: string;
    recipient: string;
    error: string;
  },
): Promise<void> {
  const sourceFailures = await ctx.db
    .query('emailDeliveryFailures')
    .withIndex('by_source', (q) =>
      q.eq('source', args.source).eq('sourceId', args.sourceId),
    )
    .take(50);
  const existing = sourceFailures.find(
    (failure) =>
      failure.recipient === args.recipient && failure.error === args.error,
  );
  if (existing) return;

  await ctx.db.insert('emailDeliveryFailures', {
    source: args.source,
    sourceId: args.sourceId,
    recipient: args.recipient,
    error: args.error,
    failedAt: Date.now(),
  });
}

export const handleEmailEvent = internalMutation({
  args: vOnEmailEventArgs,
  returns: v.null(),
  handler: async (ctx, args) => {
    const event = args.event;
    if (
      event.type !== 'email.bounced' &&
      event.type !== 'email.failed' &&
      event.type !== 'email.complained'
    ) {
      return null;
    }

    const delivery = await ctx.db
      .query('emailDeliveries')
      .withIndex('by_emailId', (q) => q.eq('emailId', args.id))
      .first();
    if (!delivery) {
      return null;
    }

    const message =
      event.type === 'email.bounced'
        ? event.data.bounce.message
        : event.type === 'email.failed'
          ? event.data.failed.reason
          : 'Recipient marked email as spam';

    await recordTerminalProviderFailure(ctx, {
      source: delivery.source,
      sourceId: delivery.sourceId,
      recipient: delivery.recipient,
      error: message,
    });
    return null;
  },
});
