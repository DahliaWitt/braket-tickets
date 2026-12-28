/**
 * Rules for guest and imported ticket holder rows. The import page previews
 * rows with them and the server checks every row again, so a rule changed here
 * changes in both places.
 */

/** Maximum rows per file. One file is one batch and one transaction. */
export const MAX_IMPORT_BATCH_SIZE = 500;

// Name and email limits apply to guests and imported ticket holders alike.
export const MAX_GUEST_NAME_LENGTH = 200;
export const MAX_GUEST_EMAIL_LENGTH = 254; // RFC 5321
export const MAX_GUEST_NOTES_LENGTH = 1000;
export const MAX_IMPORTED_LABEL_LENGTH = 100; // ticket type / source / barcode / order reference
export const MAX_IMPORTED_PURCHASE_DATE_LENGTH = 50;

/** Source label for imported tickets when the admin leaves the field blank. */
export const DEFAULT_SOURCE_LABEL = 'External';

/** Trims an optional field. Blank counts as missing. */
export function trimmedOrUndefined(
  value: string | undefined,
): string | undefined {
  return value?.trim() || undefined;
}

/** Guest addresses only need an @ sign. The admin dialog accepts user@localhost. */
export function emailHasAtSign(email: string): boolean {
  return email.includes('@');
}

/** Match names across case and spacing differences. Missing email leaves the second part empty. */
export function nameEmailDedupKey(name: string, email?: string): string {
  const normalizedName = name.trim().replace(/\s+/g, ' ').toLowerCase();
  const normalizedEmail = (email ?? '').trim().toLowerCase();
  return `${normalizedName}\u0000${normalizedEmail}`;
}

/** Keep the original barcode for display and use this key for imports and scans. */
export function normalizeExternalRefKey(externalRef: string): string {
  return externalRef.trim().toLowerCase();
}
