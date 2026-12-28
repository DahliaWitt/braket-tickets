# Observability Incidents

This runbook is for engineers who troubleshoot error reporting and backups. It assumes access to Sentry, the Convex dashboard, and the NAS host. Use it when backend errors stop reaching Sentry, backups stop running, or frontend error reporting disappears.

Source of truth:

- [Convex exception reporting](https://docs.convex.dev/production/integrations/exception-reporting) (configured in the Convex dashboard, not in this repo)
- `ops/docker-compose.yml`
- `frontend/scripts/runtime-config.ts`
- `.github/workflows/deploy.yml` and `.github/workflows/deploy-preview.yml` (frontend build steps)
- `frontend/public/_headers`
- `frontend/functions/monitor/proxy.ts`

Jump to:

- [Backend error reporting](#backend-error-reporting)
- [Restore backups](#restore-backups)
- [Investigate Convex alerts in Axiom](#investigate-convex-alerts-in-axiom)
- [Restore frontend error reporting](#restore-frontend-error-reporting)
- [Respond to an ops health alert](#respond-to-an-ops-health-alert)
- [Replay QA checklist](#replay-qa-checklist)
- [Find the deploy behind an error](#find-the-deploy-behind-an-error)

## Backend error reporting

Convex reports backend errors to Sentry itself, through its built-in exception reporting. Nothing in this repo runs, deploys or configures it: the Sentry DSN and the extra tag are set per deployment in the Convex dashboard under Deployment Settings → Integrations → Sentry. Convex offers exception reporting only on the Pro plan.

| Convex deployment                | Sentry project      | `environment` tag |
| -------------------------------- | ------------------- | ----------------- |
| `modest-impala-722` (production) | `community`         | `prod`            |
| `bright-swordfish-194` (staging) | `community-preview` | `dev`             |

Convex adds these tags to every event:

- `func`: the function that threw, for example `orders/core:open`
- `func_type`: `query`, `mutation`, `action` or `http_action`
- `func_runtime`: `default` or `node`
- `request_id`: the Convex request id. Search the Convex dashboard logs for it to see the log lines from the same request.
- `server_name`: the deployment name
- `environment`: see the table above
- `service`: `convex-backend`, a static tag added in the integration settings

For a signed-in caller, the Sentry user id is the caller's Convex `tokenIdentifier`. For a signed-out caller, Convex sets the caller's IP address as the Sentry user.

### What is reported

Only errors thrown out of a Convex function are reported. That includes expected application errors thrown with `throwAppError` (for example `UNAUTHENTICATED`), which arrive at level `error` like any other exception. Grouping and alert rules are configured in Sentry.

Convex streams console logs to [Axiom](#investigate-convex-alerts-in-axiom). When a function logs an error and continues, look in Axiom or the Convex dashboard. Sentry receives an exception only if the function throws.

### Backend errors are missing from Sentry

**Symptom:** Users report backend failures, or the Convex dashboard logs show failed functions, but Sentry shows no matching issue.

| Cause                                     | Fix                                                                                                                                                                                 |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The failure was logged, not thrown        | Expected. Read the line in the Convex dashboard logs. See [What is reported](#what-is-reported)                                                                                     |
| Event not there yet                       | Convex can take a minute or two to deliver an exception to Sentry                                                                                                                   |
| Looking in the wrong Sentry project       | Match the deployment to its project in the table above, then filter by `service:convex-backend`                                                                                     |
| Integration removed or DSN wrong          | In the Convex dashboard, open the deployment's Settings → Integrations → Sentry and compare the DSN with the Sentry project's Client Keys page. Each deployment has its own setting |
| Convex team no longer on the Pro plan     | Exception reporting is a Pro feature. Check the team's plan in the Convex dashboard                                                                                                 |
| Sentry quota exceeded or key rate-limited | Check Sentry billing and quota, and the project's Client Keys page for rate limits or a disabled key                                                                                |

---

## Restore backups

**Symptom:** No recent backups in `/mnt/user/appdata/braket-tickets/convex-backups/`, or the backup container is not running.

### Check the backup service

```bash
# Check container status
docker ps | grep convex-backup

# Check last backup timestamp
ls -lt /mnt/user/appdata/braket-tickets/convex-backups/ | head -5

# Check bind-mount ownership. The backup container writes as UID/GID 100:101.
ls -ldn /mnt/user/appdata/braket-tickets/convex-backups

# Check container logs
docker compose -f ops/docker-compose.yml logs convex-backup --tail 20
```

### Restart the backup path

```bash
# Restart the backup container
docker compose -f ops/docker-compose.yml up -d convex-backup

# Repair host bind-mount permissions if logs show EACCES writing /backups.
chown 100:101 /mnt/user/appdata/braket-tickets/convex-backups
chmod 0770 /mnt/user/appdata/braket-tickets/convex-backups

# Run an immediate manual backup
docker compose -f ops/docker-compose.yml exec convex-backup /app/scripts/convex-backup.sh
```

### Check retention

Backups older than 30 days are automatically deleted (`BACKUP_RETENTION_DAYS=30`). If you need to adjust retention, update the environment variable in `ops/docker-compose.yml`.

### Verify a backup file

```bash
# Check that a backup file is a valid zip
unzip -t /mnt/user/appdata/braket-tickets/convex-backups/convex-prod-TIMESTAMP.zip

# To fully verify, import into a test Convex project (do NOT import into production)
```

---

## Investigate Convex alerts in Axiom

A payout can fail while the function continues processing other accounts. Convex sends the [console error](../../backend/convex/lib/logger.ts) to Axiom even when the function returns successfully. Convex also sends uncaught exceptions to Sentry. Check both services when investigating a failed payment.

In **Convex > Deployment Settings > Integrations > Axiom**, select **US East 1 (AWS)**. The default endpoint returned HTTP 400 for this organization. Use a Custom events dataset and an API token with ingest access to that dataset. Keep the console and function execution topics enabled.

| Deployment                     | Axiom dataset           | Email alerts |
| ------------------------------ | ----------------------- | ------------ |
| Production `modest-impala-722` | `braket_community_prod` | Enabled      |
| Staging `bright-swordfish-194` | `braket_community_dev`  | Off          |

### Triage an alert

The threshold monitors run every 5 minutes. The ops health monitor looks back 30 minutes, the others 15. Each sends email through **Braket production alerts** when the threshold is met and when the alert clears. Repeat alerts are off. A clear notification means the count dropped below the threshold. Check the affected records before closing an incident.

| Monitor                  | Trigger                                            | First check                                                                                                                                                        |
| ------------------------ | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Convex production errors | At least one ERROR outside the ops health sweep    | Find the function and request ID. Check whether the operation completed before retrying it.                                                                        |
| Convex ops health        | At least one `[ops-health]` ERROR in 30 minutes    | Follow [Respond to an ops health alert](#respond-to-an-ops-health-alert).                                                                                          |
| Convex security warnings | At least five WARN messages containing `SECURITY:` | Compare [magic link validation](../../backend/convex/lib/magic_links/validation.ts) and [redemption](../../backend/convex/lib/magic_links/redemption.ts) failures. |
| Convex function limits   | At least one nonempty `data.system_code`           | Inspect the Convex warning and the affected function's resource usage.                                                                                             |
| Social sign-in failures  | At least one failed sign-in (disabled, see below)  | Follow [Triage failed social sign-in callbacks](./auth-incidents.md#triage-failed-social-sign-in-callbacks).                                                       |

In Axiom Query, select the alert time range. To see individual events, remove `| summarize count()` from the relevant query. Axiom stores [Convex event fields](https://docs.convex.dev/production/integrations/log-streams#console-events) under `data`. The empty fallback handles fields that have not appeared in the dataset yet.

**Convex production errors**

```apl
['braket_community_prod'] | where ['data.topic'] == "console" and column_ifexists("data.log_level", "") == "ERROR" and column_ifexists("data.message", "") !contains_cs "[ops-health]" | summarize count()
```

The ops health sweep has its own monitor. A breach that is not fixed logs every 15 minutes, which would hold this monitor open and hide new errors, because repeat alerts are off.

**Convex ops health**

```apl
['braket_community_prod'] | where ['data.topic'] == "console" and column_ifexists("data.log_level", "") == "ERROR" and column_ifexists("data.message", "") contains_cs "[ops-health]" | summarize count()
```

The 30-minute range is twice the sweep interval, so a breach that is not fixed stays open instead of clearing between runs.

**Convex security warnings**

```apl
['braket_community_prod'] | where ['data.topic'] == "console" and column_ifexists("data.log_level", "") == "WARN" and column_ifexists("data.message", "") contains_cs "SECURITY:" | summarize count()
```

**Convex function limits**

```apl
['braket_community_prod'] | where ['data.topic'] == "console" and isnotempty(column_ifexists("data.system_code", "")) | summarize count()
```

**Social sign-in failures**

This monitor is saved in Axiom but disabled. Enable it only after the `[social-sign-in]` lines reach production and the query has been checked against them.

```apl
['braket_community_prod']
| where ['data.topic'] == "console" and column_ifexists("data.message", "") contains_cs "[social-sign-in]"
| extend message = tostring(column_ifexists("data.message", ""))
| extend outcome = extract("\\[social-sign-in\\] (started|completed|failed)", 1, message), attempt = extract("attempt=([a-f0-9]+)", 1, message), browser = extract("browser=([a-f0-9]+)", 1, message), reason = extract("reason=([A-Za-z0-9_-]+)", 1, message)
| summarize started = countif(outcome == "started"), completed = countif(outcome == "completed"), failed = countif(outcome == "failed" and reason != "access_denied" and _time > ago(15m)) by attempt, browser
| extend proven = iff(isnotempty(attempt) and isnotempty(browser) and started > 0 and completed > 0, 1, 0)
| summarize failed = sum(failed), proven = sum(proven) by attempt
| where failed > 0 and proven == 0
| summarize count()
```

It skips a failed callback only when the browser that started the attempt also completed it. A failure with no `attempt` always counts.

### Check delivery

1. Confirm the integration is **Active** in Convex. In Axiom Stream, check the dataset for recent `function_execution` events from the expected deployment.
2. On staging, use **Run functions > Custom test query** to run the query below. It reads and writes no records.
3. In Axiom Query, run the production error query against `braket_community_dev` over the last 15 minutes. Remove the count and find the test message.
4. In Axiom Notifiers, open **Braket production alerts** and select **Send test**. Verify both emails arrive. This checks the email destination separately from the staging query.

```ts
export default query({
  handler: async () => {
    console.error('[ERROR][ops] Axiom staging delivery test');
    console.warn('[SECURITY:AXIOM_TEST] staging delivery test');
    return 'Test complete';
  },
});
```

[Convex log streams](https://docs.convex.dev/production/integrations/log-streams) can drop events under load. A silent monitor cannot prove that a payout succeeded.

The direct stream sends console output straight to Axiom. [Better Auth](../../backend/convex/lib/better_auth.ts) routes warnings and errors through the [shared sanitizer](../../shared/log-sanitizer.mjs) before logging them. Other libraries can still write directly to the console. Keep personal data and secrets out of log messages and exception text.

Keep Better Auth's `logger.level` unset. Version 1.7.30 defaults to `warn`, but setting it explicitly also enables a global HTTP error logger that can expose request headers. If malformed JSON or unsupported content types trigger production error alerts, run `pnpm test:convex convex/auth/better_auth_router.test.ts` to check the 400 and 415 responses.

## Restore frontend error reporting

**Symptom:** Production users reporting frontend errors but Sentry shows no matching issues.

### Check the frontend Sentry path

1. Check if Sentry SDK is initialized: open browser DevTools -> Network -> filter for `/monitor`
2. Verify `enableSentry` is `true` in the production environment config
3. Check if Sentry DSN is correct in the deployed frontend config
4. Check Sentry Dashboard → Settings → Client Keys for rate limits or disabled keys

### Match the failure to the cause

| Cause                             | Fix                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `enableSentry: false` in prod env | Check `frontend/scripts/runtime-config.ts` and the production build env vars. `enableSentry` becomes `true` when `SENTRY_DSN` is set                                                                                                                                                                                                             |
| Ad blocker blocking Sentry        | Reproduce without the ad blocker before you change code. The frontend already sends every non-blocked error because `sampleRate` is `1.0`                                                                                                                                                                                                        |
| Error dropped by a client filter  | `Sentry.init` drops messages that match [`INJECTED_SCRIPT_ERRORS`](../../frontend/src/app/core/services/sentry-ignore-errors.ts) (scripts that Brave on iOS and the Instagram in-app browser inject) or the SDK's default list in `eventFiltersIntegration` (`Script error.`, `Java object is gone`, and others). Check the message against both |
| Sentry quota exceeded             | Check Sentry billing/quota; errors are dropped when quota is hit                                                                                                                                                                                                                                                                                 |
| Monitor tunnel path broken        | Check `frontend/functions/monitor/proxy.ts`, the `/monitor` route, and the deployed Pages Function                                                                                                                                                                                                                                               |

The frontend `/monitor` tunnel strips the visitor IP headers that our proxy code controls (`cf-connecting-ip`, `cf-connecting-ipv6`, `true-client-ip`, `x-forwarded-for`, and `x-real-ip`). Cloudflare may still attach network-level client IP metadata on Worker subrequests to non-Cloudflare origins, so a strict no-forwarding guarantee requires either provider-side IP discard or a non-Worker intermediary that you control.

---

## Respond to an ops health alert

**Symptom:** the Axiom **Convex ops health** monitor emails through **Braket production alerts**. Its query matches ERROR lines that contain `[ops-health]`.

Some of the costliest failures throw no error: a webhook that never finishes, an order that never releases, a refund email that gives up. The ops health sweep checks the rows those failures leave behind. It is one cron per invariant, named `ops health sweep: <name>` ([crons.ts](../../backend/convex/crons.ts)). Every 15 minutes each cron runs `monitoring/ops_health:checkOpsInvariant` for its invariant.

When the invariant is broken, the run logs one line, `[ERROR][ops-health] invariant breach: <name>`, and returns normally. Convex streams the line to Axiom. A healthy run logs nothing.

The sweep never throws, so it sends nothing to Sentry. A thrown error would reach Sentry on every run while the breach stands, about 2,900 events a month per breach. The free Sentry plan caps errors at 5,000 a month, and other errors are dropped once the cap is reached.

To see which invariant broke, run the **Convex ops health** query in Axiom without `| summarize count()`, or search the Convex dashboard Logs page for `ops-health`. The line names the invariant and carries:

- `count`: matching rows, capped at the check's scan limit.
- `capped`: `true` when the limit was hit, so `count` is a lower bound.
- `runbook`: the runbook section that resolves it.

A failed run in the Convex dashboard's cron history (Schedules, Cron jobs) means a check itself crashed, not that it found a breach. Treat it as a bug. Thresholds live in [monitoring/\_impl/invariants.ts](../../backend/convex/monitoring/_impl/invariants.ts).

| Invariant                       | Fires when                                                                                                                                                            | Resolve with                                                                                     |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `stripe_webhook_failed`         | A `stripe_webhook_events` row reached `status = failed` in the last 30 minutes (terminal failure or the 96h reaper)                                                   | [Repair Stripe webhook processing](./payments.md#repair-stripe-webhook-processing)               |
| `stripe_webhook_stuck_pending`  | A `stripe_webhook_events` row has been `pending` with `claimedAt` more than 1 hour old                                                                                | [Repair Stripe webhook processing](./payments.md#repair-stripe-webhook-processing)               |
| `checkout_needs_review`         | Stripe could not confirm a checkout and the worker flagged the order for review                                                                                       | [Review an unconfirmed checkout](./payments.md#review-an-unconfirmed-checkout)                   |
| `order_stuck_open`              | A `ticket_orders` row is `open` more than 15 minutes past `expiresAt` (the scheduled expiry runs 2 minutes after it), excluding orders already flagged `needs_review` | [Release a stuck open order](./payments.md#release-a-stuck-open-order)                           |
| `refund_unresolved`             | A `refund_requests` row is `failed`, `queued` for over an hour, or `pending` for over three days                                                                      | [Resolve an unpaid refund](./payments.md#resolve-an-unpaid-refund)                               |
| `refund_confirmation_exhausted` | A `refundConfirmationRetries` row has `attempts >= REFUND_CONFIRMATION_MAX_ATTEMPTS`                                                                                  | [Buyer refund confirmation email](./payments.md#buyer-refund-confirmation-email)                 |
| `email_delivery_failures`       | 10 or more `emailDeliveryFailures` rows in the last hour, not counting `broadcast` and `announcement` sends                                                           | [Restore transactional email delivery](./email-delivery.md#restore-transactional-email-delivery) |

Two kinds of check:

- `stripe_webhook_failed` and `email_delivery_failures` look at a recent window, so they stop on their own once new failures stop. Failed webhook rows stay in the table for inspection, so a standing check would never clear.
- The remaining checks report standing state and log again every 15 minutes until the rows are fixed. The Axiom monitor stays open and sends no repeat email. A stuck pending webhook clears when a Stripe retry completes it or the reaper fails it (which then fires `stripe_webhook_failed` once). A stuck order clears once it is released or completed. An exhausted refund confirmation clears when a forced retry enqueues it (the row is deleted) or the row is deleted by hand or by the 30-day cleanup cron.

The sweep does not check for a paid order with no ticket. Order completion writes the order state, the tickets, and the `payment_captured` ledger row in one transaction ([lib/orders/complete.ts](../../backend/convex/lib/orders/complete.ts)), so `completed` without tickets takes a code bug. An order that Stripe charged but Convex never completed usually shows up as `stripe_webhook_stuck_pending`, `stripe_webhook_failed`, or `order_stuck_open` first.

If the browser and webhook both miss a payment, the checkout sweep checks overdue active sessions against Stripe. See [Review an unconfirmed checkout](./payments.md#review-an-unconfirmed-checkout) for sessions the worker could not resolve.

---

## Sentry feedback alerts

Payment feedback submitted through Sentry Feedback should be reviewed alongside
support channels and checkout health. The form is opened by
[`openSentryFeedback()`](../../frontend/src/app/core/services/sentry-loader.ts).
If a tester saw the feedback unavailable toast instead, first check Sentry SDK
initialization, the `/monitor` tunnel, Sentry project quota/rate limits, and
browser blockers before assuming the message reached Sentry.

## Replay QA checklist

Before increasing Sentry replay sampling or enabling triggered checkout-failure
recording, verify masking on:

- Guest checkout.
- Signed-in checkout.
- Stripe embedded checkout.
- Stripe Connect.
- Vetting submit and review.
- Ticket QR/PDF surfaces.
- Check-in scanner.
- Sentry Feedback form.
- Magic link surfaces.
- Unsubscribe and token confirmation surfaces.

---

## Find the deploy behind an error

Frontend events from deployed builds carry a Sentry `release`: the full 40-character SHA of the deployed commit. Sentry creates the release the first time an event arrives with it.

Backend (Convex) events carry no release. Convex's built-in Sentry exception reporting attaches a fixed set of tags, so it cannot carry a value that changes with each deploy. To tie a backend error to a deploy, compare the event time with the deploy run times.

How the value gets there:

- The frontend build step in `deploy.yml` and `deploy-preview.yml` exports `SENTRY_RELEASE` as `git rev-parse HEAD` of the checked-out deploy ref.
- `frontend/scripts/runtime-config.ts` puts it in `sentryRelease` for `preview` and `production` builds only, and `initializeSentry()` passes it to `Sentry.init({release})`. Local, test, and e2e builds have no release.

To find frontend events for a deploy:

1. Get the SHA: the commit the deploy run checked out, which is the head of `main` (production) or `develop` (preview) at deploy time.
2. In Sentry Issues or Discover, search `release:<sha>`.
3. Use **Resolve > In the next release** on an issue fixed by a pending deploy. Release names are not semver, so Sentry treats them as time-based and the newest release is the most recently created one.

Caveats:

- A manual `workflow_dispatch` deploy with `force_all: false` skips the frontend build when no frontend path changed. The frontend then keeps the release of the last deploy that rebuilt it, which matches the code it runs.
- With a release set, the Sentry SDK also sends a session envelope per page load through `/monitor`. These feed Sentry's Release Health views (crash-free sessions per release).
- Frontend events sent before this tagging shipped have no release.
