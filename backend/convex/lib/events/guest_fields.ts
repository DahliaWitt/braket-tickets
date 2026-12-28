/**
 * Guest field validation for the single-add and update mutations
 * (`events/_impl/guests.ts`) and the test seed helper (`testing/guests.ts`).
 * It throws on the first bad field. Bulk add reports a reason per row instead
 * (`events/_impl/guests_import.ts`), with the same limits and email check.
 */
import {
  MAX_GUEST_EMAIL_LENGTH,
  MAX_GUEST_NAME_LENGTH,
  MAX_GUEST_NOTES_LENGTH,
  trimmedOrUndefined,
} from '@shared/domain/import-rules';
import {
  validateOptionalEmailWithAt,
  validateRequiredString,
  validateStringLength,
} from '../validation';

/**
 * Validates a guest's name, email, and notes against the shared rules: name is
 * required and length-capped, email is optional with an `@`-presence + length
 * check, notes are length-capped.
 * @throws ConvexError on the first field that fails.
 */
export function validateGuestFields(args: {
  name: string;
  email?: string;
  notes?: string;
}): void {
  validateRequiredString(args.name, 'Name');
  validateStringLength(args.name, 'Name', MAX_GUEST_NAME_LENGTH);
  validateOptionalEmailWithAt(args.email, MAX_GUEST_EMAIL_LENGTH, 'Email');
  validateStringLength(args.notes, 'Notes', MAX_GUEST_NOTES_LENGTH);
}

/** Validate the original fields before trimming the email for storage. */
export function validateGuestFieldsAndNormalizeEmail(args: {
  name: string;
  email?: string;
  notes?: string;
}): string | undefined {
  validateGuestFields(args);

  return trimmedOrUndefined(args.email);
}
