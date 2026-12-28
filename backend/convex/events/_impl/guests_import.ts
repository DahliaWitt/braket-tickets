import {GUEST_TYPES, type GuestType} from '@shared/domain/guest-type';
import {
  MAX_GUEST_NOTES_LENGTH,
  nameEmailDedupKey,
  trimmedOrUndefined,
} from '@shared/domain/import-rules';
import type {Id} from '../../_generated/dataModel';
import type {MutationCtx} from '../../_generated/server';
import {requireEventForEdit} from '../../lib/access';
import {ADMIN_AUDIT_ACTIONS} from '../../lib/admin_audit_actions';
import {insertAdminAuditLog} from '../../lib/admin_audit_log';
import {
  assertBatchSizeWithinCap,
  assertEventImportCapNotExceeded,
  findExistingImportBatch,
  insertImportBatch,
  nameOrEmailReason,
  tooLongReason,
} from '../../lib/imports/bulk';
import type {
  ImportBatchResult,
  ImportRowOutcome,
} from '../../lib/imports/validators';
import {MANAGEMENT_DATASET_LIMITS} from '../../lib/management_limits';
import {takeFromQuery} from '../../lib/query_scan';

/**
 * One raw guest row from the parsed CSV. `type` is a free string here because
 * an invalid type value must surface as a per-row `invalid` outcome rather than
 * being coerced — the argument validator therefore accepts any string.
 */
export type GuestImportRow = {
  name: string;
  email?: string;
  type?: string;
  notes?: string;
};

/** A validated, normalized guest row ready to insert. */
type NormalizedGuestRow = {
  name: string;
  email?: string;
  type: GuestType;
  notes?: string;
};

/**
 * Validates a single guest row against the shared field rules. Returns a
 * normalized row on success or a per-row reason on failure. Reasons never echo
 * the offending value (PII) — they name the field and the rule.
 */
function validateGuestRow(
  row: GuestImportRow,
):
  | {ok: true; name: string; email?: string; type: GuestType; notes?: string}
  | {ok: false; reason: string} {
  const name = row.name.trim();
  const email = trimmedOrUndefined(row.email);
  const notes = trimmedOrUndefined(row.notes);
  const reason =
    nameOrEmailReason(name, email) ??
    tooLongReason('notes exceed', notes, MAX_GUEST_NOTES_LENGTH);
  if (reason) return {ok: false, reason};

  // Missing type column or empty cell defaults to `guest`.
  const rawType = trimmedOrUndefined(row.type) ?? 'guest';
  const type = GUEST_TYPES.find((guestType) => guestType === rawType);
  if (!type) return {ok: false, reason: 'invalid guest type'};

  return {ok: true, name, email, type, notes};
}

/**
 * Bulk-adds guests from a parsed CSV. Guests always flag+skip duplicates
 * (no include mode). Duplicate detection is name+email case-insensitive within
 * the batch and against existing guests. Idempotent under retry: a replayed
 * batch key is a no-op returning the original result. Writes exactly one
 * batch-level audit entry.
 */
export async function addMany(
  ctx: MutationCtx,
  args: {
    eventId: Id<'events'>;
    batchKey: string;
    rows: GuestImportRow[];
  },
): Promise<ImportBatchResult> {
  const {user, event} = await requireEventForEdit(ctx, args.eventId);

  // Idempotent replay: return the original result without writing anything.
  const existingBatch = await findExistingImportBatch(
    ctx,
    args.eventId,
    args.batchKey,
    'guests',
  );
  if (existingBatch) {
    return existingBatch.result;
  }

  assertBatchSizeWithinCap(args.rows.length);

  // Deliberate bounded full read: dedup needs every existing guest, and the
  // count feeds the per-event cap. Bounded by the guests dataset limit so the
  // read can never exceed the transaction budget.
  const guestLimit = MANAGEMENT_DATASET_LIMITS.guests;
  const existingGuests = await takeFromQuery(
    ctx.db
      .query('guests')
      .withIndex('by_event', (q) => q.eq('eventId', args.eventId)),
    guestLimit,
  );
  const existingKeys = new Set<string>(
    existingGuests.map((guest) => nameEmailDedupKey(guest.name, guest.email)),
  );

  const seenInBatch = new Set<string>();
  const outcomes: ImportRowOutcome[] = [];
  const toInsert: Array<{rowIndex: number; row: NormalizedGuestRow}> = [];
  let skippedCount = 0;

  for (let rowIndex = 0; rowIndex < args.rows.length; rowIndex += 1) {
    const validated = validateGuestRow(args.rows[rowIndex]);
    if (!validated.ok) {
      outcomes.push({rowIndex, status: 'invalid', reason: validated.reason});
      continue;
    }

    const key = nameEmailDedupKey(validated.name, validated.email);
    if (existingKeys.has(key) || seenInBatch.has(key)) {
      skippedCount += 1;
      outcomes.push({
        rowIndex,
        status: 'skipped',
        reason: 'duplicate name and email',
      });
      continue;
    }
    seenInBatch.add(key);
    toInsert.push({rowIndex, row: validated});
  }

  // Cumulative per-event cap (counts only rows that will actually be written),
  // mirroring the imported-ticket target. Guests over the management dataset
  // limit would otherwise break the guests-tab load.
  assertEventImportCapNotExceeded(existingGuests.length, toInsert.length, {
    max: guestLimit,
    entity: 'guests',
  });

  for (const {rowIndex, row} of toInsert) {
    await ctx.db.insert('guests', {
      eventId: args.eventId,
      name: row.name,
      ...(row.email !== undefined ? {email: row.email} : {}),
      type: row.type,
      ...(row.notes !== undefined ? {notes: row.notes} : {}),
    });
    outcomes.push({rowIndex, status: 'inserted'});
  }
  outcomes.sort((a, b) => a.rowIndex - b.rowIndex);

  const insertedCount = toInsert.length;
  const result: ImportBatchResult = {insertedCount, skippedCount, outcomes};

  await insertImportBatch(ctx, {
    eventId: args.eventId,
    batchKey: args.batchKey,
    target: 'guests',
    result,
  });

  // ONE batch-level audit entry (never one per row). PII stays out of the
  // payload — `reason` carries counts and the batch key only.
  await insertAdminAuditLog(
    {db: ctx.db, meta: ctx.meta},
    {
      adminId: user._id,
      action: ADMIN_AUDIT_ACTIONS.GUEST_IMPORT,
      eventId: args.eventId,
      organizerId: event.organizerId,
      reason: `batch ${args.batchKey}: ${insertedCount} added, ${skippedCount} skipped`,
      source: 'admin-ui',
    },
  );

  return result;
}
