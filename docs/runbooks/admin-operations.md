---
title: Admin Operations
category: Runbooks
order: 1
description: Incident response runbook — admin operations
access: public
---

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

The door and admin flows both use `events/check_in.checkIn`. The mutation accepts either `ticketId` or `guestId`.

These are the current check-in failure messages:

- `Invalid Ticket QR Code`
- `Invalid Guest QR Code`
- `Ticket not found`
- `Guest ticket not found`
- `Ticket is <status>. Cannot check in.`
- `Guest already checked in at <time>`
- `RESALE IN PROGRESS — This ticket is currently being purchased by another user. The ticket holder has listed this ticket for resale. Do NOT allow entry.`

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

- root admins, event admins, and scanners for that specific event can check in
- a `listed` resale listing is auto-cancelled so the seller can check in
- a `pending` resale listing blocks entry
- a successful ticket check-in sets the ticket status to `used`
- a successful guest check-in sets `checkedInAt` and `checkedInBy`

## Explain a count mismatch

The live summary in `events/analytics.getEventCheckInSummary` reads two denormalized event fields:

- `events.checkedInCount`
- `events.lastCheckInAt`

`events/check_in.checkIn` and `events/check_in.revertCheckIn` maintain those fields.

The current behavior is:

- check-in increments `checkedInCount`
- check-in updates `lastCheckInAt`
- revert decrements `checkedInCount`
- revert does not roll back `lastCheckInAt`

`lastCheckInAt` is a most-recent-activity marker, not a fully derived aggregate. If someone expects `lastCheckInAt` to move backward after a revert, that expectation is wrong.

The repo does not include a dedicated checked-in counter rebuild task. If `events.checkedInCount` drifts from the number of used tickets, treat that state as a backend repair task.

## Fix a roster mismatch

The current roster and analytics entrypoints are:

- `events/analytics.getEventCheckInSummary`
- `events/analytics.getEventCheckInPostMortem`
- `events/analytics.getEventAttendeeRosterPage`
- `events/analytics.searchEventAttendeesPage`
- `events/analytics_export.exportEventRosterCsv`

The backend enforces the current roster/export access boundary:

- community scanners (door staff) can access live roster data needed for event operations, including attendee contact information shown by the roster and ticket/guest list views
- CSV export remains stricter than live roster viewing and is limited to admin/event-manager/root-admin access

If the roster UI appears to be missing emails for a scanner, treat that as a product regression or stale client assumption rather than expected behavior.

CSV export has stricter access than live roster viewing:

- export requires admin, event-manager, or root-admin access
- door staff are rejected
- exports are rate-limited to 10 per user per event per hour

## Check missing audit logs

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

The admin event management page loads three per-surface Convex actions, each delegating to `backend/convex/events/_impl/management.ts`. Every action writes an `event.management.view` audit log before returning data:

- `events/management.getManagementSummary` (action) — summary, revenue, tier counts, sales-by-day, check-in stats
- `events/management.getManagementPurchases` (action) — completed orders with financial + ticket summaries
- `events/management.getManagementResale` (action) — resale listings, resale metrics, notification subscribers

Guests are served separately by `guests.listByEvent` (reactive query).

Each surface fails closed when its own dataset would otherwise be truncated and produce incorrect totals. The current hard caps are:

- tickets: 10,000 rows (summary)
- guests: 5,000 rows (`guests.listByEvent`)
- orders: 10,000 rows (purchases)
- order financial events: 20,000 rows (summary + purchases)
- resale listings: 5,000 rows (resale)
- resale notifications: 1,000 rows (resale)

When a cap is hit, the affected query throws `MANAGEMENT_DATA_TOO_LARGE` and includes the dataset name plus the limit in the error payload. Treat that as intentional protection against partial analytics, not as a transient outage.

If a management surface fails with that error:

1. Confirm which table crossed the cap in Convex Dashboard — the error payload names the dataset.
2. Other surfaces on the page continue to load independently, because the split queries isolate per-surface failures.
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

Defined in `backend/convex/lib/imports/bulk.ts`:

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

## Self-service guest-list rollout and operations

