# Payment Incidents

This runbook is for engineers or admins who investigate checkout, webhook, refund, or settlement issues in the ticketing flow. It assumes access to Convex Dashboard and Stripe Dashboard. Use it when orders stick, tickets do not issue, or payment state and ticket state drift apart. Use [Event Change Refunds](./event-change-refunds.md) for cancellation, postponement, reschedule, moved-event, or buyer refund-request operations. Use [Stripe Connect Ops](./stripe-connect-ops.md) for organizer onboarding or payouts.

This runbook uses the current Stripe-only ticketing architecture:

- inventory is enforced through `events.inventoryId -> event_inventory`
- checkout attempts live in `ticket_orders`
- payment/refund/dispute history lives in `order_financial_events`
- Stripe webhook dedupe/audit lives in `stripe_webhook_events` (claim rows with `status = pending | completed | failed`)
- frontend checkout uses Stripe Embedded Checkout backed by Checkout Sessions

Do not diagnose ticket sales incidents from ticket rows alone. Use the order plus financial-event ledger as the canonical runtime state.

Jump to:

- [Review an unconfirmed checkout](#review-an-unconfirmed-checkout)
- [Release a stuck open order](#release-a-stuck-open-order)
- [Resolve a paid order with no ticket](#resolve-a-paid-order-with-no-ticket)
- [Handle a late success after expiry](#handle-a-late-success-after-expiry)
- [Repair Stripe webhook processing](#repair-stripe-webhook-processing)
- [Resolve an unpaid refund](#resolve-an-unpaid-refund)
- [Reconcile revenue](#reconcile-revenue)
- [Pause ticket sales](#pause-ticket-sales)

## Canonical Tables

When investigating a ticketing incident, check these in order:

1. `events`
2. `event_inventory`
3. `ticket_orders`
4. `refund_requests`
5. `order_financial_events`
6. `stripe_webhook_events`
7. `tickets`

### Quick invariants

- `TICKET_LIMIT_EXCEEDED` means the buyer's active tickets plus the requested quantity exceed the event's per-person limit. Check `events.maxTicketsPerUser` and count guest tickets across sessions for the same email. If another guest checkout's hold alone puts the buyer over the limit, [`assertTicketLimit`](../../backend/convex/lib/orders/open.ts) returns `HELD_IN_OTHER_CHECKOUT` instead.
- `orders/core:beginCheckout` returns `checkout` only when it has a payable session. The selector shows the latest paid order with active tickets for this account or guest session. A new purchase includes the displayed order ID as `acknowledgedPaidOrderId`. A stale request gets `already_paid` and the purchase card updates without a second confirmation dialog.
- [Guest availability](../../backend/convex/events/_impl/availability.ts) counts only `valid` and `used` tickets for the active session. Entering the same email in another browser does not grant access to the original count or purchase card. The selector can offer more tickets than the server will accept. After `TICKET_LIMIT_EXCEEDED`, [checkout](../../frontend/src/app/features/tickets/pages/event-details/checkout-store.ts) lowers the selection by at least one for review. The server checks each new attempt. If it rejects one ticket or the active session has reached the limit, free and paid guest checkout show the event’s per-person limit and a Close checkout button.
- `pending_confirmation` means Stripe finished checkout while Braket is still checking the order. `unconfirmed` means the server could not safely replace an earlier checkout. Both keep the buyer on the original order. Check its payment status before suggesting another purchase.
- Older clients may see `EXISTING_PAID_ORDER`, `ORDER_PAYMENT_CONFIRMING` or `CHECKOUT_RECONCILIATION_REQUIRED`. Ask the buyer to refresh and check their tickets. A changed quantity, tier or price can replace a bound session only after Stripe confirms it expired.
- Purchases and new resale listings are blocked once the event has ended: at `events.endDate` when set, otherwise at midnight (platform event timezone, `America/Los_Angeles`) after `events.date`. A customer seeing "This event has already occurred" mid-event usually means the event is missing an `endDate` that crosses midnight — see `hasEventEnded` in [shared/event-time.ts](../../shared/event-time.ts) and the gates in [backend/convex/lib/orders/access.ts](../../backend/convex/lib/orders/access.ts).
- Primary remaining inventory = `events.totalTickets - event_inventory.soldCount - event_inventory.heldCount`, capped by the sum of remaining capacity across on-sale (`salesStopped !== true`) tiers when every on-sale tier has a `limit` (see `getRemainingPrimaryInventory` in [backend/convex/lib/orders/inventory.ts](../../backend/convex/lib/orders/inventory.ts))
- `ticket_orders.state = open` means the order currently holds inventory or a resale listing
- `ticket_orders.state = completed` means tickets were issued or resale completed
- `ticket_orders.state = released` means the hold is gone and the order no longer blocks inventory
- For primary orders, `event_inventory.heldCount` should equal the sum of open primary `ticket_orders.quantity` for the event, and when `event_inventory.tierCounts` is present each tier's `heldCount` should equal that tier's open primary `ticket_orders.quantity`
- Refund/dispute status is derived from `order_financial_events` and ticket state, not from mutable order summary fields

---

## Review an unconfirmed checkout

Every minute, `orders/core:sweepCheckoutSessions` queues up to 50 overdue active sessions on `stripePool`, skipping any order already queued within the last two minutes (`lastCheckoutReconcileAttemptAt`). The worker checks Stripe on the account saved on the order. It settles paid sessions and releases expired sessions. If an open session cannot be expired, it reads Stripe again before deciding.

A 403 or 404, or an inconclusive check at least ten minutes past expiry, sets `stripeCheckoutSessionState` to `needs_review`. The hold stays in place until Stripe confirms the outcome. While any such row remains, the ops health sweep logs a `checkout_needs_review` breach every 15 minutes. Axiom emails once when the monitor opens and once when it clears, with no repeats in between.

1. Compare the order's `connectedAccountId` and `stripeCheckoutSessionId` with the account and session in Stripe.
2. Check the payment and refund history before taking action. A missing session does not prove that the buyer was never charged.
3. After resolving any account or access problem, run the internal action `stripe/actions:reconcileCheckoutSession` with the `orderId` in the Convex dashboard. It can expire an open session. Check that the order now shows `closed` or `settled`.
4. If Stripe permanently returns 404 (or access cannot be restored) and you confirmed in Stripe Dashboard that no charge exists for this order, close the session and release any remaining hold with:

```bash
pnpm convex run --prod orders/core:expire '{"orderId":"<order_id>","force":true,"stripeCheckoutSessionId":"<cs_...>"}'
```

## Release a stuck open order

**Symptom:** Customer reports their reservation is still open long after checkout should have expired, or inventory appears stuck.

### Diagnosis

1. Find the order in Convex Dashboard → Data → `ticket_orders`
2. Check:
   - `state`
   - `expiresAt`
   - `releasedAt`
   - `stripeCheckoutSessionId`
3. If this is a primary order, inspect the linked `event_inventory` row and confirm `heldCount`
4. In Stripe Dashboard, inspect the Checkout Session by `stripeCheckoutSessionId`

### Compare the order to the expected state

- open order + open Checkout Session before `expiresAt`: healthy
- open order + expired Checkout Session: should be released by webhook or scheduled expiry
- open order + non-card `payment_intent.payment_failed`: should be released by webhook as `payment_failed`
- released order + expired reason: healthy cleanup path
- released order + payment_failed reason: healthy cleanup path after a non-card Stripe processing failure

Each order can have one bound Stripe Checkout Session. `beginCheckoutSessionCreation` freezes the request parameters before creation. Retries use the same Stripe idempotency key and reuse the bound session even if the theme changes.

If another session wins the race or the order closes before binding, the server withholds the unbound session's client secret and tries to expire it. If expiration fails, check that session in Stripe on the order's account before assuming it closed.

An expiry webhook marks a matching session `closed` even on a released order. Event deletion waits for `creating`, `active` and `needs_review` sessions to resolve. A legacy order with a session ID and no session state can also block deletion for up to 72 hours after `expiresAt`.

Checkout revalidates the guest token before returning a client secret for a reused Stripe session. The mocked checkout path applies the same check before returning its test secret.

### Resolution

- If Stripe shows the Checkout Session is `expired` but the order is still `open`, manually run (include `stripeCheckoutSessionId` when bound so the session state also transitions to `closed`):

```bash
pnpm convex run --prod orders/core:expire '{"orderId":"<order_id>","force":true,"stripeCheckoutSessionId":"<cs_...>"}'
```

- If this is a primary order, verify `event_inventory.heldCount` decreases after release.
- If this is a resale order, verify the listing returns to `status = "listed"` and `pendingOrderId` clears.
- If there are no open primary orders but `event_inventory.heldCount` is still positive, check for counter drift:

```bash
pnpm convex run --prod orders/core:getHeldInventoryReconciliation '{"eventId":"<event_id>"}'
```

The check is read-only. `drift` is `storedHeldCount - openPrimaryHeldCount`. Every `heldCount` change runs in the same Convex transaction as the order change that causes it, so a non-zero `drift` means a code bug. There is no repair command. Recovery is a code fix for the bug plus a one-off migration that corrects the affected `event_inventory` rows.

---

## Resolve a paid order with no ticket

**Symptom:** Customer completed payment but has no ticket in the app.

### Diagnosis

1. Find the order in `ticket_orders`
2. Check:
   - `state`
   - `stripeCheckoutSessionId`
   - `stripePaymentIntentId`
   - `stripeChargeId`
3. Inspect `order_financial_events` for:
   - `payment_captured`
   - `late_payment_after_release`
   - `payment_refunded`
4. Inspect `tickets` for rows with `orderId = <order_id>`
5. Inspect `stripe_webhook_events` for duplicate or failed processing patterns (filter by `status` — `pending` past 5 min is stale, `failed` is a poison pill the reaper surfaced)
6. In Stripe Dashboard, verify the Checkout Session `payment_status`

### Interpret the current state

- `state = completed` + tickets exist: fulfillment succeeded
- `state = completed` + no tickets: treat as a backend bug, investigate immediately
- `state = released` + `late_payment_after_release` event exists: late payment was rejected and should auto-refund
  - The reason is in the Convex logs as `Late payment for <kind> order <order_id> could not be completed`, logged under `orders` by `prepareStripeOrderSettlementHandler` in `backend/convex/orders/_impl/core_handlers.ts`. A warning is a known rejection. An error is an unexpected failure in completion: treat it as a backend bug.
- `state = open` + Stripe paid: sync/webhook likely failed to finish completion

### Resolution

- If Stripe shows `payment_status = paid` and the order is still `open`, run:

```bash
pnpm convex run --prod orders:syncCheckoutSession '{"checkoutSessionId":"<checkout_session_id>"}'
```

- If the order was already released because it expired:
  - if capacity/listing is still valid, the sync path should complete it
  - otherwise the system should append `late_payment_after_release` and auto-refund
- If the order is `completed` but tickets are missing, escalate immediately; that should not happen under the transactional completion path

---

## Handle a late success after expiry

**Symptom:** Stripe reports a paid Checkout Session after the reservation was already released.

### Apply the expected policy

- If primary inventory is still available and the event is still valid, fulfill the order
- If inventory is no longer available, the event is paused/cancelled/past, or the resale listing is no longer valid, auto-refund
- Always record the anomaly in `order_financial_events`
- Acknowledge Stripe once the event is durably recorded, except when capture
  or refund settlement is still missing Stripe BalanceTransaction data; those
  cases intentionally stay retryable so payout ledger rows are not recorded
  without `connectedAccountNetCents`.
- Never use a webhook 4xx/5xx as a business rollback mechanism

### Resolution

1. Inspect `ticket_orders.releaseReason`
2. Inspect current `event_inventory` or `resale_listings` state
3. Confirm whether the system already created:
   - `payment_captured`, or
   - `late_payment_after_release` + `payment_refunded`
4. If the order is still unresolved, run the order sync path rather than mutating rows by hand:

```bash
pnpm convex run --prod orders:syncCheckoutSession '{"checkoutSessionId":"<checkout_session_id>"}'
```

5. If an automatic refund did not occur, issue the refund in Stripe and then record the refund event through the admin/debug path

---

## Repair Stripe webhook processing

**Symptom:** Payments succeed in Stripe but orders do not transition, or webhook retries continue.

### Webhook claim lifecycle

Every Stripe delivery claims a row in `stripe_webhook_events` before any side effect runs. The row is the idempotency primitive:

- `status = pending`, `claimedAt` recent: a handler is currently processing. Concurrent redeliveries inside the 5-minute stale window (`STALE_CLAIM_THRESHOLD_MS` in `convex/stripe/_impl/webhook_claims.ts`) observe this and skip.
- `status = pending`, `claimedAt` older than 5 min: the original attempt crashed or timed out. The next Stripe retry reclaims the row, increments `attempts`, and re-runs the handler.
- `status = completed`: handler finished successfully. All future redeliveries short-circuit.
- `status = failed`: either a terminal failure finalized the row, or the reaper promoted a stale pending row after the 96h poison-pill window (`REAPER_FAILURE_TIMEOUT_MS`). Failed rows are preserved for operator inspection, never auto-retried.

Defense-in-depth: `order_financial_events` also dedups on `(orderId, kind, stripeEventId)` via `by_order_and_kind_and_stripeEventId`, so even a hypothetical claim-layer escape cannot double-book a ledger entry. Refund rows from `charge.refunded` dedup on the Stripe refund id instead, because one delivery can record several refunds.

The reaper runs every 30 minutes (`reap stale Stripe webhook claims` cron → `stripe/webhooks.reapStaleStripeWebhookClaims` → `stripe/_impl/webhook_claims.reapStaleWebhookClaims`) and promotes at most 100 stale pending rows per run (`REAPER_BATCH_SIZE`).

### Diagnosis

1. Check Stripe Dashboard → Developers → Webhooks → Recent deliveries
2. Inspect failed deliveries and confirm which event type is failing:
   - `account.updated`
   - `checkout.session.completed`
   - `checkout.session.expired`
   - `payment_intent.succeeded`
   - `payment_intent.payment_failed`
   - `charge.refunded`, `refund.updated`, `refund.failed`
   - `charge.dispute.created`
   - `charge.dispute.closed`
3. Check Convex logs for the Stripe handler (`stripe/actions:verifyAndProcessWebhook` and `stripe/_impl/webhook_dispatch`)
4. Inspect `stripe_webhook_events` by `stripeEventId` to see the claim row's current `status`, `attempts`, `failureReason`

### Resolution

```bash
# Re-sync webhook secrets to Convex after rotating in Stripe
DOPPLER_CONFIG=prd pnpm sync:env:prod
```

- Retry failed deliveries from Stripe Dashboard once the secret/config issue is fixed
- If Stripe keeps retrying the same event and the row is `pending` but never advances: handler is crashing silently. Pull Convex logs for the `stripeEventId` and investigate. A retry within 5 min will skip as `in_flight`; after 5 min the next retry reclaims and re-runs.
- New Checkout Sessions explicitly set `payment_intent_data.capture_method = automatic` to avoid Stripe's `automatic_async` balance-transaction timing gap in the capture ledger path. If logs still mention `payment_captured missing balance_transaction`, the event is likely from an older `automatic_async` session or a transient Stripe lag; keep the Stripe delivery retrying. Buyer checkout sync (`syncTicketOrderCheckoutSessionImpl`) also defers unexpected post-completion `recordPaymentCaptured` errors at error level (`checkout session sync deferred payment_captured ledger after unexpected error`) after ticket issuance. A webhook retry can record a missing capture. Use `stripe/actions:backfillPaymentCapturedNet` only to fill a missing net amount on an existing capture row.
- If a refund event fails with `Refund balance transaction is not available yet`, keep the Stripe delivery retrying. The refund itself is already recorded. The handler is waiting for Stripe's fee details so the payout ledger gets the real connected-account net.
- If the row is already `completed` but Stripe keeps delivering, Stripe has a stale retry queue — the handler is idempotent and will short-circuit, no action required.
- If the row is `failed` with `failureReason = 'stale_timeout'`, the reaper gave up after 96h. Inspect the event payload in Stripe, decide whether to replay it manually (clear the row first, then retry from Stripe) or write it off.

---

## Resolve an unpaid refund

**Symptom:** the `refund_unresolved` alert fires, the purchases panel shows **refund pending** or **refund failed**, or a buyer or seller says no money arrived.

Every refund Braket owes is a row in `refund_requests`, written before Stripe is asked to pay ([refund_requests.ts](../../backend/convex/orders/_impl/refund_requests.ts)). Paid money is then recorded in `order_financial_events`.

| `status`    | Meaning                                                                                                    | What Braket does by itself                                                      |
| ----------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `queued`    | Recorded, but Stripe's answer is not known                                                                 | Checks Stripe and tries again every 15 minutes (`orders/refund_requests:sweep`) |
| `pending`   | Stripe accepted it and has not paid it                                                                     | Rechecks every 15 minutes once it is an hour old                                |
| `succeeded` | Stripe paid it                                                                                             | Nothing. It moves to `failed` if Stripe reports a late failure                  |
| `failed`    | Stripe will not pay it. **The money is still owed**                                                        | Nothing. An operator has to act                                                 |
| `closed`    | Nothing is owed on this row: another refund replaced it, or Stripe refused it while the admin was watching | Nothing                                                                         |

While a buyer refund is `queued`, `pending` or `failed`, its tickets can't be checked in, listed for resale or refunded again. Scheduled payouts for that connected account also wait.

The alert fires for any `failed` row, a `queued` row older than an hour and a `pending` row older than three days.

### Pending refund

Stripe [holds a card refund as pending](https://docs.stripe.com/connect/charges#refunds) when the organizer's Stripe balance is too low, and [fails it after 45 days](https://docs.stripe.com/refunds#failed-refunds). Braket promises refunds within 30 days, so start on the day of the alert.

1. Note the date the refund was owed and assign one person to it.
2. Find the account in `connectedAccountId` and check its balance in Stripe.
3. Ask the organizer to add money from **Settings → Payments → Balances**, if Stripe offers it there. New ticket sales on the same account also cover it.
4. Check the refund daily. When Stripe pays it, the row moves to `succeeded` and the ticket is cancelled.
5. If the organizer can't fund it, contact Stripe support well before day 30.

**Never send the money another way while the refund is pending.** Stripe can still pay it, and the buyer would be paid twice.

### Failed refund

1. Read `failureReason` and look at the refund in Stripe. If the charge is disputed, settle the dispute first. The bank may already have returned the money.
2. Try to pay it again. Braket looks in Stripe first, so a retry whose answer was lost is recorded, not repeated.
   - Buyer refund: use **Force Refund All** on the order. It pays the failed amount again under a new key. It also refunds the rest of the order, so use the command below if other tickets must stay valid.
   - Any refund, by its request ID:

     ```bash
     pnpm convex run --prod orders/refund_requests:retryFailed '{"requestId":"<refund_requests_id>"}'
     ```

     If the row goes back to `failed` and the logs say `Less money is left on the payment than this refund needs`, some of the money was already paid back in Stripe. For a buyer refund, use **Force Refund All**, which pays only what is left. It doesn't pay resale sellers: send the seller the rest another way and run `closeFailed` below. If nothing is left, don't pay again: run `closeFailed` with a note saying so.

   - Resale seller, by listing ID:

     ```bash
     pnpm convex run --prod resale/listings:retryFailedSellerRefund '{"listingId":"<resale_listing_id>"}'
     ```

3. Expect a refusal if the refund failed at the buyer's bank. Stripe answers `A previous attempt to refund charge … to card … failed` and [won't refund that card again](https://docs.stripe.com/refunds#failed-refunds). The original row goes back to `failed`, because the money is still owed. Pay the person another way, then record it so Braket stops tracking the debt:

   ```bash
   pnpm convex run --prod orders/refund_requests:closeFailed '{"requestId":"<refund_requests_id>","note":"paid by bank transfer 2027-01-14, support case 123"}'
   ```

   This counts the money as paid back and cancels any of the refund's tickets that are still valid. Only use it once the person has the money.

4. Tell the person who was owed the money. Braket does not email them about a failed refund. If `closeFailed` cancelled a ticket, the buyer gets an email saying the cancellation itself sent no money.

A ticket whose refund failed after it was paid stays cancelled, and inventory is not changed a second time.

### Queued refund

`queued` for more than an hour means Stripe keeps failing to answer, or keeps rejecting the key or the account. Look for `Refund result unknown; it stays queued` in the logs. Fix the cause and the next sweep sends it. Do not issue the refund in Stripe by hand.

### How much a refund pays

**Refund** and **Refund Ticket** pay each ticket's share of the order total, up to what is left after other open refunds (`openAdminRefundHandler` in [refund_requests.ts](../../backend/convex/orders/_impl/refund_requests.ts)). After a resale, the resale fee stays on the seller's order once every ticket is refunded. Do not refund that remainder.

### Refunds issued in Stripe

Refund in the app whenever you can. It cancels the right ticket. Stripe's embedded payments panel no longer offers refunds to organizers.

A refund made in the Stripe Dashboard reaches the app through `charge.refunded`, `refund.updated` and `refund.failed`. None of them can be trusted alone, so `syncOrderRefundsFromStripe` in [refunds.ts](../../backend/convex/stripe/_impl/refunds.ts) reads every refund on the payment and applies what changed.

- Stripe does not say which ticket a refund is for. The app cancels one valid ticket, oldest first, for each full ticket price that the paid total covers. Checked-in tickets and tickets with an open refund are never cancelled this way.
- A refund of exactly a failed refund's amount counts as making that failed refund good.
- A resale fee that stays on the order counts as paid back for the resold ticket, once the seller has been paid. With $25 tickets and a 10% fee, a $25 refund after a resale cancels one more ticket.
- A smaller refund is recorded, but every ticket stays valid. Later refunds add to it: $10 and then $15 on $25 tickets cancels one ticket.
- The app saves its request ID as `braketRefundRequestId` on refunds it makes. Don't edit that metadata, and don't cancel those refunds in Stripe. Braket would treat the money as still owed.
- To pick up a refund the app missed, run this. It is safe to repeat:

  ```bash
  pnpm convex run --prod stripe/actions:reconcileOrderRefunds '{"orderId":"<ticket_orders_id>"}'
  ```

### Resale seller refunds

A sold listing pays its seller by refunding part of the seller's own order, from the account that took that payment. It uses the same `refund_requests` rows, with `kind: "resale_seller"` and the listing's ID. `sellerRefundState` on the listing follows the row: `pending` until Stripe pays, then `completed` or `failed`. The resale buyer's ticket stays valid either way.

### Buyer refund confirmation email

Refunds applied through `applyExternalRefundHandler` in
[orders/\_impl/core_handlers.ts](../../backend/convex/orders/_impl/core_handlers.ts)
send the buyer a confirmation. That covers admin refunds (standard,
force-all, single ticket), zero-dollar free-ticket cancellations, and
external Stripe-dashboard refunds reconciled by the `charge.refunded`
webhook. Late-invalid auto-refunds (`kind: "late_payment"`)
do not go through this handler and send no refund confirmation.

- Each Stripe refund gets one money email. Its amount is the money that refund
  newly recorded on the order's ledger (`order_financial_events`, one
  `payment_refunded` row per Stripe refund id), not a difference of Stripe's
  cumulative `amount_refunded`. It also reports the tickets that
  application cancelled. Consequences:
  - Webhooks can arrive in any order, and admin actions snapshot the
    refunded total before refunding. Every refund's money is still
    confirmed once, with its own amount.
  - Two partial refunds produce two money emails, each with the tickets that
    refund cancelled. One `charge.refunded` delivery can record several
    refunds: those already on the ledger go first, then the new ones, oldest
    first.
  - Webhook redeliveries, action retries, and an admin refund's own webhook
    echo record no new ledger row, so they send nothing unless they cancel
    tickets. This holds for as long as Stripe redelivers.
  - An application that cancels tickets without recording new money (a
    force refund whose echo landed first, or a recorded refund whose own ticket
    another refund had already cancelled) sends an extra ticket-only email.
    It uses the cancellation subject and heading described below for free
    orders, and its copy says the cancellation sent no additional money. It
    does not claim an earlier refund was confirmed, because that email may
    predate this feature or still be parked for retry.
- When tickets stay on the order, the email says how many of the buyer's
  tickets were cancelled and how many are still valid. Checked-in tickets are
  never called valid.
- The refund subject says full (not partial) once no active ticket remains on the
  order. Paid orders also count as full once the refunded total (the higher
  of Stripe's cumulative total and the ledger total) reaches the order
  amount, even if a checked-in ticket survives. The ticket test covers
  resellers, whose kept resale fee means the money never reaches the order
  amount. The body only says "Your order is now fully refunded" when the
  money really is all back, so a reseller's last-ticket refund omits it.
- Delivery uses `source: 'refund'` with a
  `sourceId: {orderId}:{refundKey}-tickets-{N}` discriminator. `refundKey`
  is the Stripe refund id, or `zero-ledger-{L}` when there is none (L is the
  ledger refunded total in cents after the application). N is the order's
  refunded-ticket count after the application. A
  same-refund application that cancels additional tickets (a force refund
  whose echo landed first) gets a distinct N and sends corrective copy.
- An `emailDedup` row keyed
  `refund-confirmation-{orderId}-{refundKey}-tickets-{N}` also
  guards against concurrent duplicates. Those rows are pruned after 24
  hours by the `cleanup stale email dedup keys` cron; the ledger is what
  prevents repeats after that.
- Email problems never block or roll back refund state:
  - A missing recipient, missing event, or render error is logged under the
    `payments` scope and the email is not sent. It is not retried, and no
    later application re-sends it, because that refund's money is already
    on the ledger.
  - An enqueue error releases the just-inserted dedup row in the same
    transaction and parks the rendered email in the
    `refundConfirmationRetries` table.
  - Delivery failures after a successful enqueue are recorded in
    `emailDeliveryFailures` with `source === 'refund'`, by the send action or
    by Resend webhooks (see [email-delivery.md](email-delivery.md)).
- Parked emails are re-sent by the `retry pending refund confirmations`
  cron ([crons.ts](../../backend/convex/crons.ts), every 15 minutes). It calls
  `orders/refund_confirmation_retries:retryPendingRefundConfirmations`,
  re-checks each row's original dedup key, and deletes each row once it
  enqueues.
- A parked row stops being retried automatically once `attempts` reaches
  `REFUND_CONFIRMATION_MAX_ATTEMPTS` in
  [lib/orders/refund_confirmation.ts](../../backend/convex/lib/orders/refund_confirmation.ts).
  The cron then logs `Refund confirmation retries exhausted; operator action
required` under the `payments` scope. To recover:
  1. Check the row's `lastError` and fix the cause.
  2. Force one retry by passing the row's `_id` as `retryId` to
     `orders/refund_confirmation_retries:retryPendingRefundConfirmations`:

     ```bash
     pnpm convex run --prod orders/refund_confirmation_retries:retryPendingRefundConfirmations '{"retryId":"<refundConfirmationRetries_id>"}'
     ```

  3. Exhausted rows keep the recipient address and rendered email. The
     `cleanup exhausted refund confirmation retries` cron (daily; it pages
     through rows 100 at a time, rescheduling itself until done) deletes rows
     whose attempts are exhausted and whose `lastFailedAt` is more than 30
     days old, so a forced retry must happen within that window.
- Money-only refunds that match an in-flight resale seller payout send no
  email.
  - In-flight payouts are `completed` listings on the order's tickets whose
    `sellerRefundState` is `pending` or `retrying`. Each Stripe refund is
    matched on its own amount against a single listing's
    `sellerRefundAmountCents`.
  - Seller proceeds are paid as a Stripe refund against the seller's
    original order. This rule keeps the seller from receiving a "refund"
    confirmation for a successful sale when the webhook races ahead of the
    resale settlement. When the settlement records the payout first, the
    webhook finds the ledger row already there and sends nothing.
  - Genuine refunds still email normally on orders whose resale payouts are
    settled (`completed`) or `failed`, and so do refunds that cancel tickets.
  - A genuine money-only refund that happens to equal an in-flight payout
    amount is also suppressed. A payout marked `failed` whose Stripe refund
    actually went through would email the seller.
- Free orders, and paid-order applications that recorded no new money, get
  cancellation framing instead of refund framing: subject
  `Your ticket(s) for {event} was/were cancelled` and heading
  `Ticket(s) cancelled`. When other tickets stay on the order, the subject
  is `{N} of your tickets for {event} was/were cancelled` and the heading
  `{N} ticket(s) cancelled`. Free orders also carry no refund vocabulary anywhere
  in the message. No money moved, so a "refund" subject would read like a
  billing error; the email's job is telling the holder their entry
  credential no longer works. Delivery still flows through the same
  `source: 'refund'` pipeline and dedup keys.

---

## Reconcile revenue

**When to use:** Monthly reconciliation or after a suspected payment incident.

### Steps

1. Export `order_financial_events` for:
   - `payment_captured`
   - `payment_refunded`
2. Group by `eventId` or `orderId`
3. Compare totals against Stripe Dashboard → Balance → Activity
4. Investigate discrepancies:
   - financial event without a corresponding Stripe object
   - Stripe charge with no `payment_captured` event
   - refund in Stripe with no `payment_refunded` event

`order_financial_events` is the ledger to reconcile against.

---

## Pause ticket sales

If you need to stop ticket sales immediately:

1. Use the admin UI to set the event ticket sales status to `paused`
2. For a full stop, set the event status to `cancelled`

Behavior:

- `paused`
  - blocks new orders
  - allows existing open orders to run until expiry
  - late-success payments after release auto-refund
- `cancelled`
  - blocks new orders and checkout starts
  - releases open primary and resale orders
  - late-success payments auto-refund

Avoid disabling Stripe secrets as an emergency stop unless the payment provider itself is the incident. Pausing or cancelling the event preserves clearer state and cleaner recovery.
