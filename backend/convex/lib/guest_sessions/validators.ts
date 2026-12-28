import {v} from 'convex/values';
import {systemFields} from 'convex-helpers/validators';

/** `guest_sessions` table columns; schema.ts builds the table from these. */
export const guestSessionFields = {
  email: v.string(),
  /**
   * Stable opaque client-held key used to group repeated guest sessions from
   * the same browser without relying on raw email as an owner key.
   */
  clientKey: v.optional(v.string()),
  magicLinkId: v.optional(v.id('magic_links')), // optional for v2 direct guest checkout
  /** @deprecated Plaintext bearer token retained only for staged migration. */
  sessionToken: v.optional(v.string()),
  /** Purpose-scoped HMAC digest of the guest session bearer token. */
  sessionTokenDigest: v.optional(v.string()),
  /** Short display prefix only; never sufficient for session auth. */
  sessionTokenPrefix: v.optional(v.string()),
  /**
   * Temporary digest for a rotated resume token that has been emailed but not
   * yet promoted to primary. This keeps delivered resume links valid even if
   * post-send promotion fails.
   */
  pendingSessionTokenDigest: v.optional(v.string()),
  /** Short display prefix only; never sufficient for session auth. */
  pendingSessionTokenPrefix: v.optional(v.string()),
  lastActiveAt: v.optional(v.number()), // sliding 2h inactivity window
  expiresAt: v.number(), // 24h hard expiry
  /**
   * Timestamp when an expired or replaced session was retired in place
   * because tickets, orders, or magic-link redemption history still reference
   * it. Retired rows retain contact/ownership metadata (e.g. email) while
   * permanently revoking bearer credentials.
   */
  retiredAt: v.optional(v.number()),
  convertedToUserId: v.optional(v.id('users')),
};

export const guestSessionDocValidator = v.object({
  ...systemFields('guest_sessions'),
  ...guestSessionFields,
});