Community artist/staff defaults are copied onto each new per-event assignment;
changing a default never changes existing grants. Community Settings keeps the
defaults form unavailable until confirmed values load, so unresolved or failed
reads cannot overwrite saved values with the effective 2/2 fallback. Per-event
slot overrides accept whole numbers from 0 through 100. Selecting a community
member links that account only while the entered email still matches; editing
the address unlinks the hidden account identity, and “Use email only” does so
explicitly. Search results remain a native list of buttons rather than an
incomplete listbox widget. Reducing a grant below usage or revoking an
assignment preserves every existing guest and its snapshotted
source attribution. Tickets for guests the delegate added are still delivered
after revocation, including after an organizer email correction. The holder's
own admission ticket is not: revoking stops it, like the invite email. The
holder's admission row stays on the door roster; remove it from the guests tab
if the revoke was for a mistyped email. Re-inviting the same email re-attributes
that row and sends its ticket if it was never sent. An
assignment holder gets their own admission unless they already hold a valid
ticket for the event, or the event already has an organizer guest row or an
earlier assignment admission for that email. Another delegate's self-service
guest with the same email does not count. Deleting an event deletes its
assignments and `guestListEventStats` row as the last cleanup step. Its
`guests` rows and audit events stay; audit events are removed by the retention
cleanup. Revocation immediately ends both signed-in and emailed-link
access. Organizer edits to a self-service guest keep the source attribution and
require a valid email; changing that email queues a fresh ticket for the
corrected recipient. Organizer removal of a self-service guest uses the same
counter-maintaining path as delegate removal. The assignment holder's admission
cannot be deleted from the generic guest roster while the assignment is active.
Bulk staff import uses durable target `assignmentStaff` and accepts name, email,
and optional `slotOverride`. This target has a guest-list-specific
50-row cap because every accepted row may create an assignment, admission,
audit record, counters, and scheduled delivery work in one transaction. Split
larger rosters into separately keyed batches.

Delegates (signed-in or emailed-link) cannot edit or remove a guest who has
already checked in (`GUEST_CHECKED_IN`), and cannot add or change a guest to an
email that already has a guest row for the event (`DUPLICATE_GUEST`). Each
assignment may trigger at most 3 ticket emails per granted slot over its
lifetime (`guestListAssignments.selfServiceSendCount`, counted on every delegate
add and every email change). Removing a guest frees the slot but not the send
budget; once the budget is spent, delegate adds and email changes fail with
`SEND_LIMIT` and the organizer handles further changes. Emailed-link tokens
are resolved by a read-only digest lookup first; unknown or malformed tokens
answer `unavailable` without any rate-limit write. A resolved token is limited
to 120 resolutions per minute per assignment (`guestListTokenResolve` in
[`backend/convex/lib/rate_limits.ts`](../../backend/convex/lib/rate_limits.ts)).
A captured emailed-link token is held in that browser tab's sessionStorage
until the server answers definitively, so a reload after a transient failure
resumes. Signing out clears it only in the tab that signs out; it is gone
when the tab closes. Delegate resolution (`authorizeToken`, `claimSignedIn`, `getView`) answers
`retry` while the feature is disabled, when that limit is hit, or on an
unexpected server error. The delegate page then shows a retryable error and
keeps the browser's saved link. Only `unavailable` (unknown, revoked, ended or
cancelled) makes it forget the link. A delegate can also learn whether an email
is already on the event's guest list from a `DUPLICATE_GUEST` rejection. That
check is bounded by the delegate add and edit rate limits.
Guest and assignment pages are capped at 100 rows per request.

Each event supports at most 500 active artist/staff assignments and 5,000 total
guest admissions across manual guests, guest imports, assignment-holder
admissions, and self-service additions. Revoked assignment history does not
count toward the active-assignment cap. Capacity failures use stable
`ACTIVE_ASSIGNMENT_CAP_EXCEEDED`, `GUEST_ADMISSION_CAP_EXCEEDED`, or
`IMPORT_CAP_EXCEEDED` error codes. Legacy data that is already over a cap and
has no counter snapshot reports `GUEST_LIST_EVENT_CAP_EXCEEDED` on new writes,
but removals and revocations remain available so an operator can reduce it back
to the supported boundary.

The assignment list keeps only its first page reactive. Loaded later pages are
deduplicated by assignment ID and discarded when the first-page boundary
changes. Expanded guest rows are bounded snapshots, not live subscriptions;
when an expanded assignment's live usage changes, its first guest page is
refetched, and additional pages require Load more again.

The feature remains fail-closed until both guest-list verification flags are
complete and `guest_list/maintenance.enable` records `enabledAt`. Enablement
also gates on three component-tracked migrations: the email-delivery
recipient-key backfill, the ticket roster projection backfill, and the
per-event guest-list stats backfill. Use the
runner entrypoints below rather than invoking the migration functions directly
— the runners record component state under the exact names `enable` checks.

`migrations:runGuestListBackfills` runs four steps in order — guest email keys,
ticket roster projection, per-event stats, assignment date projection. Each
step uses its own batch size: the row-oriented steps advance in normal batches,
while the event-stats step processes one event per transaction because a dense
event may read its full bounded guest and assignment rosters. An
operator-supplied `batchSize` is accepted but ignored so it cannot raise the
event-stats bound.

