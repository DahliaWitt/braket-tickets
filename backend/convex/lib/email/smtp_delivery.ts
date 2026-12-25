'use node';

import nodemailer from 'nodemailer';
import {internal} from '../../_generated/api';
import type {ActionCtx} from '../../_generated/server';
import {logger} from '../logger';
import {withRetry} from '../resilience';
import type {EmailDeliverySource} from '../validators/email_delivery';
import {resolveReplyTo} from './reply_to';

/**
 * Ethereal preview SMTP transport used by email/smtp.ts (and preview-mode calls
 * into email/resend_actions.ts) on non-production deployments.
 *
 * Node-runtime only: this module imports nodemailer and must not be imported
 * from default-runtime Convex modules.
 */

export type SmtpEmailPayload = {
  to: string;
  subject: string;
  html: string;
  text?: string;
  headers?: Record<string, string>;
  attachments?: Array<{
    filename: string;
    content: string;
    encoding?: string;
    contentType?: string;
    cid?: string;
  }>;
  /** Sender's Reply-To; resolved through resolveReplyTo before sending. */
  replyTo?: string;
};

export type SmtpDeliveryMetadata = {
  source: EmailDeliverySource;
  sourceId: string;
  recipient: string;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function sendViaPreviewSmtp(args: SmtpEmailPayload): Promise<void> {
  const SMTP_HOST = process.env['SMTP_HOST'] || 'smtp.ethereal.email';
  const SMTP_PORT = process.env['SMTP_PORT'] || '587';
  const SMTP_USER = process.env['SMTP_USER'];
  const SMTP_PASS = process.env['SMTP_PASS'];
  const SMTP_FROM =
    process.env['EMAIL_FROM'] || process.env['SMTP_FROM'] || SMTP_USER;

  if (!SMTP_USER || !SMTP_PASS) {
    throw new Error(
      'preview email delivery is not configured (missing SMTP_USER/SMTP_PASS)',
    );
  }

  const transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: parseInt(SMTP_PORT, 10),
    secure: SMTP_PORT === '465',
    auth: {
      user: SMTP_USER,
      pass: SMTP_PASS,
    },
  });

  try {
    await withRetry(
      () =>
        transporter.sendMail({
          from: `Braket Tickets <${SMTP_FROM}>`,
          replyTo: resolveReplyTo(args.replyTo),
          to: args.to,
          subject: args.subject,
          html: args.html,
          text: args.text,
          headers: args.headers,
          attachments: args.attachments?.map((attachment) => ({
            filename: attachment.filename,
            content: attachment.content,
            encoding: attachment.encoding || 'base64',
            contentType: attachment.contentType,
            cid: attachment.cid,
          })),
        }),
      {
        maxAttempts: 3,
        initialBackoffMs: 2000,
        base: 2,
        onRetry: (attempt, error) => {
          logger.warn('smtp', 'preview email delivery retry', {
            attempt,
            to: args.to,
            error,
          });
        },
      },
    );
    logger.info('smtp', 'Email sent via preview SMTP', {
      to: args.to,
      host: SMTP_HOST,
    });
  } catch (error) {
    logger.error('smtp', 'Failed to send preview email', error);
    throw new Error('Failed to send preview email', {cause: error});
  }
}

/**
 * Delivers via the preview (Ethereal) SMTP transport, recording the outcome:
 * a failure records to emailDeliveryFailures and rethrows (callers must not
 * report false success); a success records to emailDeliveries.
 */
export async function deliverPreviewEmail(
  ctx: Pick<ActionCtx, 'runMutation'>,
  args: SmtpEmailPayload & SmtpDeliveryMetadata,
): Promise<void> {
  try {
    await sendViaPreviewSmtp(args);
  } catch (error) {
    await ctx.runMutation(internal.email.email_delivery.recordFailure, {
      source: args.source,
      sourceId: args.sourceId,
      recipient: args.recipient,
      error: `Preview SMTP failed: ${errorMessage(error)}`,
    });
    throw error;
  }
  await ctx.runMutation(internal.email.email_delivery.recordDelivery, {
    emailId: `preview:${crypto.randomUUID()}`,
    source: args.source,
    sourceId: args.sourceId,
    recipient: args.recipient,
    provider: 'smtp',
  });
}
