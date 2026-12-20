---
title: Convex Custom Domains
category: Runbooks
order: 17
description: Planned maintenance runbook — moving a Convex deployment onto its custom domains, and rolling back
access: public
---

# Convex Custom Domains

This runbook is for engineers who move a Convex deployment from its default `convex.cloud` and `convex.site` hosts onto the `community.braket.gay` custom domains. It assumes access to the Convex dashboard, the `braket.gay` Cloudflare zone, the GitHub environment secrets, and the Google and Discord OAuth consoles. Custom domains require the Convex Pro plan.

It covers the hostname map, the cutover order, verification, and rollback. It does not cover routing the custom domains through your own Cloudflare proxy for WAF rules; see `node_modules/convex/docs/production/abuse-protection.mdx` for that setup.

## Hostname map

Each deployment has two hosts. The Convex API host carries the WebSocket, function calls, and file storage URLs. The HTTP-actions host carries Better Auth, OAuth callbacks, webhooks, the public API, and email links.

| Environment | Convex API (default)                | Convex API (custom)             | HTTP actions (default)             | HTTP actions (custom)          |
| ----------- | ----------------------------------- | ------------------------------- | ---------------------------------- | ------------------------------ |
| Production  | `modest-impala-722.convex.cloud`    | `data.community.braket.gay`     | `modest-impala-722.convex.site`    | `api.community.braket.gay`     |
| Staging     | `bright-swordfish-194.convex.cloud` | `data.dev.community.braket.gay` | `bright-swordfish-194.convex.site` | `api.dev.community.braket.gay` |

The default hosts keep serving traffic after a cutover. Convex only stops serving them if you ask Convex support to disable them.

## Code that reads these hostnames

The custom hostnames live in `shared/convex-custom-domains.ts`. Change a hostname there and deploy it before you point a dashboard override at the new name. The files in this table depend on the hostnames.

| File                                              | What depends on the hostname                                                                                                                                                                                           |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backend/convex/lib/environment.ts`               | Production and staging detection reads the `CONVEX_CLOUD_URL` hostname. An unlisted production hostname switches email to Ethereal and removes the `IS_TEST` block.                                                    |
| `backend/convex/lib/auth_issuers.ts`              | `backend/convex/auth.config.ts` accepts tokens from both the default and the custom HTTP-actions host. An unlisted hostname drops the second issuer, and changing the `CONVEX_SITE_URL` override then signs users out. |
| `frontend/scripts/runtime-config.ts`              | The build derives the `api.` host from the `data.` host. The build refuses to point a non-production build at the production custom domain.                                                                            |
| `frontend/public/_headers`                        | The CSP `connect-src` and `img-src` directives allow `*.community.braket.gay`.                                                                                                                                         |
| `frontend/src/app/core/services/sentry-loader.ts` | Sentry adds trace headers to requests for the `data.` hosts.                                                                                                                                                           |
| `backend/scripts/seed-session.ts`                 | Remote seeding only accepts a `<name>.convex.cloud` URL. Keep `CONVEX_URL` in Doppler on the default host.                                                                                                             |
| `frontend/wrangler.toml`                          | The link-preview Pages Function still calls the default `convex.site` host. That call is server-to-server and needs no cutover.                                                                                        |

The staging deployment has `IS_TEST` set as a regular variable. If its custom hostname were missing from `shared/convex-custom-domains.ts`, staging would stop looking like staging and `IS_TEST=true` would turn on mock payments there.

## Cut over one environment

Cut over staging first, verify it, then repeat the same steps for production with the production hostnames. Run the production cutover in a low-traffic window.

Before you start, confirm the code in [Code that reads these hostnames](#code-that-reads-these-hostnames) is deployed to the environment. For production, that means the change has reached `main` and the production deploy has run. Do not merge to the deploying branch during the cutover: the preview workflow cancels an in-progress run when a new one starts.

1. Add both custom domains in the Convex dashboard under **Deployment Settings**. Register the `data.` host for the Convex API and the `api.` host for HTTP actions.
2. Create the DNS records the dashboard shows in the `braket.gay` Cloudflare zone. Each domain needs a `CNAME` to `convex.domains` and a `TXT` record at `_convex_domains.<domain>`. Set the `CNAME` to DNS only (grey cloud).
3. Wait for the green checkmark on both domains, then confirm each host serves the right surface. The first request can take up to a minute while Convex issues the certificate. The `data.` host answers `This Convex deployment is running`, and the `api.` host returns the health check and the token signing keys.

   ```bash
   curl -sf https://data.dev.community.braket.gay/
   curl -sf https://api.dev.community.braket.gay/api/health
   curl -sf https://api.dev.community.braket.gay/api/auth/convex/jwks
   ```

4. Add the custom-domain callback URLs to the Google and Discord OAuth clients. Keep the existing `convex.site` callbacks so rollback works. See [Social Auth Setup](./social-auth-setup.md) for the URL list and the Google authorized-domain requirement.
5. Set the `CONVEX_URL` secret in the matching GitHub environment to the custom Convex API URL. The staging environment is `development` and the production environment is `production`.

   ```bash
   gh secret set CONVEX_URL --env development --body 'https://data.dev.community.braket.gay'
   ```

6. Set both overrides in the Convex dashboard under **Deployment Settings → Override Environment Variables**. Set `CONVEX_CLOUD_URL` to the `data.` URL and `CONVEX_SITE_URL` to the `api.` URL. Enter each value as `https://<host>` with no trailing slash: Better Auth uses `CONVEX_SITE_URL` verbatim as the token issuer and as the prefix of every auth path.
7. Confirm both values on the deployment's **Settings** page in the Convex dashboard. The overrides are not regular variables, so `convex env list` does not show them.
8. Start the deploy workflow manually with `force_all` enabled, right after step 7. Use **Deploy Preview (develop)** for staging and **Deploy to Production** for production. The workflow deploys the backend and then the frontend, which picks up the new `CONVEX_URL`.

