import {v, type Infer} from 'convex/values';
import {literals} from 'convex-helpers/validators';
import type {AssertEqual} from '../type_utils';

export const EMAIL_DELIVERY_SOURCES = [
  'announcement',
  'broadcast',
  'digest',
  // 'reminder' has no current producer — kept so historical emailDeliveries /
  // emailDeliveryFailures rows from the deleted vetting-reminder feature
  // continue to read-validate. Live ticket-purchase reminders use 'event'.
  'reminder',
  'application',
  'admin_invite',
  'event',
  'ticket',
  'payout',
  'resale_available',
  'auth',
  'resale_sold',
  'refund',
] as const;
export type EmailDeliverySource = (typeof EMAIL_DELIVERY_SOURCES)[number];

export const emailDeliverySourceValidator = literals(...EMAIL_DELIVERY_SOURCES);

const _emailDeliverySourceValidatorMatchesType: AssertEqual<
  Infer<typeof emailDeliverySourceValidator>,
  EmailDeliverySource
> = true;

export const emailAttachmentValidator = v.object({
  filename: v.string(),
  content: v.string(),
  encoding: v.optional(v.string()),
  contentType: v.optional(v.string()),
  cid: v.optional(v.string()),
});

/**
 * Renderable email payload fields shared by the provider delivery contract.
 */
const emailPayloadArgs = {
  to: v.string(),
  subject: v.string(),
  html: v.string(),
  text: v.optional(v.string()),
  headers: v.optional(v.record(v.string(), v.string())),
  attachments: v.optional(v.array(emailAttachmentValidator)),
  // Sender's Reply-To (a community's contact email). Untrusted: providers
  // pass it through lib/email/reply_to.ts resolveReplyTo, which falls back to
  // the platform address unless it is one bare mailbox.
  replyTo: v.optional(v.string()),
} as const;

/**
 * The shared delivery contract for provider dispatch actions
 * (smtp.sendPreview, resend_actions.send): the renderable payload plus
 * delivery-tracking metadata. Provider validators reject unknown fields at
 * runtime.
 */
export const providerEmailDeliveryArgs = {
  ...emailPayloadArgs,
  source: emailDeliverySourceValidator,
  sourceId: v.string(),
  recipient: v.string(),
} as const;
