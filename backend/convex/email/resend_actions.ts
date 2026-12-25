'use node';

import {Resend as ResendSdk} from 'resend';
import {v} from 'convex/values';
import {api, internal} from '../_generated/api';
import {internalAction} from '../_generated/server';
import {
  emailFromAddress,
  emailHeadersToArray,
  resend,
  resendReplyTo,
} from '../lib/resend_component';
// eslint-disable-next-line @convex-dev/import-wrong-runtime -- importer is 'use node'; plugin heuristic misses that. Same pattern as tickets/actions.ts.
import {deliverPreviewEmail} from '../lib/email/smtp_delivery';
import {isEmailPreviewMode} from '../lib/email_delivery_mode';
import {logger} from '../lib/logger';
import {withRetry} from '../lib/resilience';
import {providerEmailDeliveryArgs} from '../lib/validators/email_delivery';
import {isTestEnvironment} from '../lib/environment';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sanitizeTestAttachments(
  attachments: Array<{
    filename: string;
    content: string;
    contentType?: string;
    cid?: string;
  }> = [],
): Array<{
  filename: string;
  contentType: string;
  cid?: string;
  size: number;
}> {
  return attachments.map((attachment) => ({
    filename: attachment.filename,
    contentType: attachment.contentType ?? 'application/octet-stream',
    ...(attachment.cid ? {cid: attachment.cid} : {}),
    size: attachment.content.length,
  }));
}

export const send = internalAction({
  args: {
    ...providerEmailDeliveryArgs,
    // Transitional tolerance — remove after one release so jobs scheduled
    // just before failover removal still pass argument validation.
    critical: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const replyTo = resendReplyTo(args.replyTo);

    if (isTestEnvironment()) {
      await ctx.runMutation(api.testing.email.logSentEmail, {
        to: args.to,
        subject: args.subject,
        html: args.html,
        ...(args.text ? {text: args.text} : {}),
        ...(args.headers ? {headers: args.headers} : {}),
        ...(args.attachments
          ? {attachments: sanitizeTestAttachments(args.attachments)}
          : {}),
        ...(replyTo ? {replyTo: replyTo[0]} : {}),
      });
      return null;
    }

    if (isEmailPreviewMode()) {
      await deliverPreviewEmail(ctx, {
        to: args.to,
        subject: args.subject,
        html: args.html,
        ...(args.text ? {text: args.text} : {}),
        ...(args.headers ? {headers: args.headers} : {}),
        ...(args.attachments ? {attachments: args.attachments} : {}),
        ...(args.replyTo ? {replyTo: args.replyTo} : {}),
        source: args.source,
        sourceId: args.sourceId,
        recipient: args.recipient,
      });
      return null;
    }

    const apiKey = process.env['RESEND_API_KEY'];
    if (!apiKey) {
      const error = new Error(
        'Email delivery is not configured (missing RESEND_API_KEY)',
      );
      await ctx.runMutation(internal.email.email_delivery.recordFailure, {
        source: args.source,
        sourceId: args.sourceId,
        recipient: args.recipient,
        error: error.message,
      });
      throw error;
    }

    let from: string;
    try {
      from = emailFromAddress();
    } catch (error) {
      await ctx.runMutation(internal.email.email_delivery.recordFailure, {
        source: args.source,
        sourceId: args.sourceId,
        recipient: args.recipient,
        error: errorMessage(error),
      });
      throw error;
    }
    const headers = emailHeadersToArray(args.headers);
    const sdk = new ResendSdk(apiKey);

    try {
      let resendId: string | undefined;
      const emailId = await resend.sendEmailManually(
        ctx,
        {
          from,
          to: args.to,
          subject: args.subject,
          replyTo,
          headers,
        },
        async (emailId) =>
          withRetry(
            async () => {
              const {data, error} = await sdk.emails.send(
                {
                  from,
                  to: args.to,
                  subject: args.subject,
                  html: args.html,
                  text: args.text,
                  replyTo,
                  headers: args.headers,
                  attachments: args.attachments?.map((attachment) => ({
                    filename: attachment.filename,
                    content: attachment.content,
                    contentType: attachment.contentType,
                    contentId: attachment.cid,
                  })),
                },
                {
                  idempotencyKey: emailId,
                },
              );

              if (error) {
                // withRetry treats every 4xx as final. Drop the status on the
                // two that are safe to retry: a rate limit, and an earlier
                // attempt still in flight.
                const isRetryable =
                  error.name === 'rate_limit_exceeded' ||
                  error.name === 'concurrent_idempotent_requests';
                throw Object.assign(
                  new Error(error.message),
                  isRetryable ? {name: error.name} : error,
                );
              }
              if (!data?.id) {
                throw new Error(
                  'Resend API accepted email without returning an id',
                );
              }
              resendId = data.id;
              return data.id;
            },
            {
              maxAttempts: 3,
              initialBackoffMs: 1000,
              base: 2,
              onRetry: (attempt, error) => {
                logger.warn('resend', 'Resend delivery retry', {
                  attempt,
                  source: args.source,
                  sourceId: args.sourceId,
                  error,
                });
              },
            },
          ),
      );

      await ctx.runMutation(internal.email.email_delivery.recordDelivery, {
        emailId,
        resendId,
        source: args.source,
        sourceId: args.sourceId,
        recipient: args.recipient,
        provider: 'resend',
      });
    } catch (error) {
      await ctx.runMutation(internal.email.email_delivery.recordFailure, {
        source: args.source,
        sourceId: args.sourceId,
        recipient: args.recipient,
        error: errorMessage(error),
      });
      throw error;
    }

    return null;
  },
});
