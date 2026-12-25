import {v, type Infer} from 'convex/values';
import {validate} from 'convex-helpers/validators';
import {api, internal} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import type {ActionCtx, MutationCtx} from '../_generated/server';
import type {EmailDeliverySource} from './validators/email_delivery';
import {providerEmailDeliveryArgs} from './validators/email_delivery';
import {isEmailPreviewMode} from './email_delivery_mode';
import {
  emailFromAddress,
  emailHeadersToArray,
  resend,
  resendReplyTo,
} from './resend_component';
import {resolveReplyTo} from './email/reply_to';
import {isTestEnvironment} from './environment';

export type EmailAttachment = {
  filename: string;
  content: string;
  contentType?: string;
  encoding?: string;
  cid?: string;
};

/**
 * The renderable email content. Every field is part of the provider action
 * contract so the payload maps cleanly into provider args without leaking
 * internal-only fields into strict Convex argument validators.
 */
export type EmailPayload = {
  to: string;
  subject: string;
  html: string;
  text?: string;
  headers?: Record<string, string>;
  attachments?: EmailAttachment[];
  /**
   * Reply-To for an email sent in a community's voice: pass
   * `communityReplyTo(organizer)` from lib/email/reply_to.ts. Omit it for
   * platform email; the message then replies to the platform address, which
   * is also the fallback when this value is not a valid bare mailbox.
   */
  replyTo?: string;
};

export type DeliveryMetadata = {
  source: EmailDeliverySource;
  sourceId: string;
  recipient: string;
};

const providerArgsValidator = v.object(providerEmailDeliveryArgs);
type ProviderEmailArgs = Infer<typeof providerArgsValidator>;

function buildProviderEmailArgs(
  payload: EmailPayload,
  metadata: DeliveryMetadata,
): ProviderEmailArgs {
  return {
    ...payload,
    source: metadata.source,
    sourceId: metadata.sourceId,
    recipient: metadata.recipient,
  };
}

// Typed against ActionCtx's runMutation (no nested-transaction options) so both
// MutationCtx and ActionCtx callers satisfy it.
async function captureTestEmail(
  ctx: Pick<ActionCtx, 'runMutation'>,
  payload: EmailPayload,
  metadata: DeliveryMetadata,
): Promise<void> {
  // Test-capture must not green-light payloads the real provider actions
  // would reject: validate the exact provider args before capturing, so
  // IS_TEST runs (unit tests and E2E) exercise the same contract that runs
  // against smtp.sendPreview / resend_actions.send in deployed environments.
  validate(providerArgsValidator, buildProviderEmailArgs(payload, metadata), {
    throw: true,
  });
  // Capture the Reply-To a provider would send (after validation and the
  // platform fallback), so tests assert real routing, not the raw input.
  const replyTo = resolveReplyTo(payload.replyTo);
  await ctx.runMutation(api.testing.email.logSentEmail, {
    to: payload.to,
    subject: payload.subject,
    html: payload.html,
    ...(payload.text ? {text: payload.text} : {}),
    ...(payload.headers ? {headers: payload.headers} : {}),
    ...(replyTo ? {replyTo} : {}),
  });
}

export async function enqueueEmailDelivery(
  ctx: MutationCtx,
  payload: EmailPayload,
  metadata: DeliveryMetadata,
): Promise<void> {
  if (isTestEnvironment()) {
    await captureTestEmail(ctx, payload, metadata);
    return;
  }

  const providerArgs = buildProviderEmailArgs(payload, metadata);
  if (isEmailPreviewMode()) {
    await ctx.scheduler.runAfter(
      0,
      internal.email.smtp.sendPreview,
      providerArgs,
    );
    return;
  }

  // Refund and auth mail skips the component queue. The queue never reports a
  // rejected batch to the app, and one bad recipient rejects the whole batch.
  if (
    payload.attachments?.length ||
    metadata.source === 'refund' ||
    metadata.source === 'auth'
  ) {
    await ctx.scheduler.runAfter(
      0,
      internal.email.resend_actions.send,
      providerArgs,
    );
    return;
  }

  const emailId = await resend.sendEmail(ctx, {
    from: emailFromAddress(),
    to: payload.to,
    subject: payload.subject,
    html: payload.html,
    text: payload.text,
    replyTo: resendReplyTo(payload.replyTo),
    headers: emailHeadersToArray(payload.headers),
  });

  await ctx.runMutation(internal.email.email_delivery.recordDelivery, {
    emailId,
    source: metadata.source,
    sourceId: metadata.sourceId,
    recipient: metadata.recipient,
    provider: 'resend',
  });
}

export async function sendEmailDeliveryNow(
  ctx: Partial<Pick<ActionCtx, 'runAction' | 'runMutation'>>,
  payload: EmailPayload,
  metadata: DeliveryMetadata,
): Promise<void> {
  const runMutation = ctx.runMutation;
  if (isTestEnvironment() && runMutation) {
    await captureTestEmail({runMutation}, payload, metadata);
    return;
  }

  const providerArgs = buildProviderEmailArgs(payload, metadata);
  if (!ctx.runAction) {
    throw new Error('Action context required for immediate email delivery');
  }
  if (isEmailPreviewMode()) {
    await ctx.runAction(internal.email.smtp.sendPreview, providerArgs);
    return;
  }

  await ctx.runAction(internal.email.resend_actions.send, providerArgs);
}

export async function enqueueTicketEmailDelivery(
  ctx: Pick<MutationCtx, 'scheduler'>,
  args: {orderId: Id<'ticket_orders'>},
): Promise<void> {
  await ctx.scheduler.runAfter(
    0,
    internal.tickets.actions.sendTicketsAction,
    args,
  );
}
