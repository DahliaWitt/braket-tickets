---
title: Observability
category: Runbooks
order: 10
description: Incident response runbook — observability
access: public
---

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

The three threshold monitors run every 5 minutes over the previous 15 minutes. Each sends email through **Braket production alerts** when the threshold is met and when the alert clears. Repeat alerts are off. A clear notification means the count dropped below the threshold. Check the affected records before closing an incident.

| Monitor                  | Trigger                                            | First check                                                                                                                                                        |
| ------------------------ | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Convex production errors | At least one ERROR                                 | Find the function and request ID. Check whether the operation completed before retrying it.                                                                        |
| Convex security warnings | At least five WARN messages containing `SECURITY:` | Compare [magic link validation](../../backend/convex/lib/magic_links/validation.ts) and [redemption](../../backend/convex/lib/magic_links/redemption.ts) failures. |
| Convex function limits   | At least one nonempty `data.system_code`           | Inspect the Convex warning and the affected function's resource usage.                                                                                             |

In Axiom Query, select the alert time range. To see individual events, remove `| summarize count()` from the relevant query. Axiom stores [Convex event fields](https://docs.convex.dev/production/integrations/log-streams#console-events) under `data`. The empty fallback handles fields that have not appeared in the dataset yet.

**Convex production errors**

```apl
['braket_community_prod'] | where ['data.topic'] == "console" and column_ifexists("data.log_level", "") == "ERROR" | summarize count()
```

**Convex security warnings**

```apl
['braket_community_prod'] | where ['data.topic'] == "console" and column_ifexists("data.log_level", "") == "WARN" and column_ifexists("data.message", "") contains_cs "SECURITY:" | summarize count()
```

**Convex function limits**

```apl
['braket_community_prod'] | where ['data.topic'] == "console" and isnotempty(column_ifexists("data.system_code", "")) | summarize count()
```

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