### Why the cutover does not sign users out

The Better Auth plugin signs each Convex access token (a 15-minute JWT) with the runtime value of `CONVEX_SITE_URL` as its issuer, so new tokens carry the custom host as soon as step 6 saves. Convex reads `backend/convex/auth.config.ts` only during `convex deploy`. That file accepts both the default and the custom HTTP-actions host as issuers, so Convex accepts tokens from either host before and after the redeploy. Both hosts serve the same deployment and the same signing keys.

Only the Better Auth Convex plugin receives the single signing provider: it throws when its config lists more than one provider with `applicationID: "convex"`. See `backend/convex/lib/better_auth.ts`.

A social sign-in that is in progress when step 6 saves can fail. Better Auth builds the OAuth redirect URL from `CONVEX_SITE_URL`, and the provider rejects a token exchange whose redirect URL differs from the one the sign-in started with. The user can sign in again. Better Auth sessions survive the switch: the client stores them in `localStorage` under a fixed key, not per host.

### Variables to leave alone

Do not add a `CONVEX_SITE_URL` secret to the GitHub environments. The deploy workflows pass that secret to `pnpm sync:env:*`, which would push it to the deployment as a regular variable. The dashboard override is the supported way to change the value.

Staging also has a stale regular `AUTH_BASE_URL` variable that points at `convex.site`. The backend reads `AUTH_BASE_URL` only when `CONVEX_SITE_URL` is empty, which never happens on a hosted deployment, so the cutover does not need to change it.

## Production checklist

Production uses the same steps with the production hostnames. Split them so release day only has the risky part.

Do these any time before the release:

1. Add `data.community.braket.gay` and `api.community.braket.gay` to the production deployment (step 1), create their DNS records (step 2), and confirm both hosts answer (step 3).
2. Add the production custom-domain callbacks to Google and Discord (step 4).
3. Add `data.community.braket.gay` to the Cloudflare Image Transformations source allowlist.

Do these on release day, after the production deploy of the release has finished:

1. Set the `production` environment's `CONVEX_URL` secret to `https://data.community.braket.gay` (step 5).
2. Set both overrides on the production deployment (steps 6 and 7).
3. Run **Deploy to Production** with `force_all` enabled (step 8), then run [Verify the cutover](#verify-the-cutover).

Never set the production overrides before the release deploy finishes. Older production code sends all email to Ethereal once `CONVEX_CLOUD_URL` changes, and its `auth.config.ts` accepts only one issuer, so changing `CONVEX_SITE_URL` signs every user out until the next deploy.

## Verify the cutover

Run these checks on the environment's frontend after the deploy workflow finishes.

1. Sign in with email and password, then reload the page and confirm the session persists.
2. Sign in with Google and with Discord.
3. Open an event with a poster and confirm the image loads from the `data.` host.
4. Check the browser console for Content Security Policy errors.
5. Request an email verification or a password reset and confirm the link points at the `api.` host. Ticket and event emails link to the frontend, so they do not show the change. On production, confirm the email arrives through Resend rather than Ethereal.
6. Open **Settings → Authentication** for the deployment in the Convex dashboard and check that it lists both HTTP-actions hosts.
7. Run the transformation check in [Frontend & CDN](./frontend-cdn.md) against a `data.` storage URL. The `data.` host must be on the Cloudflare Image Transformations source allowlist.

## Roll back

Rolling back returns the deployment to its default hosts. The custom domains can stay registered.

1. Clear the `CONVEX_CLOUD_URL` and `CONVEX_SITE_URL` overrides in the Convex dashboard.
2. Set the `CONVEX_URL` secret in the GitHub environment back to the default `convex.cloud` URL.
3. Start the deploy workflow manually with `force_all` enabled.

Rollback does not sign users out, for the reason in [Why the cutover does not sign users out](#why-the-cutover-does-not-sign-users-out). A social sign-in in progress during step 1 can fail, and the user can sign in again.

## What stays on the default hosts

These integrations keep working without a change because the default hosts stay live.

- Stripe and Resend webhook endpoints registered against the `convex.site` host.
- Links in emails sent before the cutover.
- `CONVEX_URL` in Doppler, which the seed scripts and manual frontend builds read.
- `CONVEX_SITE_URL` in `frontend/wrangler.toml`.

Before you ask Convex support to disable the default hosts, move the webhook endpoints and the `frontend/wrangler.toml` value to the custom hosts, and teach `backend/scripts/seed-session.ts` to accept the custom staging URL. Links in emails sent before the cutover stop working once the default hosts are disabled.
