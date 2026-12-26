---
name: verify
description: Drive the real Braket Tickets app in a browser and look at the result. Use after changing anything a user can see or do (UI, checkout, vetting, check-in, admin, or a Convex function behind a page), before saying the change works, or when asked to verify, try, reproduce or screenshot a flow.
---

# Verify a change in the running app

Unit tests and typechecks don't show whether a flow works. Walk the changed flow as the user would, then look at the screenshots yourself.

**Stripe or payments? Go to [Payments](#payments-use-the-stripe-sandbox).** The E2E app fakes Stripe, so nothing below proves a payment change works.

For one page with no interaction, this is enough:

```bash
pnpm run screenshot:frontend -- /route --auth admin --out /absolute/path.png
```

`--auth` takes `admin`, `user` or `none`.

For anything with steps or seeded data, use a throwaway spec. It runs on the E2E fixtures, so sign-in, seeding and an isolated local backend already work.

## 1. Start the app once

Run `pnpm test:e2e:serve` in the background. It takes a minute or two from cold. It is ready when this prints `READY`:

```bash
curl -sf -o /dev/null "http://127.0.0.1:$(cat .convex-local/e2e-active/frontend-port)" && echo READY
```

Frontend edits reload by themselves. For backend edits, use the deploy command in the `run-e2e` skill. If a server is already running in this worktree, reuse it.

## 2. Drive the flow

Create `frontend/e2e/tmp-verify.e2e-spec.ts` and change the seed data, route and steps to match your change:

```typescript
import {expect, test, uniqueName} from './helpers/test-setup';
import {api} from '@convex/_generated/api';

const OUT = process.env['VERIFY_OUT'];

test('verify', async ({adminPage: page, convexHelper}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  const organizerId = await convexHelper.mutation(
    api.testing.communities.seedOrganizer,
    {name: uniqueName('Verify Org'), status: 'published'},
  );
  const title = uniqueName('Verify Event');
  const eventId = await convexHelper.mutation(api.testing.events.seedEvent, {
    organizerId,
    title,
    date: new Date(2030, 11, 15, 22).toISOString(),
    status: 'published',
    visibility: 'public',
    ticketSalesStatus: 'active',
  });

  await page.goto(`/community-admin/events/${eventId}/manage`);
  await expect(page.getByRole('heading', {name: title})).toBeVisible({
    timeout: 15000,
  });
  await page.screenshot({path: `${OUT}/1-desktop.png`, fullPage: true});

  await page.setViewportSize({width: 390, height: 844});
  await page.screenshot({path: `${OUT}/2-mobile.png`, fullPage: true});
  expect(errors).toEqual([]);
});
```

- `adminPage` is a root admin, `authedPage` a signed-in user, and Playwright's own `page` is signed out.
- Seed helpers live in `backend/convex/testing/`. Use them for setup only, and do the thing you are verifying through the page.
- Buyers are mostly on phones, so always take the 390px shot.

Run it with an output folder outside the repo:

```bash
VERIFY_OUT=/absolute/scratch/dir pnpm test:e2e:run e2e/tmp-verify.e2e-spec.ts --project=chromium
```

Each run clears seeded data first, so the spec has to seed everything it needs.

## Payments: use the Stripe sandbox

Use this for any change that touches Stripe or money: checkout, refunds, payouts, resale, Connect or webhooks. `pnpm test:e2e:serve`, `pnpm test:e2e` and `screenshot:frontend` replace the card form with a "complete mock payment" button and return made-up results from the backend. A pass there is not evidence. Load `braket-stripe-rules` too.

1. Check that the ports are free. This must print nothing:

   ```bash
   lsof -nP -iTCP:3210 -iTCP:3211 -iTCP:4200 -sTCP:LISTEN
   ```

   If it prints anything, stop and ask. `pnpm dev` would reuse the other worktree's app without a warning, deploy your backend onto it and leave you testing its frontend.

2. Run `DOPPLER_CONFIG=local pnpm dev` in the background. It is ready when `curl -sf -o /dev/null http://127.0.0.1:4200` succeeds.
3. Run `DOPPLER_CONFIG=local pnpm seed:fixture --url http://127.0.0.1:3210`. It adds one $25 event tied to the existing sandbox account and prints its `Event Path`.
4. In the background, forward webhooks. Wait for `Ready!`:

   ```bash
   doppler run --project braket-tickets --config local -- sh .agents/skills/verify/scripts/stripe-listen.sh
   ```

5. Buy a ticket with a good card, then a declined one:

   ```bash
   node .agents/skills/verify/scripts/sandbox-buy.cjs /events/<id> 4242424242424242 success /absolute/scratch/dir
   node .agents/skills/verify/scripts/sandbox-buy.cjs /events/<id> 4000000000000002 declined /absolute/scratch/dir
   ```

6. Open the screenshots. In the listener output, every event needs a `[200]`, including `checkout.session.completed` for the good card.
7. Now do the thing you changed, such as a refund, in the same app. The buy script only proves checkout.
8. Check the resulting order, ticket or refund in the app. A `[200]` only means the event was received: the app also answers 200 for orders it doesn't know, and the sandbox is shared, so some events may not be yours.

`pnpm dev` deploys the backend only when it starts. After every backend edit, deploy it yourself, or you will test the old code:

```bash
node_modules/.bin/convex deploy --admin-key "$(cat .convex-local/.admin-key)" --url http://127.0.0.1:3210
```

If you restart `pnpm dev`, restart the listener too. The restart puts the old webhook secrets back.

The listener does not forward Accounts V2 events (`/stripe/v2-events`). If your change depends on them, say they were not checked.

If you can't run the sandbox, write "not proven against Stripe" in the pull request. Don't fall back to the fake one. Stop the listener and `pnpm dev` when you finish.

## 3. Look, then try to break it

1. Open every screenshot and compare it with what the change should do. A passing spec with a wrong-looking page is a failure.
2. Take a shot before and after the action, not only the end state.
3. Try one unhappy path that fits the change: empty list, long title, sold out, double click, wrong role.
4. For a bug fix, reproduce the bug on the old code first.

## 4. Clean up and report

Delete `frontend/e2e/tmp-verify.e2e-spec.ts`. If you started the server, stop the `pnpm test:e2e:serve` process itself: `.convex-local/e2e-active/pid` is only the backend, and killing it leaves the frontend running. Turn the spec into a permanent test only if it meets "Test retention" in `AGENTS.md`.

Say what you did, what you saw, and what you did not check. Include the screenshot paths.

## When it fails for no clear reason

`Function execution timed out (maximum duration: 1s)`, or a sign-up 500 in global setup, usually means the machine is overloaded. Compare `uptime` with the core count. If load is far above it, wait and rerun instead of debugging the app.
