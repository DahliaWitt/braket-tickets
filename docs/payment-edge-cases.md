# Payment Edge Cases

This reference documents the payment and ticketing edge cases that shape checkout, reservation expiry, webhook settlement, refunds, and disputes:

- inventory is held in `event_inventory`
- purchase attempts live in `ticket_orders`
- Stripe Embedded Checkout uses Checkout Sessions
- Stripe webhooks and landing-page sync both feed the same idempotent order completion path
- `order_financial_events` is the audit ledger

## 1. Checkout Session Expires Before Completion

### Runtime Behavior

- `ticket_orders.expiresAt` is set to 30 minutes from order creation
- The server extends the hold if needed to meet Stripe's minimum session lifetime and uses that expiry for both.
- unbound orders release at `expiresAt + 2 minutes`. A minute-by-minute sweep checks overdue active sessions with Stripe before releasing the hold. A 403 or 404 triggers [operator review](./runbooks/payments.md#review-an-unconfirmed-checkout). Other inconclusive checks keep the hold and retry until ten minutes past expiry, then trigger review.
- `checkout.session.expired` should release the order early if Stripe reports expiry first

### Expected Result

These releases apply only to unbound orders or confirmed unpaid expirations. A paid session goes through settlement.

| Order Kind | Post-expiry result                                                        |
| ---------- | ------------------------------------------------------------------------- |
| primary    | `ticket_orders.state = released`, `event_inventory.heldCount` decremented |
| resale     | `ticket_orders.state = released`, listing returned to `status = "listed"` |

### Risk

The scheduled release or webhook can be delayed, temporarily leaving the order open and inventory/listing held longer than intended.

### Mitigation

- inline cleanup releases expired unbound orders. A bound order needs confirmation from Stripe before another checkout can replace it.
- scheduled release is idempotent
- Stripe expiry webhook and local expiry scheduler both converge on the same release path

## 2. Buyer Refreshes or Closes the Browser Mid-Checkout

### Runtime Behavior

- the order remains `open`
- inventory or resale listing remains reserved until expiry
- embedded Checkout can be resumed using the existing Checkout Session bound to the order
- landing-page sync and Stripe webhooks can both complete the order if payment succeeded

### Expected Result

| Browser Event                  | Stripe paid? | Final state                           |
| ------------------------------ | ------------ | ------------------------------------- |
| user closes before paying      | No           | order expires and releases            |
| user closes after paying       | Yes          | webhook or sync completes order       |
| user refreshes during checkout | Maybe        | existing session reused if still open |

### Mitigation

- `orders.startCheckout` reuses the bound open Checkout Session
- `orders.syncCheckoutSession` lets the success page reconcile immediately
- webhooks remain authoritative if the buyer never returns

## 3. Double-Click or Concurrent Checkout Starts

### Runtime Behavior

- `orders.open` is rate-limited
- `orders.open`, `orders.openForGuest`, and `orders.openResale` require `acknowledgedPaidOrderId` to match the caller's newest completed paid order with active tickets on the event; stale retries or concurrent tabs that do not acknowledge a newly completed order fail with `EXISTING_PAID_ORDER` instead of creating a second charge
- `orders.startCheckout` throws `ORDER_PAYMENT_CONFIRMING` when a reused open order's bound Stripe Checkout Session is already `complete`, routing the sidebar into post-payment confirmation instead of a retry prompt
- post-payment confirmation enters `checking` immediately, runs serialized `orders.syncCheckoutSession` backoff retries alongside a reactive `orders.getCheckoutStatus` subscription, and falls back to `unconfirmed` (with `CHECK PAYMENT STATUS`, never `TRY AGAIN`) if confirmation is still pending
- same-owner equivalent open orders are reused
- same-owner changed quantity/tier supersedes the previous open order atomically
- `orders.startCheckout` freezes Stripe Checkout Session request parameters transactionally (`beginCheckoutSessionCreation`) before calling Stripe so concurrent requests share one Stripe idempotency key, always reuses an open bound session regardless of theme (one Stripe session per order), attempts to expire unbound sessions that lost a race or belong to closed orders (logging on failure without blocking the caller), and tracks durable `stripeCheckoutSessionState` (`creating | active | closed | settled | needs_review`) independently of inventory hold state (`state`)
- `checkout.session.completed` validates that the session matches the order's bound `stripeCheckoutSessionId` (`session_mismatch` if different), and `order_financial_events` refuses to overwrite an already-recorded `stripePaymentIntentId` or `stripeChargeId` with a different value
- event deletion is blocked while any order for the event has an unresolved Stripe Checkout Session so late webhooks always find the order row

### Expected Result

| Race                                   | Result                                                   |
| -------------------------------------- | -------------------------------------------------------- |
| two buyers want last ticket            | one order succeeds, one fails after OCC retry            |
| same buyer opens identical order twice | existing order reused                                    |
| same buyer changes quantity/tier       | old order released as `superseded`, new order created    |
| same order starts Checkout twice       | one Stripe session survives, both callers converge on it |

## 4. Late Success After Local Expiry

### Runtime Behavior

This happens when Stripe reports a successful payment after the local order was already released for `expired`.

### Policy

- fulfill if the order was released for `expired` and the business constraints are still valid
- otherwise auto-refund

### Prerequisite gate

Before any settlement logic runs, the webhook handler verifies `session.payment_status === 'paid'`. If payment is not confirmed, the handler logs a warning and exits without attempting fulfillment. This gate is enforced in `backend/convex/stripe/actions.ts` before calling `settlePaidOrderFromStripe`.

### Primary fulfill conditions

- event still exists
- event is not cancelled
- event date has not passed
- ticket sales are not paused
- `event_inventory` still has enough remaining capacity

### Resale fulfill conditions

- event is still fulfillable (`assertEventStillFulfillable` in `backend/convex/lib/orders/access.ts`)
- listing is still valid for this exact order
- seller ticket is still transferable

The sold-out requirement is checked only when the resale order opens (`openResaleOrderState` in `backend/convex/lib/orders/open.ts`). Settlement does not re-check it, so a primary hold that expires while the resale buyer is paying does not block delivery or trigger a refund.

Late settlement checks the buyer limit again, including free tickets and replacement holds. A late payment on an expired order, primary or resale, completes in a nested mutation (`internal.orders.core.completeReleasedOrder`). If completion throws at any step, that sub-transaction rolls back and the refund path runs with none of its writes:

- resale: no buyer ticket, the seller keeps a `valid` ticket, no seller refund is queued, and the listing is left as it was before the attempt. A listing that was `listed` stays `listed`. A listing already `pending` (for another buyer, or left on this order by an earlier failure) stays `pending`.
- primary: no ticket is issued and `soldCount` is unchanged.

A released order of either kind whose release reason is anything other than `expired` (for example `late_invalid`) never completes, even if its payment webhook is redelivered.

### Fallback

If those conditions fail:

- append `late_payment_after_release`
- trigger refund
- log the cause under `orders`: a warning for a known rejection (an app error such as an unavailable listing), an error for any other failure in completion. No admin notification is sent.
- do not fulfill

## 5. Webhook Delay or Duplicate Delivery

### Runtime Behavior

- Stripe can redeliver the same webhook event
- `stripe_webhook_events` (claim-row FSM) records processed event IDs with
  `pending | completed | failed` status; duplicate deliveries short-circuit
  with a `skip` disposition before the handler runs
- order completion/release transitions remain idempotent as a defense in depth

### Expected Result

| Event pattern                            | Result                                     |
| ---------------------------------------- | ------------------------------------------ |
| duplicate `checkout.session.completed`   | first completes, later deliveries no-op    |
| duplicate `checkout.session.expired`     | first release wins, later deliveries no-op |
| sync endpoint completes before webhook   | later webhook no-ops                       |
| webhook arrives before landing-page sync | sync sees already-completed order          |

## 6. Refund and Dispute Edge Cases

### Refund source of truth

- entitlement state: `tickets.status`
- money ledger: `order_financial_events`

### Important rules

- primary refunds decrement `event_inventory.soldCount` only for tickets transitioning from `valid` or `used` to `refunded`
- resale refunds do not change primary sold/held counters
- disputes append financial events but do not change inventory unless ticket entitlement is explicitly revoked

### Operational risk

The main risk is drift between ticket entitlement state and recorded money events if an operator partially repairs one without the other.

### Mitigation

- follow the runbook in `docs/runbooks/payments.md`
- never mutate ticketing rows manually without also recording the corresponding financial event

## Regression Coverage Targets

1. E2E test: complete embedded Checkout end-to-end without leaving the site
2. E2E test: let an order expire, then verify same-owner retry opens a fresh order
3. Integration test: duplicate and out-of-order Stripe webhook delivery
4. Integration test: late-success fulfill vs refund branching
5. Load/concurrency test: two buyers racing for the last ticket
