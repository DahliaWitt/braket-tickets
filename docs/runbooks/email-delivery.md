# Email Delivery Incidents

This runbook is for engineers or admins who troubleshoot outbound email from Braket Tickets. It assumes access to Convex Dashboard and the Resend dashboard. Use it when transactional email, vetting digests, or delivery reputation looks wrong.

Source of truth:

- `backend/convex/email/resend_actions.ts`
- `backend/convex/email/smtp.ts` (Ethereal preview action)
- `backend/convex/lib/email/smtp_delivery.ts` (Ethereal preview SMTP transport)
- `backend/convex/lib/email_delivery_wrapper.ts`
- `backend/convex/lib/email/reply_to.ts` (Reply-To routing)
- `backend/convex/marketing/digests.ts`
- `backend/convex/lib/email_dedup.ts`

Jump to:

- [Upgrade email deliveries from v0.1.18](#upgrade-email-deliveries-from-v0118)
- [Restore transactional email delivery](#restore-transactional-email-delivery)
- [Replies reach the wrong inbox](#replies-reach-the-wrong-inbox)
- [Restore daily vetting digests](#restore-daily-vetting-digests)
- [Verify bulk email unsubscribe compliance](#verify-bulk-email-unsubscribe-compliance)
- [Marketing announcement open and click tracking](#marketing-announcement-open-and-click-tracking)
- [Resale "ticket sold" email to sellers](#resale-ticket-sold-email-to-sellers)
- [Verify ticket purchase reminder delivery](#verify-ticket-purchase-reminder-delivery)
- [Investigate a bounce spike](#investigate-a-bounce-spike)

## Upgrade email deliveries from v0.1.18

Upgrade v0.1.18 databases through v0.1.19. For a v0.1.18 backup,
[restore into a temporary deployment](./convex-backend.md#restore-into-a-temporary-deployment-first)
running v0.1.19 and run its cleanup after the import.
Convex checks existing rows before the post-deploy runner starts. The current
schema rejects `emailDeliveries` rows with `critical`, `manual` or `fallback`,
even when the value is `false`.

1. Follow the [v0.1.19 upgrade and recovery steps](https://github.com/DahliaWitt/braket-tickets/blob/v0.1.19/docs/runbooks/email-delivery.md#upgrade-email-deliveries-from-v0118)
   on each affected deployment. If the runner skips previously completed
   work after a restore, use the cleanup reset in that guide.
2. Confirm the cleanup succeeded and all three fields are absent from every
   delivery. Check scheduled functions and logs for `email/resend_actions:send`
   and `email/smtp:sendPreview`. Wait for all v0.1.18 jobs to finish and
   resolve any argument or missing-function errors before upgrading.
3. Deploy the current release. The [post-deploy runner](../../backend/convex/migrations.ts)
   still runs the event check-in backfill. It no longer cleans email deliveries.

For rollback, v0.1.19 at `64cb47ab522845b06e727b565c6a6ac57225a9b9`
accepts both delivery formats. v0.1.18 rejects cleaned rows.

## Restore transactional email delivery

**Symptom:** Users do not receive verification, password-reset, ticket-confirmation, refund-confirmation, or vetting-notification email.

Refund confirmations use `source: 'refund'` and are deduplicated with an
`emailDedup` key of
`refund-confirmation-{orderId}-{stripeRefundId|zero-ledger-{L}}-tickets-{N}`;
see [payments.md](payments.md#buyer-refund-confirmation-email) for the
end-to-end behavior. A refund confirmation whose enqueue failed is parked
in `refundConfirmationRetries` and retried by the `retry pending refund
confirmations` cron; payments.md covers forcing a retry for rows that
exhausted their attempts.

Start with these checks:

1. Check Convex Dashboard logs for failures in `email/` functions.
2. Check the Resend dashboard for delivery failures or bounces.
3. For production, confirm that `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, `EMAIL_FROM`, and sender-domain DNS are valid.
4. For local or staging preview delivery, confirm `SMTP_HOST=smtp.ethereal.email`, `SMTP_PORT=587`, `SMTP_USER`, and `SMTP_PASS`.

The table below lists the common causes in the current system:

| Cause                                        | Fix                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Resend API key expired or rotated            | Update `RESEND_API_KEY` in Doppler for production, then run `DOPPLER_CONFIG=prd pnpm sync:env:prod`. Local/staging use Ethereal preview SMTP.                                                                                                                                                                                                                                                                                                                  |
| Local/staging preview SMTP is missing        | Set `SMTP_HOST=smtp.ethereal.email`, `SMTP_PORT=587`, `SMTP_USER`, and `SMTP_PASS`, then sync the affected non-production deployment.                                                                                                                                                                                                                                                                                                                          |
| Resend sending limit reached                 | Check the Resend quota and raise the limit if needed                                                                                                                                                                                                                                                                                                                                                                                                           |
| Email dedup guard blocked a legitimate retry | Check the `emailDedup` table for the idempotency key                                                                                                                                                                                                                                                                                                                                                                                                           |
| From address or domain is blocked            | Verify SPF, DKIM, and sender-domain status in Resend                                                                                                                                                                                                                                                                                                                                                                                                           |
| Immediate vetting-notification recipient cap | Immediate ("all" mode) vetting notifications are capped per submission by [`MAX_IMMEDIATE_NOTIFICATION_RECIPIENTS`](../../backend/convex/lib/applications/queries.ts) — see that file for the current cap value. Admins past the cap get no immediate email; Convex logs warn `Immediate vetting-notification recipients exceed cap; truncating` from the `applications` module. Affected admins still receive the daily digest if they switch to digest mode. |

### Provider dispatch contract

All outbound email flows through
[`backend/convex/lib/email_delivery_wrapper.ts`](../../backend/convex/lib/email_delivery_wrapper.ts),
which builds the exact argument object the provider actions accept
(`email/smtp:sendPreview` for Ethereal preview, `email/resend_actions:send` for
attachment, immediate, refund and auth sends; all other queued production sends
use the `@convex-dev/resend` component queue directly). Both actions share the
`providerEmailDeliveryArgs` validator in
[`backend/convex/lib/validators/email_delivery.ts`](../../backend/convex/lib/validators/email_delivery.ts),
which rejects unknown fields at runtime.

When troubleshooting, distinguish three failure shapes in the Convex logs:

- **Handler failures** (`email/resend_actions:send`, `email/smtp:sendPreview`)
  record a row in `emailDeliveryFailures` before rethrowing — check that table
  first.
- **Resend component queue failures** (sends via `resend.sendEmail`): if Resend
  rejects a batch or its retries run out, the row in `emailDeliveries` stays and
  nothing is written to `emailDeliveryFailures`. Check for `failed` rows in the
  `resend` component's `emails` table in the Convex Dashboard, and for
  `permanent_failure` in the Convex logs. Bounces and failures after Resend
  accepts the email do reach `emailDeliveryFailures`, through `/resend-webhook`.
- **Argument validation failures** (`Validator error: Unexpected field ...`)
  fail before the handler runs, so nothing is recorded in
  `emailDeliveryFailures`. These indicate a contract drift between the wrapper
  and the provider validators and are a code bug, not an ops issue.

If a legitimate email was blocked by the dedup guard:

1. Find the idempotency key in `emailDedup`.
2. Delete the row if you need to allow one more send.
3. Wait for the cleanup cron if the key is old enough to expire naturally.

The current code checks validation before it inserts the dedup key. If that ordering changes, a failed validation can burn the dedup slot and block the next legitimate send.

To verify the fix, trigger a real email flow on the same environment that is failing, then confirm both the Convex logs and the provider-side delivery record.

## Replies reach the wrong inbox

**Symptom:** A member's reply to an email lands in the platform inbox when it should have reached a community, or the other way round.

Emails sent in a community's voice set Reply-To to that community's contact email. Every other email replies to the platform address. The routing lives in [`backend/convex/lib/email/reply_to.ts`](../../backend/convex/lib/email/reply_to.ts):

| Email                                                      | Reply-To                    | Set in                                                 |
| ---------------------------------------------------------- | --------------------------- | ------------------------------------------------------ |
| Vetting approval or rejection from a community             | Community contact email     | `backend/convex/communities/_impl/applications.ts`     |
| Event broadcast, including late-buyer catch-up             | Community contact email     | `backend/convex/events/_impl/broadcasts_handlers.ts`   |
| Ticket purchase reminder                                   | Community contact email     | `backend/convex/events/_impl/reminders_handlers.ts`    |
| New-event announcement                                     | Community contact email     | `backend/convex/lib/marketing_emails/announcements.ts` |
| Everything else (auth, tickets, payouts, resale, invites…) | Platform (`EMAIL_REPLY_TO`) | Callers pass no `replyTo`                              |

The community contact email is `organizers.email`, edited by community admins as **Email** on `/community-admin/settings` and shown on event pages. The settings form checks its format, but the backend stores any value up to 254 characters, so every send checks it again. A community email gets the platform address instead when:

- the community has no email set
- the value is not one plain address with a dotted domain, such as `hello@example.org`. Display names (`Name <a@b.org>`), lists, spaces, line breaks, quoted names, IP-literal or single-label domains (`org@localhost`) and non-ASCII addresses all fall back.
- the part before `@` uses anything other than letters, digits, `.`, `_`, `+` and `-` (for example `o'brien@`), or the top-level domain is not two or more letters (for example the typo `hello@club.c`). The settings form accepts these, but Resend's address check is undocumented, and the Resend component fails every email in a batch of up to 100 when Resend rejects one, so the backend sends only addresses in this narrower set.

The fallback is silent: no error is recorded and the email still sends.

Check these items in order:

1. Confirm which email the member replied to, then find its row in the table above.
2. For a community-voiced email, read `organizers.email` for that community in the Convex Dashboard. Fix a missing or malformed value from the community's settings page. The next email uses the new value; already-sent emails keep their old Reply-To.
3. For a platform reply, confirm `EMAIL_REPLY_TO` is set on the deployment. Without it, emails carry no Reply-To and replies go to the From address.
4. To see the Reply-To an email actually carried, open the received message's raw headers: in Ethereal for local/staging, or in the recipient's mail client (ask the member to forward it as an attachment) for production.

## Restore daily vetting digests

**Symptom:** Community admins do not receive the daily digest for new vetting applications.

The digest goes to admins who still manage the community.

Check these items in order:

1. Check Convex Dashboard -> Crons -> `send daily vetting digests` for the last run and status.
2. Confirm that new `applications` rows exist for the affected organizer.
3. Confirm that `adminNotificationPreferences` contains a row for the admin. No row means notifications are off.
4. Confirm that the admin's email address is verified.

If the cron ran but did not send the digest, invoke the current export path directly:

```bash
pnpm convex run --prod marketing/digests:sendDailyDigests
```

## Verify bulk email unsubscribe compliance

**Symptom:** A community announcement or event broadcast email is missing unsubscribe affordances.

Check these items in order:

1. Open the rendered message in Ethereal or the provider preview and confirm the body contains a visible unsubscribe link.
2. Inspect the raw headers and confirm both `List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` are present.
3. For registered users, confirm the message links back to `/account#email-preferences`.
4. For guest-only inboxes, confirm the preference-management link lands on `/unsubscribe?token=...`.
5. If an opted-out inbox still received a bulk email, inspect the organizer-scoped preference row in:
   - `marketingEmailPreferences` for user-backed inboxes
   - `emailAddressMarketingPreferences` for guest-only inboxes
   - Guest→user migration (`backend/convex/lib/guest_sessions/migration.ts`)
     carries a guest-address opt-out onto the user's `marketingEmailPreferences`
     but never re-enables an existing user preference: an address row defaults to
     `optedIn: true` on first send, so migration only creates a new preference or
     propagates an unsubscribe. A user's explicit opt-out therefore survives a
     later same-email guest purchase.

Unsubscribe and tracking tokens are bearer credentials. App-owned tables store
only purpose-scoped digests for new tokens:

- `marketingUnsubscribeTokens.tokenDigest` stores newly issued unsubscribe-link
  tokens.
- `marketingEmailPreferences.unsubTokenDigest` and
  `emailAddressMarketingPreferences.unsubTokenDigest` support legacy preference
  links during the staged migration.
- `marketingEmailDeliveries.openTokenDigest` and `clickTokenDigest` back open
  and click tracking lookup.

Do not try to recover a raw unsubscribe, open, or click token from Convex. Create
or send a new email/link instead. The raw token still appears in the delivered
email URL and may be retained by the email provider or short-lived delivery
component records until their cleanup job runs.

Source of truth:

- `backend/convex/events/broadcasts.ts`
- `backend/convex/email/templates.ts`
- `backend/convex/marketing/emails.ts`

## Marketing announcement open and click tracking

**Paginated delivery and partial-failure visibility:** Scheduled announcements (`internal.marketing.emails.sendAnnouncement`) mark `eventMarketingEmails.status` as `'sending'` and dispatch bounded 100-member pages through the serialized `announcementPool` workpool (`maxParallelism: 1`). Each page runs in `internal.marketing.emails.deliverAnnouncementPage` with `internal.marketing.emails.onAnnouncementPageComplete` as its durable completion callback:

- If a page throws, only that page rolls back. `onAnnouncementPageComplete` increments `failedBatchCount`, stores a scrubbed summary in `lastFailureError`, logs an error under `[ERROR][marketing]`, and continues dispatching remaining pages so one failed page never stops later recipients.
- Per-recipient deduplication uses `marketingEmailDeliveries.by_eventMarketingEmail_and_recipient`, so no email is sent twice across pages or lanes.
- When the final page completes, `eventMarketingEmails.status` transitions to `'sent'` if `failedBatchCount === 0`, or `'partial'` if any batch failed (surfaced in `api.marketing.emails.getAnnouncementStatus` and the admin announcement card).

**Tracking behavior:** Open pixels (`/api/marketing/open`) and tracked links (`/api/marketing/click`) call `internal.marketing.emails.recordDeliveryOpen` and `internal.marketing.emails.recordDeliveryClick`. Each tracking mutation patches only that recipient's `marketingEmailDeliveries` row and increments `@convex-dev/sharded-counter` (`components.shardedCounter`, 16 shards per key). It does not read or patch `eventMarketingEmails`, reducing OCC contention when mail clients prefetch pixels concurrently after a campaign send.

Counter keys are namespaced per campaign as:

- `marketing-email:<eventMarketingEmailId>:total-open`
- `marketing-email:<eventMarketingEmailId>:unique-open`
- `marketing-email:<eventMarketingEmailId>:total-click`
- `marketing-email:<eventMarketingEmailId>:unique-click`

**Read contract and drift repair:** `api.marketing.emails.getAnnouncementStatus` reads aggregate open and click totals solely from `@convex-dev/sharded-counter` (single source of truth; the legacy count columns on `eventMarketingEmails` have been removed). If sharded counts ever drift from `marketingEmailDeliveries`, re-run `pnpm convex run --prod migrations:backfillMarketingEmailShardedStats '{"reset":true}'` (see [Convex Backend](./convex-backend.md#run-the-backfill-with-the-right-export-path)).

Source of truth:

- `backend/convex/convex.config.ts` (`shardedCounter` component registration)
- `backend/convex/lib/marketing_emails/stats_counter.ts`
- `backend/convex/lib/marketing_emails/tracking.ts`
- `backend/convex/lib/marketing_emails/announcements.ts`
- `backend/convex/marketing/emails.ts`
- `backend/convex/migrations.ts` (`backfillMarketingEmailShardedStats`)

## Event broadcast catch-up for late ticket buyers

**Behavior:** Event broadcasts (`api.events.broadcasts.send`) are also delivered
to recipients who join the audience after the send. Primary order completion,
resale settlement, and guest-list adds each schedule
`internal.events.broadcasts.deliverMissed`, which sends every broadcast the
recipient's normalized email has not yet received, oldest-first.

**Delivery ledger:** `eventBroadcastDeliveries` stores one row per
(broadcast, normalized recipient email) with `origin: 'send' | 'catchup' | 'backfill'`.
This table — not `emailDedup` (24h TTL) — is the durable record of who received
which broadcast. Rows are never cleaned up; the durable dedup is the point.

Source of truth:

- `backend/convex/events/_impl/broadcasts_handlers.ts` — send fan-out and `deliverMissedBroadcasts`
- `backend/convex/lib/orders/complete.ts`, `backend/convex/lib/resale/settlement.ts`, `backend/convex/events/_impl/guests.ts` — scheduling triggers

### Backfill after deploy

Run `migrations:backfillEventBroadcastDeliveries` promptly after the feature
deploys. It seeds `eventBroadcastDeliveries` from historical `emailDeliveries`
rows with `source === 'broadcast'` so pre-feature broadcasts are not re-sent to
existing holders the next time they buy an additional ticket.

```bash
# Dry run first (throws "DRY RUN" by design after processing one batch)
pnpm convex run --prod migrations:backfillEventBroadcastDeliveries '{"dryRun":true}'

# Real run (self-schedules until the table is fully scanned)
pnpm convex run --prod migrations:backfillEventBroadcastDeliveries
```

**Coverage window:** `emailDeliveries` rows are pruned after 30 days
(`backend/convex/email/email_delivery.ts` `cleanupOldDeliveries`), so the
backfill only covers broadcasts sent in the last 30 days. For older broadcasts,
an existing holder who buys an additional ticket may receive one duplicate of
an old broadcast — accepted residual risk (bounded, one-time).

### Troubleshooting catch-up

| Cause                                       | Fix                                                                                                                                                                                                                                                                                |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Late buyer did not receive a past broadcast | Check `eventBroadcastDeliveries` `by_event_and_email` for the normalized email. No row = catch-up never ran or was skipped; check Convex logs for `deliverMissed` warnings (missing `SITE_URL` or email credentials skip WITHOUT recording rows, so the next purchase retriggers). |
| Recipient received a broadcast twice        | Confirm the backfill migration ran after deploy; duplicates are expected only for broadcasts older than the 30-day `emailDeliveries` retention window.                                                                                                                             |

## Resale "ticket sold" email to sellers

**Behavior:** When a resale order completes, `finalizeResaleState` emails the
seller (`users.email` of `resale_listings.sellerId`) in the same mutation that
completes the listing and queues the seller refund. The delivery uses
`source: 'resale_sold'` and `sourceId` = the `resale_listings` id, so look it up
in `emailDeliveries` / `emailDeliveryFailures` by that pair.

The email goes out at the sale, not when the Stripe refund finishes:

- Refund queued (`sellerRefundState: 'pending'` on the listing): the email
  states `resale_listings.sellerRefundAmountCents`, says the refund is on its
  way to the original payment method, and says it can take several days to
  show up depending on the bank. Check the listing's `sellerRefundState`
  (`pending`, `retrying`, `failed`, `completed`) for where the refund actually
  is.
- Resale fee taken (`resale_listings.resaleFeeCents` > 0 on a paid ticket):
  the email adds a breakdown of what the seller paid, the fee with the event's
  `resaleFeePct`, and the refund. The three amounts come from the same
  settlement that sets `resaleFeeCents` and `sellerRefundAmountCents`, so they
  match the listing. `lostProcessingFeeCents` is the organizer's cost and is
  not shown. If the fee is the whole amount, the email says the fee covered it
  and makes no refund claim.
- Nothing owed on a complimentary or imported ticket: the seller still gets
  the email, with "no refund is owed" copy and no breakdown.

**Retry guard:** settlement only runs while the listing is pending and held by
the order, so it runs once per listing. As a second guard, the email claims the
`emailDedup` key `resale-sold-{listingId}` (24h TTL, pruned by the
`cleanup stale email dedup keys` cron) before it is queued.

**Failure isolation:** a failure to queue this email never fails the sale. If
rendering or queueing throws (for example `SITE_URL`, `EMAIL_FROM`, or
`RESEND_API_KEY` is missing), `queueResaleSideEffects` logs
`resale sold email: enqueue failed for listing {listingId}; settlement continues`
and the ticket transfer and seller refund go ahead. The email is not retried.

Source of truth:

- `backend/convex/lib/resale/settlement.ts` — `enqueueSellerSoldEmail`, called from `queueResaleSideEffects`
- `backend/convex/email/templates.ts` — `resaleSoldTemplate`

### Troubleshooting

| Cause                                | Fix                                                                                                                                                                                                        |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Seller got no "ticket sold" email    | Check Convex logs from the `resale` module for `resale sold email: no recipient email for seller`. That means the seller's `users` row has no email; the send is skipped and the dedup key is not claimed. |
| Sale completed, seller got no email  | Check `resale` logs for `resale sold email: enqueue failed`. The logged error names the cause, usually missing email config. Fix the config; the email for that sale is not resent.                        |
| Email sent but no `emailDedup` row   | Expected after 24h; the cleanup cron removes old keys.                                                                                                                                                     |
| Seller says the refund never arrived | The email only confirms the refund was queued. Check `sellerRefundState`, `sellerRefundLastError`, and `sellerRefundNextRetryAt` on the listing.                                                           |

## Verify ticket purchase reminder delivery

**Symptom:** Ticket purchase reminder emails are not delivering, are sent to the wrong audience, stop partway, or an admin reports being blocked from sending.

Source of truth:

- `backend/convex/events/_impl/reminders_handlers.ts`: checks before a send, the audience count, and retry
- `backend/convex/events/_impl/reminder_delivery.ts`: the page-by-page send
- `backend/convex/events/_impl/reminders.ts`: who qualifies, and email queueing
- `backend/convex/events/_impl/reminder_content.ts`: dedup key construction and validation

### Who gets one

People with an approved application to the event's community, no completed order for the event, and no opt-out (platform-wide, for that community, or for that address). There is no limit on how many. Accounts that share an address get one email. People who joined by magic link have no application, so they are not included.

The count an admin sees before sending uses the same rules as the send.

### Checks before a send

auth → validate content and images → dedup → rate limit → publish images → record the send and queue its first page

1. **Email dedup** (24h, key = `reminder:{userId}:{eventId}:{subject}`): the same admin, event and subject is blocked for 24h.
2. **Rate limit** (1 send per 15 min per admin+event): applies even with a different subject.

If nobody qualified, the send releases both when it finishes.

### How the send runs

`sendTicketPurchaseReminder` returns before anyone is emailed. `internal.events.reminders.sendTicketReminderPage` then works through the approved applications, 50 at a time and one page a second, in the serialized `announcementPool`. 5,000 members take about two minutes. The pause keeps large emails under Convex's limit on writes per second, which checkout shares.

Each page checks who still qualifies, queues their emails, and records each address in `ticketReminderDeliveries`, all in one transaction. A page that fails rolls back completely. `internal.events.reminders.onTicketReminderPageFailed` then stores the error in `lastFailureError`, logs `Ticket reminder page failed`, and moves on to the next page.

`ticketReminderSends.status`:

| Status    | Meaning                                                                                                                                                                                                          |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sending` | Pages are still going out. `recipientCount` goes up as they do.                                                                                                                                                  |
| `sent`    | Every page went through. Sends from before paging have no status and count as sent; those stopped at 500 people.                                                                                                 |
| `partial` | At least one page failed. The admin sees how many people who qualify have not had it, and a button that sends them the same email (`retryTicketPurchaseReminder`). That includes anyone approved since the send. |

A retry works through everyone again and skips addresses already in `ticketReminderDeliveries`. Do not delete those rows: they are what stops a retry from emailing someone twice.

`recipientCount` counts emails queued with the provider. Bounces and provider rejections do not change it.

### Troubleshooting

| Cause                       | Fix                                                                                                                                                                                                        |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Admin blocked by dedup      | Expected for 24h after a send with that subject. If the last send is `partial`, use its retry button instead of sending again.                                                                             |
| Admin blocked by rate limit | Wait 15 minutes, or check rate-limiter state in Convex dashboard.                                                                                                                                          |
| Zero recipients             | Verify approved applications exist for the event's organizer. Check that recipients have not all opted out via `marketingEmailPreferences`, `emailAddressMarketingPreferences` or `globalMarketingOptOut`. |
| Send is `partial`           | Read `lastFailureError` on the `ticketReminderSends` row, fix the cause, then have the admin press the retry button on the event's buyers tab.                                                             |
| Send stays on `sending`     | Check Convex logs for `Ticket reminder page failed` and `Ticket reminder stopped early`. `announcementPool` runs one job at a time, so a marketing announcement in progress slows a reminder down.         |
| Someone did not get one     | Check `ticketReminderDeliveries` by `sendId` and lowercase email. No row means they did not qualify when their page ran, or their page failed.                                                             |
| Missing unsubscribe headers | Check `ticketPurchaseReminderTemplate` in `backend/convex/email/templates.ts`; it should include `List-Unsubscribe` and `List-Unsubscribe-Post` headers.                                                   |

## Rich email bodies and inline images

**Symptom:** A broadcast or ticket-reminder send fails with a validation error, a delivered email shows a broken inline image, or `/api/images/*` returns unexpected 404s.

Source of truth:

- `backend/convex/lib/email/rich_text_validator.ts` — fail-closed structural validation of the client `bodyJson` (allowlisted nodes/marks, URL schemes, size/depth caps)
- `backend/convex/lib/email/rich_text_render.ts` — pure-JS serializer to inline-styled email HTML (no DOM/TipTap at runtime; `rich_text_render.oracle.test.ts` pins it to TipTap's reference output)
- `backend/convex/lib/images.ts` — who uploaded each image, which images sent emails use, and when an image can be deleted
- `backend/convex/lib/email/rich_text_images.ts` — finds the images in a message and builds their public URLs
- `backend/convex/http/_impl/images.ts` — the public image route handler (registered in `backend/convex/http.ts`)
- `shared/email/rich-text-schema.ts` — the node/mark/scheme allowlist shared by editor, validator, and renderer (drift-tested on both sides)

### How inline images work

1. The composer uploads to `POST /api/images` (`backend/convex/http/_impl/image_upload.ts`), which needs a signed-in user, checks the size and the file's contents, and records the uploader in `confirmedUploads`. The editor stores the **storage id** in the document — never a URL. The `url` in the response is for previews only.
2. At send time the mutation verifies every image id is a confirmed upload **owned by the sender**, renders the body once, and registers each id in `richEmailImages` — all in the same transaction as the send.
3. Emails reference images as `GET {api-site-base}/api/images/{storageId}` (the `CONVEX_SITE_URL` domain, same base as the unsubscribe routes). The route is public (email clients are unauthenticated) but serves **only** ids present in `richEmailImages`; everything else 404s. Content type is clamped to the image allowlist and served with `nosniff`.

### Invariants

- **Published images are pinned.** `releaseImage` (`backend/convex/lib/images.ts`) keeps any image that a sent email (`richEmailImages`), an event poster or a community logo still uses, so replacing an event poster/community logo that was also emailed never breaks a delivered email. The hourly `_cleanupOrphanedUploads` job (`backend/convex/storage/files.ts`) skips them too. Do not delete blobs referenced by `richEmailImages` manually; their lifecycle belongs to the (planned) email-image GC.
- **Stored `bodyJson` is the sanitized document**, not the raw client string — preview URLs and stripped attributes are never persisted.
- **Size caps:** `bodyJson` ≤ 32KB and rendered HTML ≤ 32KB (`MAX_RICH_EMAIL_BODY_JSON_BYTES` / `MAX_RICH_EMAIL_RENDERED_HTML_BYTES` in `shared/constants.ts`); extracted plain text ≤ 5000 chars. All enforced before the dedup slot burns, so a rejected send can be corrected and retried with the same subject.

### Troubleshooting

| Cause                                   | Fix                                                                                                                                                                                 |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Send rejected: "not a confirmed upload" | The body references a storage id without a `confirmedUploads` row owned by the sender. The composer must re-upload; hand-crafted `bodyJson` with foreign ids is rejected by design. |
| Send rejected: "too large to send"      | The rendered HTML exceeded the 32KB cap (usually many near-empty blocks). Shorten the body; the cap protects the per-recipient fan-out and Gmail's ~102KB clipping limit.           |
| `/api/images/{id}` 404 for a real image | Check `richEmailImages` for the id — only images published by an actual send are served. Posters, logos, and abandoned composer uploads 404 here by design (use storage URLs).      |
| Broken image in a delivered email       | Verify the blob still exists (`_storage`) and has a `richEmailImages` row. If the blob is gone, something deleted it without going through `releaseImage`.                          |
| Image renders as a download/blank       | The stored content type fell outside the jpeg/png/gif/webp allowlist and was clamped to `application/octet-stream` (polyglot defense in `getPublishedEmailImage`).                  |

## Investigate a bounce spike

**Symptom:** The Resend dashboard shows a bounce spike, or Sentry shows repeated email delivery failures.

Check the likely causes in this order:

1. Check the Resend dashboard for the bounce reason.
2. If valid addresses are bouncing, check the sender-domain DNS records.
3. If recipient servers are blocking mail, check whether `braket.gay` has landed on a block list.

For `braket.gay`, verify these records:

- **SPF:** `TXT` record allowing Resend's sending IPs
- **DKIM:** `CNAME` records per Resend's setup instructions
- **DMARC:** `TXT` record (at minimum `v=DMARC1; p=none`)

Use these checks:

```bash
dig TXT braket.gay
dig TXT _dmarc.braket.gay
```