```bash
pnpm convex run migrations:runGuestListBackfills '{"dryRun":true}'
pnpm convex run migrations:runGuestListBackfills
pnpm convex run migrations:runEmailDeliveryRecipientKeyBackfill '{"dryRun":true}'
pnpm convex run migrations:runEmailDeliveryRecipientKeyBackfill
pnpm convex run migrations:runTicketRosterEmailBackfill
pnpm convex run migrations:runGuestListEventStatsBackfill
pnpm convex run guest_list/maintenance:recordBackfillVerification
```

(`runTicketRosterEmailBackfill` and `runGuestListEventStatsBackfill` re-run
those steps standalone; both are already part of `runGuestListBackfills`, but
running them through their own entrypoints also records the completion state
`enable` reads.)

Poll the feature state while the verifier advances through its scheduled
batches:

```bash
pnpm convex run guest_list/maintenance:getFeatureState
```

Wait until `verificationInProgress` is `false`, both completion flags are
`true`, and `verificationCompletedAt` is present. Then enable the feature:

```bash
pnpm convex run guest_list/maintenance:enable
```

A rejected enablement throws `GUEST_LIST_ENABLE_BLOCKED` and lists every
blocker in `error.data.blockers` (for example
`recipientKeyBackfillIncomplete`, `ticketRosterEmailBackfillIncomplete`,
`guestListEventStatsBackfillIncomplete`, or `guestCountBackfillIncomplete`).

The recipient-key migration must finish before `enable`. New email-delivery
rows always write a normalized key (unnormalizable recipients get a sentinel
key so they never join the legacy scan). Until the backfill completes,
recipient-scoped deduplication checks the normalized and exact indexes, then a
maximum of 100 unkeyed legacy deliveries for the same source; above that cap it
fails closed with `EMAIL_DELIVERY_LEGACY_RECIPIENT_SCAN_EXCEEDED` rather than
scanning further or risking a duplicate ticket.

**Oversized legacy events.** An event holding more than 5000 guest admissions
or 500 active assignments cannot be counted. The stats backfill skips it and
logs the overage instead of stopping the series, and verification reports it
and keeps `guestCountBackfillComplete` false. To move forward:

```bash
pnpm convex run guest_list/maintenance:listEventsMissingGuestListStats
pnpm convex run guest_list/maintenance:describeGuestListEventLoad '{"eventId":"<id>"}'
```

The list also includes events created after the backfill with no guest-list
activity yet; those are normal. Only an event whose `describeGuestListEventLoad`
result has a non-null `overage` is oversized.

Either reduce the event's roster below the caps and run
`guest_list/maintenance:reconcileEventCounters` for it, or explicitly
acknowledge it:

```bash
pnpm convex run guest_list/maintenance:recordBackfillVerification \
  '{"acknowledgedOversizedEventIds":["<id>"]}'
```

An acknowledgement only applies to an event that is currently uncountable, is
logged on every verification batch that consumes it, and never fabricates
counters — guest-list writes for that event keep failing closed with
`GUEST_LIST_EVENT_CAP_EXCEEDED` until its roster is reduced and reconciled.

Inspect `guest_list/maintenance.getFeatureState` before exposing the organizer
UI. Verification is cursor-batched and self-schedules until every guest and
event has been checked; `enable` rejects while `verificationInProgress` is true
or either completed scan found a mismatch. Re-run
`recordBackfillVerification` after correcting a mismatch to start a fresh
authoritative scan. Starting a run (no `runId`) clears both completion flags
and `enabledAt`, so on a live deployment it disables the feature until the scan
finishes and `enable` is run again. Events with no `guestListEventStats` row
yet (for example, created after the backfill with no guest-list activity)
pass verification, because the first guest-list write counts that row from the
roster. While it is off, delegate pages show a
retryable error and keep their saved links. If counters drift, run
`guest_list/maintenance.reconcileEventCounters` with the affected `eventId`.
Rollback is fail-closed: run `pnpm convex run guest_list/maintenance:disable`;
delegate access and the guest-list assignment and delegate mutations stop
immediately, with one deliberate exception — organizers can still revoke an
assignment while the feature is disabled, because revocation is the
containment action for a leaked invite link and permanently invalidates its
credentials. The flag does not stop invite and ticket emails that were already
scheduled (`guest_list/invites.sendInviteAttempt`, automatic guest tickets), or
the generic organizer guest roster edit and remove. Do not delete
assignments or sourced guests, because those rows preserve ticket validity and
attribution.

Guest-list audit events follow the same 365-day retention window as admin audit
logs. `guest_list/maintenance.cleanupAuditEvents` deletes them in resumable
500-row batches and self-schedules while a full expired batch remains.
