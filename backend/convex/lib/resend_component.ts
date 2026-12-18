import {Resend, type ResendOptions} from '@convex-dev/resend';
import {components, internal} from '../_generated/api';
import {resolveReplyTo} from './email/reply_to';

// The component brands EmailId in its callback type, while generated Convex
// references expose validator-branded strings as plain strings.
const onEmailEvent = internal.email.resend.handleEmailEvent as NonNullable<
  ResendOptions['onEmailEvent']
>;

export const resend: Resend = new Resend(components.resend, {
  testMode: process.env['RESEND_TEST_MODE'] === 'true',
  onEmailEvent,
});

export function emailFromAddress(): string {
  const from = process.env['EMAIL_FROM'] ?? process.env['SMTP_FROM'];
  if (!from) {
    throw new Error('Email delivery is not configured (missing EMAIL_FROM)');
  }
  return `Braket Tickets <${from}>`;
}

/**
 * The Resend `replyTo` list for one message. See lib/email/reply_to.ts for
 * how a sender's address is validated and when the platform address applies.
 */
export function resendReplyTo(senderReplyTo?: string): string[] | undefined {
  const replyTo = resolveReplyTo(senderReplyTo);
  return replyTo ? [replyTo] : undefined;
}

/**
 * The platform Reply-To as a Resend list, for code that shows the platform
 * support address. Same value as `resendReplyTo()` with no sender address.
 */
export function emailReplyTo(): string[] | undefined {
  return resendReplyTo();
}

export function emailHeadersToArray(
  headers?: Record<string, string>,
): {name: string; value: string}[] | undefined {
  if (!headers) return undefined;
  return Object.entries(headers).map(([name, value]) => ({name, value}));
}
