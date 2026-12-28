# Convex Backend Incidents

This runbook is for engineers who support the Convex backend in production or preview. It assumes access to GitHub Actions, Convex Dashboard, and the backup host. Use it when deploys fail, functions throw, crons stop running, or data needs recovery.

Source of truth:

- `.github/workflows/deploy.yml`
- `.github/workflows/deploy-preview.yml`
- `backend/convex/crons.ts`
- `backend/convex/migrations.ts`
- `backend/convex/schema.ts`

Jump to:

- [Restore a failed Convex deploy](#restore-a-failed-convex-deploy)
- [Run a safe schema migration](#run-a-safe-schema-migration)
- [Investigate function errors](#investigate-function-errors)
- [Restore a failed cron job](#restore-a-failed-cron-job)
- [Restore data from backup](#restore-data-from-backup)

## Restore a failed Convex deploy

**Symptom:** `pnpm convex deploy` fails in CI, or functions do not update after a push to `main`. The deploy workflow runs that command from the repo root.

Start with these checks:

1. Check the failing `deploy-convex` or `deploy-convex-dev` job in GitHub Actions.
2. Read the first deploy error in the job output.
3. Classify the failure before you change code or secrets.

For manual dev deploy commands, including the destructive dev-data reset path for schema-narrowing changes, use [Deployment & CI: Run a manual deploy](./deployment-ci.md#run-a-manual-deploy).

The table below lists the common deploy failures:

| Cause                         | Fix                                                                                                                       |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Schema validation             | See [Run a safe schema migration](#run-a-safe-schema-migration)                                                           |
| Bundle error                  | Fix the code error, push again                                                                                            |
| Deploy key invalid            | Regenerate in Convex Dashboard → Settings → Deploy Keys, update `CONVEX_DEPLOY_KEY` GitHub secret                         |
| Rate limit                    | Wait 5 minutes, re-run the GitHub Action                                                                                  |
| `RequiredEnvironmentVariable` | A required env var declared in `backend/convex/convex.config.ts` is missing — run the matching `sync:env:*` before deploy |

### Inspect data with an inline query

For ad-hoc read-only inspection, prefer `--inline-query` (convex 1.36+) over
writing throwaway named query functions:

```bash
pnpm convex run --inline-query 'await ctx.db.query("events").order("desc").take(5)'
```

Inline queries are read-only; anything that writes still needs a real
(reviewed, committed) mutation.

### Roll back with a revert commit

Convex does not have a built-in "rollback to previous deployment" command. To rollback:

1. Find the last known good commit: `git log --oneline main`
2. Create a revert commit: `git revert <bad-commit-sha>`
3. Push to main — CI will redeploy the reverted code
4. If the bad deployment included a schema change, you may need a migration from the next section

**Do NOT use `git reset --hard` or force-push to main.**

**Don't revert the daily payouts release as it is.** The code before it treats an account on daily payouts as not set up, so every connected organizer would stop selling. Its payout job doesn't know what Stripe has paid since, and would pay out money from events that haven't happened yet. Its account setup would put organizers back on manual payouts, and nothing would release the $200 held for resales.

Fix forward instead. If one part is broken, change only that part on top of the current release and keep the rest: the schema, the community validators and read models, account setup, the $200 hold and its hourly release.

## Run a safe schema migration

**Symptom:** Deploy fails with "schema validation error" because a new required field was added to a table that has existing data.

### Use the two-phase deploy pattern

Adding a required field to an existing table requires two deploys:

1. **Phase 1:** Add the field as `v.optional(...)` in schema + backfill mutation
2. **Deploy Phase 1**, then run the backfill
3. **Phase 2:** Change the field to required (non-optional)
4. **Deploy Phase 2**

### Run the backfill with the right export path

Every backfill is a `migrations.define` (from `@convex-dev/migrations`) in `backend/convex/migrations.ts`. Before running anything, read the definition and verify:

1. the exported function name
2. whether it runs alone or through a runner such as `runTokenDigestBackfills`
3. any prerequisites in its notes below, such as an env var that must be set first

Verified examples from the current repo:

| Migration                        | Invocation                                                                                                                                                                                                                                                                                                                                | Notes                                                                                                                                                                                                                                                                                                   |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bearer token digest backfill     | `pnpm convex run --prod migrations:runTokenDigestBackfills '{"dryRun":true}'` before the real run                                                                                                                                                                                                                                         | Uses `@convex-dev/migrations`; requires `TOKEN_DIGEST_SECRET` to be set first                                                                                                                                                                                                                           |
| Broadcast delivery backfill      | `pnpm convex run --prod migrations:backfillEventBroadcastDeliveries '{"dryRun":true}'` before the real run                                                                                                                                                                                                                                | Uses `@convex-dev/migrations`; seeds `eventBroadcastDeliveries` from 30-day `emailDeliveries` history (see `docs/runbooks/email-delivery.md`)                                                                                                                                                           |
| Custom ticket tier backfill      | `pnpm convex run --prod migrations:backfillEventTicketTiers '{"dryRun":true}'` and `migrations:backfillInventoryTierCounts '{"dryRun":true}'`, then `migrations:runTicketTierBackfills`                                                                                                                                                   | Uses `@convex-dev/migrations`; moves legacy event pricing columns into `ticketTiers`, then rebuilds `event_inventory.tierCounts`                                                                                                                                                                        |
| Checked-in counter backfill      | CI runs `migrations:runPostDeployMigrations` after `pnpm convex deploy` (manual deploys must run it separately); re-run as a repair with `pnpm convex run --prod migrations:backfillEventCheckedInCount '{"reset":true}'`                                                                                                                 | Uses `@convex-dev/migrations`; sets the `events.checkedInCount` baseline to active `used` tickets minus the sharded check-in counter (one event per transaction, no-op when already aligned)                                                                                                            |
| Marketing email counter backfill | CI runs `migrations:runPostDeployMigrations` after `pnpm convex deploy` (manual deploys must run it separately); re-run as a repair with `pnpm convex run --prod migrations:backfillMarketingEmailShardedStats '{"reset":true}'`                                                                                                          | Uses `@convex-dev/migrations`; reconciles `shardedCounter` to exact `marketingEmailDeliveries` totals (one campaign per transaction, idempotent)                                                                                                                                                        |
| Magic link attribution backfill  | CI runs `migrations:runPostDeployMigrations` after `pnpm convex deploy` (manual deploys must run it separately); re-run as a repair with `pnpm convex run --prod migrations:backfillMagicLinkRedemptionOrganizers '{"reset":true}'`                                                                                                       | Uses `@convex-dev/migrations`; copies each link's community onto `magic_link_redemption_log` so member-list magic-link attribution resolves via a single indexed lookup. Does not change access                                                                                                         |
| Organizer member count backfill  | CI runs `migrations:runPostDeployMigrations` after `pnpm convex deploy` (manual deploys must run it separately); re-run as a repair with `pnpm convex run --prod migrations:backfillOrganizerMemberCounts '{"reset":true}'`                                                                                                               | Uses `@convex-dev/migrations`; reconciles each community's sharded direct-member counter against exact `effectiveRoles` membership in authz (one organizer per transaction, idempotent)                                                                                                                 |
| Retired directory table cleanup  | CI runs `migrations:runPostDeployMigrations` after `pnpm convex deploy` (manual deploys must run it separately); runs `clearOrganizerUserDirectory`, `clearOrganizerUserDirectoryRebuilds`, and `clearOrganizerUserDirectoryMembershipPropagations`                                                                                       | Uses `@convex-dev/migrations`; deletes all legacy directory projection rows (including copied `applicationAnswers`) and job rows. Drop the three deprecated table definitions in a Phase 2 PR only after `pnpm convex run --component migrations lib:getStatus` reports completion on both dev and prod |
| Daily payouts switch             | CI runs `migrations:runPostDeployMigrations` after `pnpm convex deploy` (manual deploys must run it separately); about ten minutes after that deploy, always repeat it for everyone with `pnpm convex run --prod migrations:startDailyPayouts '{"reset":true}'`, or someone who was connecting Stripe during the deploy may never be paid | Uses `@convex-dev/migrations`; puts every organizer with a Stripe account on daily payouts, once. Safe to repeat. See [Stripe Connect Ops](./stripe-connect-ops.md)                                                                                                                                     |
| Audit log move                   | See [Audit log move](#audit-log-move)                                                                                                                                                                                                                                                                                                     | Not a `migrations.define`: the rows go into a component table, so they use `convex import`                                                                                                                                                                                                              |

For a database restored from v0.1.18, follow the [email delivery upgrade](./email-delivery.md#upgrade-email-deliveries-from-v0118) before deploying the current schema.

### Custom ticket tier migration

Events used to store pricing in fixed columns (`price`, `slidingScaleEnabled`,
`slidingScaleMin`, `slidingScaleMax`, `supporterDefaultPrice`). They now store
an organizer-defined `ticketTiers` list, and `event_inventory.tierCounts`
tracks sold and held tickets per tier so a tier's own limit can be enforced.
Source: `backend/convex/migrations.ts` (`backfillEventTicketTiers`,
`backfillInventoryTierCounts`, `runTicketTierBackfills`).

The widened schema keeps the legacy columns optional, and every read goes
through `resolveEventTicketTiers` (`backend/convex/lib/events/ticket_tiers.ts`),
which derives the same tiers from the legacy columns when `ticketTiers` is
absent. The app therefore behaves the same before and after the backfill; the
backfill only moves the data. Orders and tickets are not migrated: the derived
tiers keep the ids `regular`, `notaflof`, and `supporter` that existing rows
already store in `tier`.

The derived supporter tier accepts what the old backend accepted: at least
`supporterDefaultPrice` and at least one cent above `price`. Checkout starts at
the larger of `supporterDefaultPrice` and `price` + $1, as the old checkout did.
Legacy amounts from $0.01 to $0.49 become $0.50, Stripe's minimum charge, because
the tier rules refuse them and the backfill stops on a tier that breaks a rule.
A free `price` therefore gives a supporter minimum of $0.50.

New orders record `ticket_orders.tierPricingKind` (the tier's pricing kind when
the order opened) for the price-spread stats. Older orders are not backfilled:
the stats read `regular` as fixed and `supporter` and `notaflof` as ranges, and
any other tier by its current pricing.

Run after the deploy that contains the widened schema:

1. Dry run each migration individually (`runTicketTierBackfills '{"dryRun":true}'` stops after the first migration's dry-run throw):

```bash
pnpm convex run --prod migrations:backfillEventTicketTiers '{"dryRun":true}'
pnpm convex run --prod migrations:backfillInventoryTierCounts '{"dryRun":true}'
```

2. Real run:

```bash
pnpm convex run --prod migrations:runTicketTierBackfills
```

3. Watch component progress:

```bash
pnpm convex run --prod --component migrations lib:getStatus --watch
```

Both migrations are idempotent. `backfillInventoryTierCounts` recomputes each
event's per-tier counts from its tickets and open orders and overwrites what
is stored, so it can be re-run later as a repair if per-tier counts drift.
Because `@convex-dev/migrations` treats a finished migration as a no-op unless
reset, pass `reset: true` when re-running it as a repair:

```bash
pnpm convex run --prod migrations:backfillInventoryTierCounts '{"reset":true}'
```

It uses the same definition as the counters that checkout and refunds keep, so
re-running it on an event whose counts are correct changes nothing
(`calculateTicketTierCounts` in
`backend/convex/lib/orders/inventory_reconciliation.ts`):

- Held: the quantity of the tier's open primary orders.
- Sold: the tier's `valid` and `used` tickets, plus tickets that were bought on
  resale and then refunded. A primary sale adds one and only a refund of that
  primary order takes it away. A resale moves the seat to the buyer's new
  ticket (the seller's ticket becomes `refunded`) without changing the count,
  and refunding a resale buyer does not put the seat back on sale. The per-tier
  sold counts therefore add up to `event_inventory.soldCount`.

It processes one inventory row per transaction because it reads every `valid`,
`used`, and `refunded` ticket of that event.

An inventory row with no `tierCounts` is one that sold tickets before per-tier
counting and has not been rebuilt yet. Checkout leaves such a row without
counts rather than starting a partial count. The counts are built in full
either by `backfillInventoryTierCounts` or, for a single event, the first time
an organizer saves its ticket tiers (`ensureTicketTierCounts` in
`backend/convex/lib/orders/inventory_reconciliation.ts`), so a tier limit
always counts earlier sales. Events created after the deploy start with an
empty record and need neither.
Until then, the editor's `events.management.getForEdit` does not rebuild them:
its per-tier `ticketTierStats` report `soldCount: null` (unknown) and
`canRemove: false` for every tier of such an event
(`backend/convex/lib/events/ticket_tier_stats.ts`). Saving the event's tiers
or running the backfill makes the real counts appear.

Do not remove the legacy columns or the fallback in `resolveEventTicketTiers`
until the backfill has completed in every deployment. The schema-narrowing
deploy is its own check: Convex rejects a schema without those columns while
any event document still has one.

**Rollback constraint:** Once `backfillEventTicketTiers` clears legacy `price`
on any event, or new `ticketTiers` events/orders are written, do not redeploy a
pre-widened release (Convex rejects a schema requiring `events.price` or the old
3-value `tier` union, pre-tier `validateTierPricing` rejects events without
`price`, and pre-tier release handlers decrement `heldCount` without updating
`tierCounts`). To roll back application behavior after deployment, ship a
rollback release that retains:

1. the widened schema (`events.price` optional, `ticketTiers` optional,
   `tier: v.string()`),
2. `resolveEventTicketTiers` and tier-aware pricing (`validateTierPricing` and
   its checkout callers), and
3. per-tier inventory count updates (`withTicketTierCountDelta` across holds,
   releases, and refunds) — or pause ticket writes and run
   `pnpm convex run --prod migrations:backfillInventoryTierCounts '{"reset":true}'`
   before re-enabling tier-aware checkout.

### Audit log move

The audit log moved from the `adminAuditLogs` table to the `auditLog` component
(`@vllnt/convex-events`). The new page starts empty after the deploy. This moves
the last 30 days across, with the time each action happened. Anything older
stays behind, and so do actions the new log doesn't record (see
[Admin Operations](./admin-operations.md#check-missing-audit-logs)). Source:
`backend/convex/communities/management/audit_backfill.ts`.

A person runs this once on dev and once on production, after the deploy that
adds the component. Run the commands from the repo root. They need `jq` and
show production. For dev, drop `--prod` and put
`doppler run --project braket-tickets --config stg --` in front of `bash` and
`pnpm`.

1. Export the rows to a file outside the repo. It holds names and email
   addresses. The script stops at the first error, so a line count at the end
   means the file is complete:

   ```bash
   bash -euo pipefail <<'SH'
   file="$HOME/audit-log.jsonl"
   since=$(( ($(date +%s) - 30 * 86400) * 1000 ))
   cursor=null
   : > "$file"
   while :; do
     page=$(pnpm exec convex run --prod communities/management/audit_backfill:exportPage \
       "{\"since\":$since,\"cursor\":$cursor}" < /dev/null)
     jq -c '.rows[]' <<< "$page" >> "$file"
     if [ "$(jq .isDone <<< "$page")" = true ]; then break; fi
     cursor=$(jq .continueCursor <<< "$page")
   done
   wc -l "$file"
   SH
   ```

2. Import the file once. `--append` keeps the entries written since the deploy.
   Importing twice shows every moved entry twice:

   ```bash
   pnpm convex import --prod --component auditLog --table events --append ~/audit-log.jsonl
   ```

3. Open `/community-admin/audit-log` for a community that was active in the last
   month. Check that older entries show their original dates, then delete the
   file.

If the file was imported twice, moved entries are the ones whose
`idempotencyKey` starts with `adminAuditLogs:`. Delete the extra copies in the
Convex Dashboard, under Data, with the `auditLog` component selected.

After both deployments are done, a follow-up PR removes `adminAuditLogs` from
`backend/convex/schema.ts`, deletes `audit_backfill.ts` with its test, and
removes this section. Once that PR is deployed, delete the `adminAuditLogs`
table in the Dashboard. Nothing prunes it any more, and its rows hold IP
addresses.

### Bearer token digest migration

The token digest hardening migration moves app-owned bearer tokens from plaintext
fields to purpose-scoped HMAC digests. It covers admin invites, magic links,
guest sessions, marketing unsubscribe preferences, marketing tracking delivery
tokens, and legacy user email-change fields.

Before deploying or running the backfill:

1. Set `TOKEN_DIGEST_SECRET` in the target Convex environment. Use a new
   high-entropy secret per environment.
2. Confirm the widened schema is deployed: plaintext token fields are optional
   and corresponding `*Digest` fields/indexes exist.
3. Run a dry run:

```bash
pnpm convex run --prod migrations:runTokenDigestBackfills '{"dryRun":true}'
```

4. If the dry run succeeds, run the real migration:

```bash
pnpm convex run --prod migrations:runTokenDigestBackfills
```

5. Watch component progress:

```bash
pnpm convex run --prod --component migrations lib:getStatus --watch
```

6. Verify no app-owned plaintext token fields remain before a future schema
   narrowing deploy. Do not remove the legacy fallback code until this check is
   true in the target deployment.

Existing sent links keep working because lookups compute the digest from the
raw token presented by the URL. Newly sent unsubscribe emails use
`marketingUnsubscribeTokens` rows so future emails do not need recoverable raw
tokens on preference rows.

### Follow the operating rules

- If a migration supports `dryRun`, use it first.
- If a migration self-schedules, invoke it once and monitor logs instead of launching parallel copies.
- Do not invent `cursor`, `batchSize`, or `dryRun` arguments for a file that does not export them.
- Verify the target table after the backfill before tightening the schema in a second deploy.

### Recover after a failed schema deploy

If a deploy already failed due to a required field on existing data:

1. The failed deploy did NOT change production — the old code is still running
2. Fix the schema (make field optional), push, let CI deploy
3. Run backfill, then make field required in a follow-up

## Investigate function errors

**Symptom:** Users report backend failures, or function errors appear to be rising.

### Check the failing path

1. Search Sentry for the suspected function in the `func` tag, or for the error message.
2. Open a matching event and read its stack trace. Search the Convex Dashboard logs for the event's `request_id` tag to see the log lines from the same request.
3. If Sentry has no matching event, check [Axiom](./observability.md#investigate-convex-alerts-in-axiom) and the Convex dashboard for errors the function logged before continuing.
4. If frontend capture is relevant, use Sentry for client-side context.

### Match the error to the likely cause

| Error Pattern                        | Likely Cause                     | Fix                                                                                                         |
| ------------------------------------ | -------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| "Document not found"                 | Race condition or deleted data   | Check if a cron job is cleaning up data that's still referenced                                             |
| "Unauthorized"                       | Authorization check denied       | Check the user's role/permissions in the relevant community via `backend/convex/lib/access.ts` helpers      |
| "Rate limited"                       | Token bucket exhausted           | Check `backend/convex/lib/rate_limits.ts` for the limit config; may need to increase for legitimate traffic |
| "Function timeout"                   | Long-running query or action     | Check Convex Dashboard → Functions for execution time; optimize or split the function                       |
| OCC (Optimistic Concurrency Control) | Write contention on hot document | Multiple mutations writing to the same row simultaneously; add retry logic or redesign the write pattern    |

### Ask the frontend for debug logs

Users can enable frontend debug logging to help diagnose issues:

```javascript
// In browser console
localStorage.setItem('debug', 'verbose');
// Refresh page, reproduce issue, share console output
```

## Restore a failed cron job

**Symptom:** Scheduled tasks are not running (expired orders not releasing, guest sessions persisting, digests not sent).

### Check the cron state

1. Check Convex Dashboard → Crons for execution status and last run time
2. Check Convex Dashboard → Logs filtered to the cron function name

### Use the current cron reference

| Cron                                          | Schedule         | Monitors                                                                                                                                             |
| --------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cleanup stale resale listings                 | Every 30 minutes | Resale listings that have expired or become invalid                                                                                                  |
| Cleanup expired guest sessions                | Hourly           | `guest_sessions` past 24h: deletes unreferenced rows, retires referenced rows (`retiredAt` set, credentials revoked), skips converted & retired rows |
| Release resale minimums                       | Hourly           | Lets Stripe pay out the $200 it holds back once an organizer's last resale event has ended                                                           |
| Cleanup stale email dedup keys                | Every 6 hours    | `emailDedup` table, keys older than 24h                                                                                                              |
| Send daily vetting digests                    | Hourly           | New vetting submissions for community admins                                                                                                         |
| Cleanup old email delivery failures           | Daily            | `emailDeliveryFailures` rows older than 30 days                                                                                                      |
| Cleanup old email delivery metadata           | Daily            | `emailDeliveries` rows older than 30 days                                                                                                            |
| Retry pending refund confirmations            | Every 15 minutes | `refundConfirmationRetries` rows parked after a refund email enqueue failed; see payments.md                                                         |
| Cleanup exhausted refund confirmation retries | Daily            | `refundConfirmationRetries` rows that exhausted retries more than 30 days ago                                                                        |
| Cleanup Resend component email records        | Daily            | Resend component delivery metadata after provider status retention windows                                                                           |
| Cleanup orphaned storage uploads              | Hourly           | Stored files older than 1 hour with no `confirmedUploads` row that no event, community or sent email uses: deletes them as abandoned uploads         |
| Ops health sweep (one cron per invariant)     | Every 15 minutes | Rows left by silent payment and email failures. A breach logs an ERROR line that Axiom alerts on; see observability.md                               |

The `auditLog` component runs its own daily cron, which deletes audit log entries older than 365 days. It does nothing until `communities/management/audit:configureRetention` has run once. Both deploy workflows run it after every deploy.

Expired ticket orders are released by the order expiry path, not by a cron. If that path is broken, investigate `orders/core:expire` and the Stripe checkout expiry handler. If inventory appears held with no open primary orders, use the held-count reconciliation steps in `docs/runbooks/payments.md`.

### Resume the cron path

Convex crons are part of the deployment — they cannot be individually restarted. If a cron is failing:

1. Check the error in Convex Logs
2. Fix the underlying function code
3. Deploy the fix — the cron will resume on its next scheduled run

If you need to run a cron function manually, look up the export path that `backend/convex/crons.ts` references, then run that export through the backend package. For example, the hourly digest cron maps to:

```bash
pnpm convex run --prod marketing/digests:sendDailyDigests
```

## Restore data from backup

**Symptom:** Data corruption or accidental deletion requires restoring from backup.

### Recovery policy

Treat production restore as incident response, not routine maintenance. Preserve the current production state first, prove the candidate backup in a temporary or non-production deployment, and prefer the narrowest repair that fixes the incident. A full production `--replace-all` import is a last-resort rollback because it replaces production with an older snapshot and discards all production writes after that backup.

### Preserve current production first

Before inspecting old backups or making repair changes, capture the current production deployment, including file storage:

```bash
pnpm convex export --prod --include-file-storage --path /tmp/convex-prod-before-INCIDENT-$(date -u +%Y%m%dT%H%M%SZ).zip
```

Copy that file somewhere durable before continuing.

### Locate a candidate backup

Backups are stored on the self-hosted NAS at `/mnt/user/appdata/braket-tickets/convex-backups/`. The `convex-backup` Docker service runs daily, exporting the full Convex database including file storage.

If you are on the backup host, list available backup artifacts:

```bash
ls -la /mnt/user/appdata/braket-tickets/convex-backups/
# Files named: convex-prod-YYYYMMDDTHHMMSSZ.zip
```

Choose the backup closest to, but before, the incident. Keep the NAS path as the private source of backup artifacts; copy the selected zip to a local working path before using it in CLI commands.

### Restore into a temporary deployment first

Import the candidate backup into a temporary or otherwise non-production Convex deployment. Replace `TEMP_DEPLOYMENT` with the deployment name or ref selected for the incident rehearsal.

```bash
pnpm convex import --deployment TEMP_DEPLOYMENT --replace-all /path/to/convex-prod-TIMESTAMP.zip
```

This `--replace-all` is allowed only because the target is temporary/non-production. Verify the candidate there before touching production:

1. Open the temporary deployment in Convex Dashboard.
2. Check the affected tables, documents, and file storage references.
3. Compare the candidate state with the preserved production export and the incident timeline.
4. Decide the smallest repair that fixes production.

### Prefer narrow repair

Prefer application-level repair through existing Convex mutations/actions or a purpose-built incident repair function that changes only the affected documents. Record the exact document IDs, table names, and before/after state in the incident notes.

If a table-level import is the smallest acceptable repair, extract that table from the verified snapshot and use `--table` with an explicit format and either `--append` or `--replace`:

```bash
pnpm convex import --prod --table TABLE_NAME --format jsonLines --append /path/to/TABLE_NAME/documents.jsonl
```

Use `--replace` instead of `--append` only after confirming that replacing every document in that table is acceptable:

```bash
pnpm convex import --prod --table TABLE_NAME --format jsonLines --replace /path/to/TABLE_NAME/documents.jsonl
```

Do not use table import as a shortcut when a smaller application-level repair is possible.

### Last resort: full production rollback

Only run a full production replacement after explicit incident approval. The approver must accept downtime, loss of every production write after the selected backup, and the need to re-run or manually repair any external side effects that happened after the backup, such as payment, email, or webhook state.

With that approval recorded, run:

```bash
pnpm convex import --prod --replace-all /path/to/convex-prod-TIMESTAMP.zip
```

After the import, verify key tables, file storage, auth-critical flows, event purchase state, and organizer/admin access in Convex Dashboard and the app.

### Check backup health

Verify the backup container is running:

```bash
docker ps | grep convex-backup
docker compose -f ops/docker-compose.yml logs convex-backup --tail 20
```

If the container is not running, check Docker Compose on the NAS.
