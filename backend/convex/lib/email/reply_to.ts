import type {Doc} from '../../_generated/dataModel';

/**
 * Reply-To routing for outgoing email.
 *
 * Every message replies to the platform address (`EMAIL_REPLY_TO`) unless
 * the sender passes its own address in `EmailPayload.replyTo`. Emails a
 * community sends through Braket (vetting decisions, broadcasts, ticket
 * reminders, event announcements) pass the community's contact email, so a
 * member's reply reaches that community instead of the platform inbox.
 *
 * A community's address is user-supplied (the settings form checks its
 * format, but the backend only checks `organizers.email` for length) and goes
 * into a mail header, so every send path
 * resolves it through {@link resolveReplyTo}. That function accepts only one
 * bare mailbox and falls back to the platform address for anything else.
 *
 * Default-runtime module with no dependencies: the Node-runtime SMTP
 * transport and the default-runtime Resend paths both import it.
 */

const MAX_ADDRESS_LENGTH = 254;
const MAX_LOCAL_PART_LENGTH = 64;

// One bare addr-spec: an RFC 5322 dot-atom local part (the same character
// set as the Angular email validator on the community settings form) and an
// ASCII hostname with at least one dot and an alphabetic TLD. Dot-atom text
// excludes every character that means something in an address header
// (whitespace including CR/LF, commas, semicolons, colons, angle brackets,
// quotes, parentheses, square brackets, backslashes) and non-ASCII, so a
// match is exactly one mailbox and cannot add a header, a display name or a
// second recipient. Quoted local parts, IP literals, single-label hosts and
// non-ASCII addresses fail closed to the platform address.
const BARE_MAILBOX =
  /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

/**
 * Returns the trimmed address when it is a single bare mailbox that is safe
 * to put in a Reply-To header, otherwise undefined.
 */
export function sanitizeReplyToAddress(
  candidate: string | null | undefined,
): string | undefined {
  if (typeof candidate !== 'string') return undefined;
  const address = candidate.trim();
  if (address.length === 0 || address.length > MAX_ADDRESS_LENGTH) {
    return undefined;
  }
  if (address.indexOf('@') > MAX_LOCAL_PART_LENGTH) return undefined;
  return BARE_MAILBOX.test(address) ? address : undefined;
}

/**
 * The platform Reply-To from deployment config, or undefined when unset (the
 * message then carries no Reply-To and replies go to the From address).
 * Operator-controlled, so it may use a display-name form.
 */
export function platformReplyToAddress(): string | undefined {
  const configured =
    process.env['EMAIL_REPLY_TO'] || process.env['SMTP_REPLY_TO'];
  return configured?.trim() || undefined;
}

/**
 * The Reply-To one message is sent with: the sender's address when it is a
 * valid bare mailbox, otherwise the platform address. Never returns an empty
 * string.
 */
export function resolveReplyTo(
  senderReplyTo: string | undefined,
): string | undefined {
  return sanitizeReplyToAddress(senderReplyTo) ?? platformReplyToAddress();
}

/**
 * The address to pass as `EmailPayload.replyTo` for an email sent in a
 * community's voice. Undefined when the community has no usable contact
 * email, which keeps the platform address.
 */
export function communityReplyTo(
  organizer: Pick<Doc<'organizers'>, 'email'> | null | undefined,
): string | undefined {
  return sanitizeReplyToAddress(organizer?.email);
}
