# Auth Incidents

This runbook is for engineers and admins who troubleshoot sign-in, password reset, verification, email-change, or provider-linking issues. It assumes access to Convex Dashboard, the frontend routes, and the active auth environment variables. Use [Social Auth Setup](./social-auth-setup.md) for Google and Discord credential setup.

Source of truth:

- `backend/convex/lib/better_auth.ts`
- `backend/convex/lib/social_sign_in_log.ts`
- `backend/convex/auth/password_crypto.ts`
- `backend/convex/auth/public.ts`
- `backend/convex/auth/sync.ts`
- `frontend/src/app/app.routes.ts`
- `frontend/src/app/core/services/auth.service.ts`
- `frontend/src/app/core/services/password.service.ts`
- `frontend/src/app/core/services/user-profile.service.ts`
- `frontend/src/app/features/auth/pages/confirm/confirm-email-change.component.ts`

Jump to:

- [Confirm the callback routes](#confirm-the-callback-routes)
- [Restore missing social buttons](#restore-missing-social-buttons)
- [Repair password reset delivery or confirmation](#repair-password-reset-delivery-or-confirmation)
- [Fix password creation or password-change failures](#fix-password-creation-or-password-change-failures)
- [Handle breached-password rejections or an HIBP outage](#handle-breached-password-rejections-or-an-hibp-outage)
- [Repair email-change requests or confirmation](#repair-email-change-requests-or-confirmation)
- [Handle blocked social sign-in](#handle-blocked-social-sign-in)
- [Triage failed social sign-in callbacks](#triage-failed-social-sign-in-callbacks)
- [Repair auth sync after sign-in](#repair-auth-sync-after-sign-in)
- [Complete social signup onboarding](#complete-social-signup-onboarding)
- [Repair verification email links](#repair-verification-email-links)
- [Fix provider linking or unlinking](#fix-provider-linking-or-unlinking)
- [Reproduce the issue locally](#reproduce-the-issue-locally)

## Confirm the callback routes

The frontend currently handles these routes:

- `/confirm/verification`
- `/confirm/verification/:token`
- `/confirm/password-reset`
- `/confirm/email-change`
- `/confirm/social-signin`
- `/confirm/social-link`
- `/confirm/social-signup-complete`
- `/verify-email`
- `/api/auth/verify-email`

If the incident involves a redirect loop or the wrong landing page, confirm these routes before you change any provider settings.

## Restore missing social buttons

Google and Discord only appear when both the client ID and client secret exist in the active backend environment.

Check the affected environment, then sync it:

```bash
# staging / development deployment
DOPPLER_CONFIG=stg pnpm sync:env:dev

# production deployment
DOPPLER_CONFIG=prd pnpm sync:env:prod
```

To confirm the staging values reached Convex:

```bash
doppler run -p braket-tickets -c stg -- pnpm convex env list | grep -E "GOOGLE|DISCORD"
```

If the secrets are present and the buttons still do not render, investigate the auth bootstrap path instead of re-creating the provider app.

## Repair password reset delivery or confirmation

`PasswordService.requestPasswordReset()` sends users to `/confirm/password-reset` after they click the reset email. The request path deliberately returns success even when the email address does not belong to an account. That prevents account enumeration.

Use this checklist:

1. Confirm that the reset email links back to `/confirm/password-reset`.
2. Switch to [Email Delivery](./email-delivery.md) if the email never arrives.
3. Do not treat a success response from `requestPasswordReset()` as proof that the account exists.
4. If the confirmation page fails, check whether the client mapped the backend error to `Password reset link has expired. Please request a new one.`

If the user reports a generic reset failure after clicking the link, inspect the Better Auth callback error before you retry or resend mail.

## Fix password creation or password-change failures

The current password operations are:

- `auth.public.setPasswordV2` (action)
- `auth.public.changePasswordV2` (action)

Use `setPasswordV2` for an authenticated account that does not already have a password. Use `changePasswordV2` for an authenticated account that must present the current password. Both run as actions because Better Auth's `emailAndPassword.password` handlers in `backend/convex/lib/better_auth.ts` call Node-runtime internal actions to hash and verify passwords (`internal.auth.password_crypto.{hashPassword,verifyPassword}`), and only an action can call another action. This keeps scrypt off the V8 workers. In a query or mutation the handlers throw `Action context required for password hashing` or `Action context required for password verification`. The legacy `auth.public.setPassword` and `auth.public.changePassword` mutations remain addressable only for stale generated clients. They fail closed with `Refresh this page before adding a password` and `Refresh this page before changing your password`, and never set, verify, or change a password. For `changePasswordV2`, the action also avoids a transactional rate-limit rollback on wrong-current-password failures.

Use this checklist:

1. Confirm that the user is authenticated before you troubleshoot either operation.
2. Confirm that the client and server both treat mismatched new passwords as a local validation error.
3. Check whether the UI mapped the backend failure to `Current password is incorrect`.
4. Check Convex logs for `changePasswordV2` or `setPasswordV2` failures. The current UI makes one password-change action call and does not replay it after an ambiguous response, because the first call may already have changed the password.

`changePasswordV2` and `setPasswordV2` charge their per-user rate limits before calling Better Auth. Failed attempts count toward each three-per-hour limit. `changePasswordV2` passes `revokeOtherSessions: true`, so a successful change signs the user out of other sessions.

When a social user adds a password, the Better Auth account trigger writes `account.password.created` with source `better_auth_account_trigger` in the same transaction as the credential. This covers both a new credential and an existing one without a password. If the audit write fails, Convex rolls back the password too. The user can retry once the audit issue is resolved.

The direct Better Auth HTTP endpoint `/api/auth/change-password` is disabled and returns 404. This is intentional: browser clients must use `auth.public.changePasswordV2`, while that server action continues to call Better Auth's `auth.api.changePassword` method internally.

## Handle breached-password rejections or an HIBP outage

New passwords on sign-up and password reset are checked against the
HaveIBeenPwned range API through the Better Auth `haveIBeenPwned` plugin,
registered in `backend/convex/lib/better_auth.ts` (`HIBP_CHECKED_PATHS`).
The check uses k-anonymity: only the first five characters of the password's
SHA-1 hash are sent to `https://api.pwnedpasswords.com/range/<prefix>`.

Scope:

- Checked: `/sign-up/email` and `/reset-password` (Better Auth HTTP routes,
  which run as Convex httpActions where outbound fetch is permitted).
- Not checked: `auth.public.changePasswordV2`, `auth.public.setPasswordV2`,
  and their rollout-only legacy `auth.public.changePassword` and
  `auth.public.setPassword` mutations. These
  operations are deliberately excluded from `HIBP_CHECKED_PATHS`; only the
  Better Auth HTTP routes listed above invoke the external breach check.
- Disabled entirely when `IS_TEST=true` (E2E and local test runs never call
  the external API) and when the `AUTH_HIBP_DISABLED` kill switch is set.
- Local dev (`pnpm dev`) runs with `IS_TEST=false`
  (`scripts/lib/ConvexBackend.ts`), so signups and `pnpm seed` (which signs
  up through the real route) DO call the live HIBP API and fail closed when
  offline. Set `AUTH_HIBP_DISABLED=true` in the `local` Doppler config to
  work offline.

Expected rejection behavior: a breached password fails with HTTP 400 and the
user sees the shared copy from `COMPROMISED_PASSWORD_MESSAGE` in
`shared/constants.ts` on the signup and reset forms. This is working as
intended — ask the user to pick a different password.

Failure mode — the plugin fails closed. If the HIBP API is down or
unreachable, sign-up and password reset fail with HTTP 500 and the message
`Failed to check password`. Symptoms: a spike of failed sign-ups and reset
confirmations while sign-in, password change, and social auth keep working.
Confirm in Convex logs by filtering for `Failed to check password` on the
auth HTTP routes.

To disable the check during an HIBP outage:

1. Set `AUTH_HIBP_DISABLED=true` in the affected Doppler config.
2. Sync it to the deployment: `pnpm sync:env:dev` for the dev deployment, or
   the production sync flow (`DOPPLER_CONFIG=prd pnpm sync:env:prod`) for
   production. `backend/scripts/sync-env.ts` lists the key. For the GitHub
   Actions path instead: set the `AUTH_HIBP_DISABLED` **variable** (not
   secret) in the matching GitHub environment — the deploy workflows map it
   from `vars.AUTH_HIBP_DISABLED` — and re-run the Deploy Backend job.
3. No code deploy is needed; the flag is read on each auth request.

To re-enable after the outage, set `AUTH_HIBP_DISABLED=false` (or any value
other than `true`) and sync again. Only the exact string `true` disables the
check (`isHibpPasswordCheckDisabled` in `backend/convex/lib/environment.ts`).

## Repair email-change requests or confirmation

`UserProfileService.requestEmailChange()` calls `auth.public.requestEmailChange` with `/confirm/email-change?flow=email-change` as the callback URL.

`requestEmailChange` allows three requests per user per hour. This is
intentionally higher than one so an operator or QA tester can request, cancel,
and retry a mistaken email-change request without waiting for the whole
rate-limit window.

The current request-time failures are:

- `Please enter a valid email address`
- `New email must be different from current email`
- `Email address already in use`
- `User account not found`

The current confirmation-page failures are:

- `Invalid email change link. Please request a new one.` when the page is opened without `ott`, without the email-change flow marker, and the authenticated user does not still have `pendingEmail` (also covers links that only carry unrecognized query params such as `?token=...`)
- `Email change link has expired. Please request a new one.`
- `You must be signed in to complete this email change.`
- `This link belongs to a different account. Sign in to the matching account and try again.`
- `Unable to find the account for this email change request.`

Use this checklist:

1. Confirm that the request path used `/confirm/email-change?flow=email-change` as the callback URL.
2. Confirm that the `users` row sets `pendingEmail` during the request.
3. Confirm that `auth.public.requestEmailChange` queued the verification email instead of returning a validation failure.
4. Check the callback query params for `flow=email-change`, `ott`, or `error` before you retry the flow. Both the step-1 confirmation redirect and a cross-domain step-2 verification redirect (when no session cookie is present on the deployment's HTTP-actions host) can arrive with `flow=email-change` and no `ott`.
5. If `flow=email-change` arrives without `ott`, the page waits for auth state to resolve: unauthenticated visitors see neutral pending guidance for both steps, authenticated users with `pendingEmail` set see the "Almost Done" new-inbox prompt, and authenticated users whose `pendingEmail` is already cleared are sent to `/account` without claiming success from the query marker alone.
6. If the callback succeeds but the UI stays in the pending state, inspect the authenticated user payload and confirm whether `pendingEmail` still remains on the user.

Switch to [Email Delivery](./email-delivery.md) if the change-email message never arrives.

## Handle blocked social sign-in

`auth.public.syncCurrentUser` can return `status: "blocked"` for exactly two reasons:

- `provider_email_missing`
- `provider_email_unverified`

The frontend maps those reasons to these user-facing outcomes:

- missing email: sign in with the existing account first, then link the provider from account settings
- unverified email: verify the provider email first, or sign in with the existing account and link the provider manually

This state is not a generic outage. The provider did not supply a usable verified email, and `backend/convex/auth/sync.ts` refuses to create or link the app user without one.

## Triage failed social sign-in callbacks

Better Auth stores each OAuth `state` as a row in its `verification` table. The `crossDomain` plugin from `@convex-dev/better-auth` forces this database strategy and skips the state cookie check, so browser cookie policy (in-app browsers, third-party cookie blocking) plays no part. The row lasts 10 minutes and is deleted by the first callback that uses it.

Every Google or Discord sign-in and account link logs its start and outcome at INFO ([social_sign_in_log.ts](../../backend/convex/lib/social_sign_in_log.ts)):

```text
[social-sign-in] started attempt=94545b3c browser=e7b913a7
[social-sign-in] completed attempt=94545b3c browser=e7b913a7
[social-sign-in] failed attempt=94545b3c browser=f0c03083 reason=state_mismatch
```

- `attempt` is a hash of the OAuth `state` and `browser` a hash of the user agent. Two people on the same browser version share a `browser` value. An ID that cannot be determined is left out.
- `completed` means the browser redeemed its one-time token (`POST /api/auth/cross-domain/one-time-token/verify`), or that the callback saved a linked account. A sign-in callback that worked logs nothing itself, so `started` with no outcome means the person left at the provider, or their browser never redeemed the token.
- `reason` is the `error` code from the redirect. `access_denied` normally means the person pressed Cancel. `http_500` means the callback crashed before it could redirect; look for an ERROR line with the same request ID. `unrecognized_error` replaces a provider value that does not look like a code, and `missing_one_time_token` means the callback redirected without a token or an error.
- `could not record an outcome` (WARN) means only the logging failed. The sign-in was not affected.

To judge a failure, search for its `attempt`. If the same `browser` has both `started` and `completed`, that person got in and something reopened the used callback URL. Otherwise treat it as a real failure.

Other log lines on `GET /api/auth/callback/google` or `/api/auth/callback/discord`:

- `Failed to parse state` with `State mismatch: verification not found`: the callback carried a `state` whose row was already gone. Either the same callback URL loaded twice (refresh, back button, a prefetch, or an in-app browser reopening the link), or the person took more than 10 minutes at the provider and the expired row was swept. Search the `[social-sign-in]` lines for the attempt to see whether the person got in.
- `No session found`: logged by the `crossDomain` plugin after any `/callback` or `/magic-link/verify` request that does not create a new session. That covers every successful account link and every failed callback. Match it to other errors by request ID; on its own it is not actionable.

Every failed social sign-in callback redirects to `/confirm/social-signin?error=<code>` (`onAPIError.errorURL` in `backend/convex/lib/better_auth.ts`). That page shows "Sign-in could not be completed. Please try again." with a link back to `/login`, and signing in again starts a fresh `state`. Account linking passes its own `errorCallbackURL` (`backend/convex/auth/_impl/public.ts`), so a link failure with a readable `state` returns to `/confirm/social-link` instead. A link callback whose `state` row is gone also lands on `/confirm/social-signin`: without the row, Better Auth cannot tell which flow the callback belonged to.

If many people hit `state_mismatch` at once, check that `/api/auth/sign-in/social` is not failing to write `verification` rows (`Unable to create verification`) before suspecting the providers.

## Repair auth sync after sign-in

If password sign-in or email verification succeeds but the page says "Too many attempts", check the next `/api/auth/get-session` response for HTTP 429. A network failure or HTTP 5xx there shows the same service interruption message as a failed password reset or verification email request.

OAuth and email verification wait up to 15 seconds (`AUTH_SETTLE_TIMEOUT_MS`) for Convex to accept the token. Only then does the retry schedule for `syncCurrentUser` start. If confirmation times out, the callback fails without sending the mutation. Missing-user repair also waits for confirmation because `users.profile.current` returns `null` when Convex has no identity.

If sign-in succeeds but `authSyncFailed` becomes true:

1. Check Convex logs for auth-sync failures.
2. Look for verified-email failures such as:
   - `Auth sync blocked: verified identity email is required`
   - `Auth sync blocked: unverified identity email cannot create or link users`
3. Check for collisions in the `users` table on normalized email or Better Auth user ID.

While `authSyncFailed` is true and no app `users` profile is loaded, protected routes fail closed to `/`. That redirect is expected; repair the sync problem before troubleshooting account, tickets, dashboard, or vetting pages.

`backend/convex/auth/sync.ts` can link an existing app user by normalized email. `backend/convex/auth/sync.ts` throws if another user already owns that normalized email. Treat that case as a data-repair problem, not as a provider outage.

## Recover a tab that lost Convex auth

Convex JWTs from `@convex-dev/better-auth` last 15 minutes, and the Convex client refetches them shortly before expiry. If `AuthService.fetchAccessToken` returns no token, the Convex client clears its auth. That happens when the token request fails, for example when the device wakes from sleep before its network is back. convex-angular does not call `setAuth` again until `reauthVersion` changes. `AuthService` restores auth itself (`frontend/src/app/core/services/auth.service.ts`):

- After a token fetch returns no token for a live session, it re-checks the Better Auth session after 2, 10 and 30 seconds (`CONVEX_AUTH_RECOVERY_DELAYS_MS` in `auth.service.helpers.ts`), then stops. Each check has a 15-second deadline. A timeout uses the next scheduled retry.
- While Convex auth is unconfirmed, it also re-checks when the tab becomes visible or the browser comes back online, at most once every 5 seconds (`CONVEX_AUTH_RESUME_MIN_INTERVAL_MS`).
- Each check compares the Better Auth user and session IDs with the local session. If the user changed on a protected page, the tab closes the old editor and returns through login and the route guards with the new profile. A session change for the same user keeps the editor open. If both match and Convex already accepted a token during the check, the tab keeps that connection.
- If the session expired, the tab clears local authentication. Once navigation settles, only routes marked `requiresAuth` in [app.routes.ts](../../frontend/src/app/app.routes.ts) redirect to `/login`. Public pages such as `/invite/:token` keep their URL and sign-in options. Unsaved admin edits cannot block the redirect from a protected route.

Expected in Sentry: at most one burst of `UNAUTHENTICATED` from queries still subscribed at the moment Convex drops auth. A repeating `auth/public:syncCurrentUser` `UNAUTHENTICATED` burst (one call per retry, spaced 100 ms to 4 s apart) means a client is calling the mutation without a confirmed token, which this flow should prevent. Check whether the client runs a build from before this change.

If community admin shows a session error, choose **Try again** to keep drafts in memory. `/admin-invite/:token` also has a **Try Again** button. On other pages, switch away from the tab and back to trigger a new check. Then check that the Better Auth endpoints (`*.convex.site`) are reachable and that `/api/auth/convex/token` returns a token.

## Understand optimistic route activation (expected behaviors)

The frontend admits navigations optimistically from the persisted crossDomain credential in localStorage (`braket-tickets_cookie` / `braket-tickets_session_data`) before the Better Auth session settles. See `frontend/src/app/core/guards/auth.guards.ts` and `AuthService.scheduleOptimisticReconciliation` in `frontend/src/app/core/services/auth.service.ts`. Expected symptoms that are NOT bugs:

- A user whose session was revoked server-side (password change elsewhere, admin revocation) briefly sees the dashboard skeleton, then a "session expired. please log in again." toast and a redirect. This is the reconciliation path working as designed.
- A user with an expired stored credential goes straight to the landing page with no network wait — the guard treats a provably-expired credential as logged out. Sessions last 60 days, sliding daily on use (`session` config in `backend/convex/lib/better_auth.ts`), so this is only expected for users away longer than that.
- If the profile requires signup completion, the tab waits for navigation to finish and redirects protected pages to `/confirm/social-signup-complete` with the requested URL.
- In E2E/cookie mode the crossDomain plugin is disabled, so none of the optimistic behavior applies; guards always await the settled session.

If users report being stuck on a skeleton dashboard indefinitely, that means auth never settled — check Better Auth endpoint reachability on the deployment's HTTP-actions host (see [Convex Deployments](./index.md#convex-deployments)) rather than the guards.

## Complete social signup onboarding

After a successful sync, the backend can still require a signup-completion step. When that happens:

- the frontend redirects to `/confirm/social-signup-complete`
- the completion mutation is `auth.public.completeSocialSignupOnboarding`
- completion clears `socialSignupCompletionRequired`
- completion also sets `termsAcceptedAt` if the field is missing

The gate is enforced server-side, not just by the frontend redirect:

- auth sync (`backend/convex/auth/_impl/sync.ts`) only clears
  `socialSignupCompletionRequired` for an existing user when `termsAcceptedAt`
  is already set. A credential account appearing on the Better Auth side (for
  example through a password reset) no longer ends the gate on its own.
- `auth.public.setPasswordV2` refuses with `AUTH_SET_PASSWORD_FAILED` while
  `socialSignupCompletionRequired` is `true`, so a direct API call cannot
  create a credential account to skip terms acceptance.

If a user returns to the completion screen repeatedly:

1. Check the `users` row for `socialSignupCompletionRequired`.
2. Check whether `termsAcceptedAt` is still missing.
3. Confirm that `completeSocialSignupOnboarding` succeeds from the client.

## Repair verification email links

`backend/convex/lib/better_auth.ts` installs the `verify-email-ott` plugin. That plugin adds a one-time token to verification redirects. The frontend then handles `/verify-email` and `/api/auth/verify-email`.

Use this checklist:

1. Confirm that the verification link lands on one of the supported routes in [Confirm the callback routes](#confirm-the-callback-routes).
2. Confirm that the link carries the expected one-time token when the flow requires it.
3. Confirm that `BETTER_AUTH_SECRET`, `AUTH_BASE_URL`, and `CONVEX_SITE_URL` are correct in the target environment.
4. Switch to [Email Delivery](./email-delivery.md) if the verification email itself never arrives.

## Fix provider linking or unlinking

The current mutations are:

- `auth.public.linkSocialAccount`
- `auth.public.unlinkSocialAccount`

The frontend returns to `/confirm/social-link` after the provider flow. Unlike
`/confirm/social-signin`, this redirect carries **no `ott` parameter**: Better
Auth's OAuth callback only creates a session (which the crossDomain plugin
converts into an OTT) for sign-in flows, never for link flows. The page
confirms the link with the user's existing session by reading
`users.profile.getConnectedAccounts` — an `ott` on this route is neither
expected nor required. If linking or unlinking fails:

1. Confirm that the user can still authenticate with the primary account.
2. Confirm that the provider returns to `/confirm/social-link`.
3. Check the mapped Convex error before you retry.
4. Check Account Settings before assuming the link failed: the backend links
   the account during the provider callback, before the browser returns to
   the frontend, so a confirmation-page error can be a false negative while
   the `account.provider.linked` audit row already exists.

Unlinking records the audit action `account.provider.unlinked`. Better Auth 1.7 enforces session freshness (`SESSION_NOT_FRESH`, default 24-hour `freshAge` from `session.createdAt`, which sliding refreshes do not reset) on `unlinkAccount`; sessions older than 24 hours receive `Please sign in again before removing this login method.` and must sign out and back in before disconnecting a provider. If the UI reports success but the audit trail never appears, investigate the audit path as a second problem.

If a user reports landing on the site root (or the default `/confirm/*` path) instead of their expected page after linking or verification, the requested `callbackURL` resolved to an origin outside the frontend allowlist and was replaced with the safe fallback. This is by design: `sanitizeFrontendCallbackUrl` in `backend/convex/lib/better_auth.ts` only permits same-origin/relative paths (plus trusted local-dev origins) and rejects protocol-relative, absolute-external, and backslash-obfuscated values (e.g. `/\evil.com`) to prevent open redirects. In production only `SITE_URL` is trusted, so any localhost/other-origin callbackURL falls back — not a bug.

## Reproduce the issue locally

Start the local app:

```bash
pnpm dev
```

Then verify the affected flow:

1. Confirm that the provider button appears.
2. Confirm that sign-in reaches `/confirm/social-signin`.
3. Confirm that password reset links land on `/confirm/password-reset`.
4. Confirm that email-change links land on `/confirm/email-change`.
5. Confirm that verification links land on `/confirm/verification`.
6. Confirm that account linking returns to `/confirm/social-link`.
