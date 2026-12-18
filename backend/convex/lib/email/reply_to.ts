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

// One bare addr-spec: a local part of letters, digits, `_`, `+` and `-` in
// dot-separated runs, and an ASCII hostname with at least one dot and a TLD
// of two or more letters. Nothing in that set means anything in an address
// header (no whitespace or CR/LF, commas, semicolons, colons, angle
// brackets, quotes, parentheses or backslashes), so a match is exactly one
// mailbox and cannot add a header, a display name or a second recipient.
//
// The set is deliberately narrower than RFC 5322 and the settings form: it
// also has to pass Resend's address check, which is undocumented. The
// @convex-dev/resend component sends up to 100 queued emails per batch
// request and marks all of them failed when the request gets a 4xx, so one
// address Resend rejects could fail other communities' mail. Rarer valid
// characters (`'`, `%`, `&`, `/`…), quoted local parts, IP literals,
// single-label hosts, one-letter or punycode TLDs and non-ASCII addresses
// fall back to the platform address.
const BARE_MAILBOX =
  /^[A-Za-z0-9_+-]+(?:\.[A-Za-z0-9_+-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;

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
  // Trim each before falling back, so a blank EMAIL_REPLY_TO does not hide
  // a configured SMTP_REPLY_TO.
  const configured =
    process.env['EMAIL_REPLY_TO']?.trim() ||
    process.env['SMTP_REPLY_TO']?.trim();
  return configured || undefined;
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
