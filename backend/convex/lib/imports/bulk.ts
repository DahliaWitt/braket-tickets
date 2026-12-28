/**
 * Shared bulk-import machinery for both CSV import targets.
 *
 * Responsibilities that MUST stay identical across the guest and external
 * ticket-holder targets live here: the batch-size check, the stable
 * machine-readable error codes, idempotent-replay lookup by batch key, and the
 * name and email row checks. The limits and dedup keys the import page also
 * needs are in `shared/domain/import-rules.ts`. Per-target field schemas and
 * write logic diverge in the respective `_impl` modules.
 *
 * Audit and error payloads carry only counts, batch keys, and row indexes —
 * never raw row contents (names / emails are PII).
 */
import {ConvexError} from 'convex/values';
import {
  MAX_GUEST_EMAIL_LENGTH,
  MAX_GUEST_NAME_LENGTH,
  MAX_IMPORT_BATCH_SIZE,
  emailHasAtSign,
} from '@shared/domain/import-rules';
import type {Doc, Id} from '../../_generated/dataModel';
import type {MutationCtx} from '../../_generated/server';
import {throwAppError} from '../errors';
import type {ImportBatchResult, ImportTarget} from './validators';

/**
 * Per-event cumulative cap on imported ticket holders. Aligned with the
 * management-surface dataset limit — unbounded include-duplicates re-imports
 * would otherwise break the roster / buyers views that load the full dataset.
 */
export const MAX_IMPORTED_ENTRIES_PER_EVENT = 5000;

export const IMPORT_ERROR_CODES = {
  BATCH_TOO_LARGE: 'BATCH_TOO_LARGE',
  IMPORT_EMPTY: 'IMPORT_EMPTY',
  IMPORT_CAP_EXCEEDED: 'IMPORT_CAP_EXCEEDED',
} as const;

/**
 * Rejects a batch whose row count exceeds {@link MAX_IMPORT_BATCH_SIZE} or is
 * empty. Throws a stable `ConvexError` the client can branch on by `code`.
 */
export function assertBatchSizeWithinCap(rowCount: number): void {
  if (rowCount === 0) {
    throwAppError(IMPORT_ERROR_CODES.IMPORT_EMPTY, 'No rows to import.', {});
  }
  if (rowCount > MAX_IMPORT_BATCH_SIZE) {
    throwAppError(
      IMPORT_ERROR_CODES.BATCH_TOO_LARGE,
      `Import exceeds the maximum of ${MAX_IMPORT_BATCH_SIZE} rows per file. ` +
        'Split the file into smaller batches and import each separately.',
      {rowCount, maxBatchSize: MAX_IMPORT_BATCH_SIZE},
    );
  }
}

/**
 * Rejects an import that would push the event's cumulative imported-entry count
 * over {@link MAX_IMPORTED_ENTRIES_PER_EVENT}. `insertCount` is the number of
 * rows that would actually be written (post-dedup), so a skip-heavy re-import
 * does not trip the cap unnecessarily.
 */
export function assertEventImportCapNotExceeded(
  existingCount: number,
  insertCount: number,
  options?: {max?: number; entity?: string},
): void {
  const max = options?.max ?? MAX_IMPORTED_ENTRIES_PER_EVENT;
  const entity = options?.entity ?? 'imported entries';
  if (existingCount + insertCount > max) {
    throwAppError(
      IMPORT_ERROR_CODES.IMPORT_CAP_EXCEEDED,
      `This event already holds ${existingCount} ${entity}; importing ` +
        `${insertCount} more would exceed the per-event limit of ${max}. ` +
        `Remove some and retry.`,
      {existingCount, insertCount, maxPerEvent: max},
    );
  }
}

/**
 * Reason for a field over its limit. `label` is the start of the message, for
 * example 'barcode exceeds'. Reasons never echo the value (PII).
 */
export function tooLongReason(
  label: string,
  value: string | undefined,
  max: number,
): string | undefined {
  return value !== undefined && value.length > max
    ? `${label} ${max} characters`
    : undefined;
}

/** First broken name or email rule of a trimmed row, for both targets. */
export function nameOrEmailReason(
  name: string,
  email: string | undefined,
): string | undefined {
  if (name.length === 0) return 'name is required';
  const tooLong =
    tooLongReason('name exceeds', name, MAX_GUEST_NAME_LENGTH) ??
    tooLongReason('email exceeds', email, MAX_GUEST_EMAIL_LENGTH);
  if (tooLong) return tooLong;
  return email !== undefined && !emailHasAtSign(email)
    ? 'email is invalid'
    : undefined;
}

/**
 * Looks up an existing import batch by (event, batch key, target). Present iff
 * this batch key already committed for the event on THIS target — the caller
 * returns the stored result as a no-op replay. Scoping by target prevents a
 * batch key reused across the guest and imported-ticket targets from returning
 * the other target's result or being deleted by the wrong removal path.
 */
export async function findExistingImportBatch(
  ctx: MutationCtx,
  eventId: Id<'events'>,
  batchKey: string,
  target: ImportTarget,
): Promise<Doc<'importBatches'> | null> {
  return await ctx.db
    .query('importBatches')
    .withIndex('by_event_batch_key_target', (q) =>
      q.eq('eventId', eventId).eq('batchKey', batchKey).eq('target', target),
    )
    .unique();
}

/**
 * Persists the import-batch record. This is the durable source of the import
 * report (skipped-row outcomes cannot be reconstructed from the entries table)
 * and backs replay detection and batch removal.
 */
export async function insertImportBatch(
  ctx: MutationCtx,
  args: {
    eventId: Id<'events'>;
    batchKey: string;
    target: ImportTarget;
    result: ImportBatchResult;
  },
): Promise<Id<'importBatches'>> {
  return await ctx.db.insert('importBatches', {
    eventId: args.eventId,
    batchKey: args.batchKey,
    target: args.target,
    result: args.result,
  });
}

/**
 * Narrowing guard for the import-error `ConvexError` shape so callers / tests
 * can assert on `code` without recreating the branch.
 */
export function isImportError(
  err: unknown,
): err is ConvexError<{code: string; message: string}> {
  return (
    err instanceof ConvexError &&
    typeof err.data === 'object' &&
    err.data !== null &&
    typeof (err.data as {code?: unknown}).code === 'string'
  );
}
