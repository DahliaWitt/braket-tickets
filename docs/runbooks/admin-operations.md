# Admin Operations Incidents

This runbook is for community admins, root admins, and engineers who support door operations. It assumes access to Convex Dashboard and the admin or community-admin UI. Use it when check-in, roster, or audit-log behavior looks wrong. It does not cover payment, auth, magic-link, or shared-vetting incidents. Use [Community Access Ops](./community-access-ops.md) for invite-link or trust-link issues.

Source of truth:

- `backend/convex/events/check_in.ts`
- `backend/convex/events/analytics.ts`
- `backend/convex/events/analytics_export.ts`
- `backend/convex/events/management.ts`
- `backend/convex/events/_impl/management.ts`
- `backend/convex/events/imported_tickets.ts`
- `backend/convex/events/_impl/imported_tickets.ts`
- `backend/convex/lib/imports/bulk.ts`
- `backend/convex/communities/management/audit.ts`
- `frontend/src/app/features/admin/pages/check-in/check-in.component.ts`

Jump to:

- [Diagnose a failed check-in](#diagnose-a-failed-check-in)
- [Explain a count mismatch](#explain-a-count-mismatch)
- [Fix a roster mismatch](#fix-a-roster-mismatch)
- [Check missing audit logs](#check-missing-audit-logs)
- [Fix a roster export issue](#fix-a-roster-export-issue)
- [Handle oversized management data](#handle-oversized-management-data)
- [Manage imported (external) ticket holders](#manage-imported-external-ticket-holders)

## Diagnose a failed check-in

The [scanner](../../frontend/src/app/features/admin/components/check-in-scanner/check-in-scanner.component.ts) reads a held QR code once. To retry, keep the camera running, move the code out of view for about half a second, then show it again. A different code can scan as soon as the current check finishes.

**Stop Scanner** turns off the camera. Restarting with the same code in view preserves the result of a pending check-in. If you stop while the browser requests camera access, finish the permission prompt before restarting.

The door and admin flows both use `events/check_in.checkIn`. The mutation accepts either `ticketId` or `guestId`.

These are the current check-in failure messages:

- `Invalid Ticket QR Code`
- `Invalid Guest QR Code`
- `Ticket not found`
- `Guest ticket not found`
- `Ticket is <status>. Cannot check in.`
- `Guest already checked in at <time>`
- `Ticket is NOT valid. It is being resold, and someone else is buying it right now.`
- `This <ticket|guest pass> is for a different event, <event title>.`

`Ticket not found` and `Guest ticket not found` are returned uniformly when
either the record truly does not exist, the caller lacks scan authority for
the event, or the referenced event row is missing (data-corruption case).
The uniform response prevents cross-organizer ticket enumeration. When
debugging, inspect the `adminAuditLogs` table and server logs for
`[ticket_check_in] orphaned ticket` or `[ticket_check_in] orphaned guest`
entries (emitted via `logger.error` on the data-corruption path) to
disambiguate orphans from ordinary auth denials.

For a ticket incident, inspect these tables in order:

1. `tickets`
2. `events`
3. `resale_listings`

For a guest incident, inspect these tables:

1. `guests`
2. `events`

Keep these verified behaviors in mind:

- root admins, community admins, and the community's scanners can check in; scanners only while the event is `published`
- a `listed` resale listing is auto-cancelled so the seller can check in
- a `pending` resale listing blocks entry
- a successful ticket check-in sets the ticket status to `used`
- a successful guest check-in sets `checkedInAt` and `checkedInBy`

## Explain a count mismatch

The live summary in `events/analytics.getEventCheckInSummary` derives native ticket check-in stats without patching the `events` document:

- `checkedIn`: `events.checkedInCount` (a stored baseline) plus the event's sharded counter, never below 0. `backend/convex/lib/events/check_in_counter.ts` wraps `@convex-dev/sharded-counter` with 16 shards per event.
- `lastCheckInAt`: the newest `checkedInAt` among `used` native tickets, read from `tickets.by_event_status_checkedInAt`. It is `null` when none are checked in.

`events/check_in.checkIn`, `events/check_in.revertCheckIn` and `orders/core.applyExternalRefund` update the sharded counter. None of them write check-in counts to `events`, so scans at a busy door don't conflict with each other or re-run public event queries.

The current behavior is:

- check-in adds 1 to the sharded counter
- revert subtracts 1
- force-refunding `used` tickets subtracts 1 per ticket
- revert and refund move `lastCheckInAt` back to the previous checked-in ticket, or `null` if none remain
- guest and imported ticket check-ins do not affect this count

The sharded counter can be negative on its own, for example after reverting a ticket that was scanned before the counter existed. Read the combined count, not either part alone.

If the combined count drifts from the number of `used` tickets, re-run the checked-in counter backfill (`migrations:backfillEventCheckedInCount` with `{"reset":true}`; see [Convex Backend](./convex-backend.md#run-the-backfill-with-the-right-export-path)). It sets the baseline to the `used` ticket count minus the sharded counter, so it is safe to run while scanning continues.

## Fix a roster mismatch

Clear **Filter attendees** before comparing the Tickets and Guestlist counts. Both counts reflect the filter. On the scanner and event management pages, press Tab to focus the selected tab. Left and Right Arrow switch sections. Home and End select the first and last sections.

The current roster and analytics entrypoints are:

- `events/analytics.getEventCheckInSummary`
- `events/analytics.getEventCheckInPostMortem`
- `events/analytics.getEventAttendeeRosterPage`
- `events/analytics.searchEventAttendeesPage`
- `events/analytics_export.exportEventRosterCsv`

The backend enforces the current roster/export access boundary:

- community scanners (door staff) can access live roster data needed for event operations, including attendee contact information shown by the roster and ticket/guest list views
- CSV export remains stricter than live roster viewing and is limited to community admins and root admins

If the roster UI appears to be missing emails for a scanner, treat that as a product regression or stale client assumption rather than expected behavior.

CSV export has stricter access than live roster viewing:

- export requires a community admin or root admin
- door staff are rejected
- exports are rate-limited to 10 per user per event per hour

## Check missing audit logs

Opening Event Management no longer writes `event.management.view`. The summary, buyer and resale queries check management access on every read. Historical view entries remain visible. The audit log still records exports and audited mutations, but it cannot tell you who viewed buyer or seller details after this change.

The current audit entrypoints are:

- `communities/management/audit.recordCheckIn`
- `communities/management/audit.logAdminAccess`
- `communities/management/audit.listAuditLogs`
- `communities/management/audit.cleanupOldAuditLogs`

Check-in writes the ticket or guest update first. The code schedules the audit insert afterward with `ctx.scheduler.runAfter`. That means a check-in can succeed before the audit row appears.

### Request metadata on audit rows (`ipAddress` / `userAgent`)

Audit rows capture the platform-provided client IP and User-Agent from
`ctx.meta.getRequestMetadata()` (see `backend/convex/lib/admin_audit_log.ts` and
`backend/convex/lib/request_metadata.ts`). These come from the Convex platform,
not from spoofable `x-forwarded-for`/`x-real-ip` headers. Expectations when
reading rows:

- Rows written directly by a user-triggered mutation carry the caller's
  IP/User-Agent automatically.
- Scheduler-deferred writes (check-in audit rows) carry the values captured by
  the scheduling mutation and passed through args — request metadata does not
  survive `ctx.scheduler`.
- Rows written by crons, system flows (`source: "system"`), or runtimes without
  metadata support have both fields absent. Absent fields on those rows are
  expected, not a regression.

Community scanners are intentionally limited to scanner-originated check-in audit writes:

- `ticket.check-in`
- `guest.check-in`

If you see a non-check-in audit action attributed to scanner workflows, treat that as a regression in the write path or an unexpected caller identity.

These audit categories are available today:

- `event`
- `application`
- `check-in`
- `payment`
- `trust-link`
- `role`
- `magic-link`
- `account`
- `email`

If an audit log appears missing:

1. Confirm that the primary check-in write succeeded.
2. Allow for scheduler lag.
3. Query `adminAuditLogs` with the `check-in` category.
4. Check whether the daily cleanup path removed older rows.

If the missing audit entry is for `trust-link` or `magic-link`, switch to [Community Access Ops](./community-access-ops.md). Those incidents use different write paths and different expected actions.

## Fix a roster export issue

`events/analytics_export.exportEventRosterCsv` currently:

- generates the CSV on the server
- records an audit log for each export
- prefixes spreadsheet-formula characters to prevent CSV injection

If an export succeeds but the file contents look wrong, inspect the export action and the roster row shape together. Those files are coupled by `LINT.IfChange` and `LINT.ThenChange`.

## Handle oversized management data

The admin event management page subscribes live to reactive Convex queries for every surface so all stats stay synchronized to the same Convex database snapshot:

- `events/management.getManagementSummary` (query) — summary, revenue, tier counts, pricing distribution, sales by day, check-in stats, imported counts
- `events/management.getManagementPurchases` (query) — completed orders with financial + ticket summaries
- `events/management.getManagementResale` (query) — resale listings, resale metrics, notification subscribers
- `events/guests.listByEvent` (query) — guest list
- `events/imported_tickets.listByEvent` (query) — imported external ticket holders

Sales per day groups active tickets by the original order date in the event's time zone. Cancelling or refunding a ticket reduces that day's count and the quantity under Revenue by ticket type. Purchases and Buyers still include the completed order.

The three management queries and the standalone pricing query require manage access. A signed-in user without that permission gets `FORBIDDEN`. The guest and imported-ticket lists use `requireEventForRoster`, so door staff can read the roster of a published event without management access.

The summary calculates pricing from the same orders and tickets it uses for daily sales. The standalone pricing query allows 30,000 rows in total across financial events, completed orders and any tickets needed to reconcile free or refunded range-price sales. Fixed-price orders do not trigger ticket reconciliation.

Each surface fails closed when its own dataset would otherwise be truncated and produce incorrect totals. The current hard caps are:

- tickets: 10,000 rows per read for summary, purchases, and pricing reconciliation. Post-event analytics applies the same limit to active checked-in tickets.
- guests: 5,000 rows (`guests.listByEvent`)
- orders: 10,000 rows (summary and purchases)
- order financial events: 20,000 rows (summary, purchases and standalone pricing)
- resale listings: 5,000 rows (resale)
- resale notifications: 1,000 rows (resale)

When a cap is hit, the affected query throws `MANAGEMENT_DATA_TOO_LARGE` and includes the dataset name plus the limit in the error payload. Treat that as intentional protection against partial analytics, not as a transient outage.

If a management surface fails with that error:

1. Confirm which table crossed the cap in Convex Dashboard — the error payload names the dataset.
2. Check the error for other datasets over their limits. The page hides the dashboard if any of its five management queries fails.
3. Do not raise the in-code `.take()` limit as a quick fix.
4. Treat the incident as a reporting follow-up for chunked loading or summary-backed large-event admin views.

## Manage imported (external) ticket holders

External ticket holders (Resident Advisor and other platform exports) are
imported from CSV/paste into the `importedTicketHolders` table. They are inert
admission records — never linked to Braket user accounts, never part of any
revenue, payout, refund, or NOTAFLOF calculation. They appear in the buyers /
attendee views and the door roster, are scannable by their external barcode,
and are searchable by that barcode for the manual door fallback.

Registered functions in `events/imported_tickets.ts`:

- `events/imported_tickets.importBatch` (mutation) — commits one import batch
  (one file = one batch key = one transaction). Enforces event-edit access,
  re-validates every row, caps batch size, and is idempotent under retry by
  batch key.
- `events/imported_tickets.listByEvent` (query) — reactive roster of imported
  entries for an event (powers the buyers view and the door check-in list).
- `events/imported_tickets.checkIn` (mutation) — idempotent id-based check-in;
  an already-checked-in entry returns its existing state (feeds the
  duplicate-scan warning) instead of erroring.
- `events/imported_tickets.removeEntry` (mutation) — removes a single entry by
  `id`.
- `events/imported_tickets.removeBatch` (mutation) — removes an entire batch by
  `{eventId, batchKey}`; returns `{removedCount, checkedInCount}`.
- `events/imported_tickets.redactByEmail` (internalMutation) — operator privacy
  redaction, cross-referenced below.

The door scanner path is `events/check_in.checkIn`. When native ticket/guest
resolution fails and the caller passed the scanned `eventId`, the payload is
normalized (trim + lowercase) and matched against
`importedTicketHolders.externalRefKey` for THAT event only.
The result carries the `imported` object (name, ticket type label, source
label) so door staff can see it is an external ticket.

### Import caps and error codes

The guest preview and `events/guests.addMany` match guests by name and email.
Both ignore case and surrounding spaces and collapse repeated spaces in names.
For imported tickets, skip mode uses the barcode to identify duplicates.
On rows without a barcode, the preview warns about a matching name and email
and keeps the row.

See [shared import rules](../../shared/domain/import-rules.ts) for file and
field limits and [bulk imports](../../backend/convex/lib/imports/bulk.ts) for
the event cap and error codes.

- `MAX_IMPORT_BATCH_SIZE` = 500 rows per file. Files over the cap are rejected at
  preview — the client never silently chunks a file. Error code
  `BATCH_TOO_LARGE`; remedy is to split the file and import each part.
- `MAX_IMPORTED_ENTRIES_PER_EVENT` = 5000 cumulative imported entries per event.
  Error code `IMPORT_CAP_EXCEEDED`.
- Empty / header-only input: error code `IMPORT_EMPTY`.

### Remove a batch (including stale re-imports)

Batch removal requires event-edit access and is audit-logged (one entry per
removal, not one per row). Removing a batch that contains checked-in entries is
allowed; the operator is warned with the checked-in count, and the audit entry
records that count. Derived door totals drop accordingly (the imported check-in
counts are derived from the table, not from the ticket-scoped denormalized
counter, so removal is reflected immediately in the roster and the per-source
breakdown).

To remove a batch, use `events/imported_tickets.removeBatch` with the event's
`_id` and the batch's `batchKey` (visible on the imported-tickets section of the
buyers view, grouped per batch). To remove a single entry, use
`events/imported_tickets.removeEntry` with the entry `_id`.

### No liveness / revocation check (the refund caveat)

External barcodes are validated ONLY against the CSV that was imported — there
is no live check against the external platform. A ticket that was refunded or
revoked on RA after export **still scans** if it was present in the imported
CSV. This is intentional (out of scope: no API/OAuth integration with external
platforms). The remedy when this matters at the door:

1. Re-export a fresh attendee list from the external platform as close to doors
   as possible.
2. Re-import it. In the default "skip duplicates" mode, barcodes already present
   are skipped, so only genuinely new tickets are added.
3. Remove the stale batch(es) via `events/imported_tickets.removeBatch` so
   revoked barcodes no longer resolve. Removing a batch with checked-in entries
   is allowed with the checked-in-count warning.

Note that acceptance is limited to exact-match within the scanned event's
imported set, so a forged or copied barcode is contained by the same
duplicate-scan protection as native tickets, and external references never check
in across events.

### Privacy requests for imported entries

Imported names and emails are personal data. There is no account linkage to
resolve, so email is the only identifier. Use the operator redaction mutation
`internal.events.imported_tickets.redactByEmail` (args
`{email, operatorUserId}`; `cursor` is internal to the sweep — omit it) to redact
imported entries whose email matches a verified address across all events; it
clears the name/email to a tombstone while leaving the inert admission record and
its audit trail intact. The sweep is paginated and self-reschedules across
transactions (there is no email index), so the first call returns
`{redactedCount, isDone}` for the first page and later pages complete in the
background — confirm completion via the `imported_tickets.redact` audit entries
rather than the first return value. Full procedure and the identifier table
(including `importedTicketHolders.email`) live in
[Privacy Requests](./privacy-requests.md) → "Locate Braket Data".

### Import and imported-check-in audit actions

Batch-level, in the `check-in`/import audit categories (values in
`backend/convex/lib/admin_audit_actions.ts`):

- `guest.import` — guest bulk add batch.
- `imported_tickets.import` — external ticket import batch.
- `imported_tickets.remove` — single imported entry removal.
- `imported_tickets.batch_remove` — batch removal (records the checked-in count).
- `imported_tickets.check-in` — external ticket-holder check-in at the door.
- `imported_tickets.redact` — operator privacy redaction.

Audit entries and error messages carry counts, batch keys, and row indexes
only — never raw names or emails.
