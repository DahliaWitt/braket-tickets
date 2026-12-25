---
name: braket-stripe-rules
description: Rules for Stripe changes in Braket Tickets. They override the official Stripe skills. Load before working on refunds, transfers, payouts, disputes, checkout, webhooks, Connect or Stripe tests, before reviewing a change that moves money, and whenever stripe-best-practices, connect-recommend or connect-required-verification-information loads.
---

# Stripe rules for Braket Tickets

These rules win wherever the official Stripe skills disagree. If a task needs an exception, stop and ask a maintainer.

## 1. Access

- Work from code, docs and recorded payloads. The production and staging Stripe accounts are off limits.
- Leave Stripe keys alone: never look for, print or copy them, whether in env files, secret stores, CLI config or shell history. If a step needs a key you were not given, stop and say so.
- The sandbox behind Doppler `local` is approved for checking payment changes. Follow "Payments" in the `verify` skill, which passes the key to commands without showing it. Use it only through the local app, `DOPPLER_CONFIG=local pnpm seed:fixture` and the scripts in that skill, and do not call the Stripe API or CLI directly. Ask a maintainer before using any other sandbox or creating one. That includes `stripe login` and `stripe sandbox create`, which the official skills suggest running freely.
- Use these skills as plain files. Do not install the Stripe plugin, sign in to or call the Stripe MCP server listed in `.mcp.json`, or run `stripe feedback`.

## 2. Move money once

The Connect samples in `connect-recommend/references/charge-patterns.md` create refunds, transfers and transfer reversals without an idempotency key, some of them inside webhook handlers. Stripe can deliver the same event more than once, so a copied sample can move the same money twice. See [stripe/ai#612](https://github.com/stripe/ai/issues/612).

For every refund, transfer and transfer reversal:

1. Write a database record of the intended movement before calling Stripe. Look it up and insert it in one Convex mutation, so each business action gets exactly one record.
2. Build the idempotency key from that record's permanent identity, such as `refund:<refund request id>` or `transfer:<order id>:<seller id>`, and store the key on the record. Two intended partial refunds are two records with two keys.
3. Send the same key and the same parameters on every retry. Timestamps, random values, attempt numbers and webhook `event.id` values do not belong in a key.
4. Save the Stripe object id and result on the record, and check the record before every call.
5. If the outcome is unknown, for example after a timeout, find out what Stripe did before sending anything new.

The database record is what stops a late retry. Stripe can [remove v1 idempotency keys once they are 24 hours old](https://docs.stripe.com/api/idempotent_requests), but it [retries live webhooks for up to three days](https://docs.stripe.com/webhooks).

## 3. Prove it against Stripe

- A hand-written mock can test our own branching. It says nothing about how Stripe behaves, so it is never evidence that a change to money movement works.
- Evidence is a run in an approved Stripe sandbox. Record the real payloads, remove keys and personal data, and reuse them as test fixtures. Name the run and the fixtures in the pull request.
- Without a sandbox run, write "not proven against Stripe" in the pull request and leave the change open.

## 4. Test the rule

- Make one money change per pull request, and prove it before starting the next.
- Have someone other than the author, or a separate agent, write the tests from the written requirement without reading the implementation.
- Run a mutation check: plant a bug in a temporary copy of the code and confirm a test fails. Report the bug and the test that caught it.
- Cover the same refund or transfer running twice, and a retry after a timeout. Each must move the money once.
- "Test retention" in the root `AGENTS.md` decides which of these tests stay in the repo.

## 5. Keep upgrades separate

The official skills recommend the latest API version and Accounts v2. Change the Stripe API version, SDK version or connected account type only when the task asks for that upgrade, and give it its own pull request.
