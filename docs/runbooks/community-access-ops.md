---
title: Community Access Ops
category: Runbooks
order: 3
description: Incident response runbook — community access ops
access: public
---

# Community Access Ops

This runbook is for community admins, root admins, and engineers who troubleshoot invite links or shared vetting. It assumes access to Convex Dashboard, the community-admin UI, and the affected organizer records. Use [Admin Operations](./admin-operations.md) for check-in, roster, and audit incidents.

Source of truth:

- `backend/convex/communities/invite_links.ts`
- `backend/convex/lib/magic_links/creation.ts`
- `backend/convex/lib/magic_links/redemption.ts`
- `backend/convex/lib/magic_links/validation.ts`
- `backend/convex/communities/trust_links.ts`
- `backend/convex/lib/access.ts`
- `backend/convex/lib/authz.ts`
- `backend/convex/users/profile.ts`
- `backend/convex/communities/directory/users.ts`
- `backend/convex/communities/profile.ts`
- `frontend/src/app/features/invite/pages/invite/invite.component.ts`
- `frontend/src/app/features/admin/pages/community-admin/community-admin.component.ts`
- `frontend/src/app/features/admin/pages/community-admin-settings/community-admin-settings.component.ts`
- `frontend/src/app/features/admin/services/community-context.service.ts`
- `frontend/src/app/features/admin/services/vetting-trust-links.service.ts`

Jump to:

- [Validate an invite link](#validate-an-invite-link)
- [Create or manage a magic link](#create-or-manage-a-magic-link)
- [Explain a failed magic-link redemption](#explain-a-failed-magic-link-redemption)
- [Create or revoke a trust link](#create-or-revoke-a-trust-link)
- [Explain event visibility](#explain-event-visibility)
- [Explain why a user still cannot access a trusted community](#explain-why-a-user-still-cannot-access-a-trusted-community)
- [Troubleshoot revoked or broken community-admin links](#troubleshoot-revoked-or-broken-community-admin-links)
- [Rebuild the organizer admin directory projection](#rebuild-the-organizer-admin-directory-projection)
- [Reproduce the issue locally](#reproduce-the-issue-locally)

## Validate an invite link

The invite page validates `/invite/:token` with `api.communities.invite_links.validateToken`. The current validation states and invite-page messages are:

| Validation state | Current invite-page message                     |
| ---------------- | ----------------------------------------------- |
| `invalid`        | `This link does not exist or has been removed.` |
| `paused`         | `This link has been temporarily paused.`        |
| `disabled`       | `This link is no longer active.`                |
| `expired`        | `This link has expired.`                        |
| `maxed`          | `This link has reached its maximum uses.`       |

If the link is valid and the visitor is not signed in, the invite page shows sign-in and account-creation options. If the link is valid and the visitor is signed in, the page starts redemption automatically.

## Create or manage a magic link

Community admins create links from the `Magic Links` tab in the community-admin UI. Root admins can also create links through the backend path.

Magic-link bearer tokens are not recoverable from Convex after creation. The
create mutation returns the raw URL once, then list/read-model APIs expose only
a short token prefix for recognition. If an organizer loses the URL, create a
new magic link and disable or delete the old one as needed.

Use this checklist:

1. Confirm that the caller has community-admin access for at least one community, or root-admin access.
2. Confirm that the link label is 100 characters or fewer.
3. Confirm that `expiresAt` is in the future when the link uses an expiration date.
4. Confirm that `maxRedemptions` is at least `1` when the link uses a redemption cap.
5. Check whether the creator already has `20` non-deleted active magic links. The backend rejects the twenty-first active link.

The current create-time failures are:

- `Unauthorized`
- `Maximum 20 active magic links per community admin`
- `Label must be 100 characters or less`
- `Expiration date must be in the future`
- `Max redemptions must be at least 1`

The dashboard currently exposes these lifecycle actions:

- `pause`
- `resume`
- `delete`

The backend state machine also supports `disable`, which is why invite validation can return `disabled` even though the community-admin screen does not offer that action.

Admin-invite bearer tokens are also digest-only at rest. If an admin invite
email is lost, cancel the pending invite and send a new one rather than reading
the token from the database.

## Explain a failed magic-link redemption

`api.communities.invite_links.redeem` requires an authenticated user. The invite page never redeems for signed-out visitors.

Use this checklist:

1. Confirm that the visitor is authenticated. A valid link shows sign-in options until the session exists.
2. Re-check the token state with `validateToken` if the link sat idle for a while. A link can expire or max out between page load and redemption.
3. Check whether the backend returned one of the current redemption messages:
   - `You've already used this link`
   - `You are already a member of this community.`
   - `Welcome! You are now part of the community.`
4. Check `magic_link_redemption_log` for an existing row for the same `magicLinkId` and `userId`.
5. Check the audit log for `magic_link.redemption` after a successful redeem.

If the link was valid at page load but redemption throws a Convex error, the current backend messages are:

- `This link does not exist or has been removed`
- `This link has been temporarily paused`
- `This link is no longer active`
- `This link has expired`
- `This link has reached its maximum redemptions`

Treat that state as real drift between validation and redemption, not as a frontend rendering bug.

## Create or revoke a trust link

Trust links control shared vetting between organizers. The current backend rules are:

- trust is directional
- one trusted-organizer hop is the current product policy
- trust links are binary: a link either exists or it does not
- there is no pause, resume, or expiry state for trust links
- root admins can manage any trust link through the global permission fallback
- community admins can create and remove outgoing trust links for organizers they administer
- incoming-link visibility is scoped to admins of the queried organizer

The one-hop limit is a product decision for this phase, not a `convex-authz` limitation. Per-user organizer access is resolved centrally in `backend/convex/lib/authz.ts` with the library traversal query plus a fixed traversal depth.

Use this checklist:

1. Confirm that the trusting organizer and trusted organizer are different. The backend rejects self-links.
2. Confirm that both organizer records still exist.
3. Confirm that there is no existing link for the same pair before you create a new one.
4. Confirm that the caller administers the trusting organizer before expecting create or remove to succeed.
5. Check for an announcement warning before removal. Removing a trust link can change `audienceScope: "community_and_trusted"` recipient resolution immediately.

The current trust-link failures are:

- `Unauthorized`
- `Cannot create a trust link to yourself`
- `Organizer not found`
- `Trust link already exists`

Removal is idempotent. If a team removes a link and later wants to restore trust, the team creates the link again.

Operational limit:

- Outgoing trust-link rows compute `trustedMemberCount` via [`countOrganizerMembers`](../../backend/convex/lib/authz.ts) — see that file for the current cap value and clamping behavior. It never throws, so one at-cap trusted community cannot fail the whole trust-links page.
- The stricter enumeration helper [`listOrganizerMembers`](../../backend/convex/lib/authz.ts) still hard-fails at the cap with `MEMBER_CAP_EXCEEDED`; that throw is intentional for callers that must read the full member list (roster, directory rebuild, marketing audience) until relation pagination exists.

## Explain event visibility

Event visibility is enforced centrally by `backend/convex/lib/access.ts`. Do not troubleshoot event reads by checking raw event rows alone.

| Event visibility  | Discoverable/viewable            | Purchasable                      |
| ----------------- | -------------------------------- | -------------------------------- |
| `private`         | authenticated, vetted users only | authenticated, vetted users only |
| `public_viewable` | anonymous users can view         | vetted users only                |
| `public`          | anonymous users can view         | no vetting required              |

### Per-tier visibility

Each ticket tier may carry its own `visibility` (stored only when it is `public_viewable` or `private`; absent means `public`). A tier can only narrow its event: what applies is the stricter of the two (`getEffectiveTicketTierVisibility` in [shared/domain/ticket-tier.ts](../../shared/domain/ticket-tier.ts)). "Vetted" is the same answer as for a private event: `resolvePurchaseAccessForUser` (direct member, one-hop shared member, or root admin; community admins hold `event:purchase` too). Guests and anonymous visitors are never vetted.

| Effective tier visibility | Who sees the tier              | Who can buy it                                  |
| ------------------------- | ------------------------------ | ----------------------------------------------- |
| `public`                  | everyone who can see the event | everyone who can buy the event                  |
| `public_viewable`         | everyone who can see the event | vetted only; others see it locked               |
| `private`                 | vetted only                    | vetted only; for others the tier does not exist |

What availability (`events.public.getAvailability`, `getBatchAvailability`, implemented in [backend/convex/events/_impl/availability.ts](../../backend/convex/events/_impl/availability.ts)) reports per caller:

- `lockedTierIds` lists a tier only where the tier itself is the blocker: the caller may buy from the event (`purchaseAccess.allowed`) but not that tier (`listLockedTicketTierIds`). In practice that is an unvetted or anonymous viewer of a `public` event looking at a `public_viewable` tier. When the event gate stops the caller (unvetted on a `public_viewable` event), the list is empty and the event-level vetting gate explains it. Purchase enforcement is unchanged: the event gate still answers first (`FORBIDDEN`).
- `isSoldOut` means the event is sold out for this caller: no primary stock left in any tier the caller can see (buyable or locked), under the same per-tier rules as `getRemainingPrimaryInventory` (stopped tiers, tier limits, event capacity, minimum-charge reachability). Stock in tiers hidden from the caller does not count, so an unvetted viewer whose only remaining stock is hidden sees the event sold out. Vetted callers and organizers get the event-wide answer. The same rule (`isEventSoldOutForCaller` in `lib/access/ticket_tiers.ts`) decides when resale checkout and resale alerts open for that caller (below). The landing cards (`GET /api/events/upcoming`) use the anonymous view, and `events.public.listByOrganizer` uses the caller's view; `events.management.adminList` stays event-wide.
- `resaleAvailable` counts listed resale tickets in tiers the caller may buy, and `resaleTierIds` lists those tiers (single-event query only). Both are `0` / empty for anonymous callers. The count is reported whether or not the event is sold out for the caller (the my-tickets "listings in queue" line reads it); the event page offers resale only when `isSoldOut` is true, which is exactly when resale checkout opens for that caller.
- Batch availability caps resale counting so 50 events stay inside Convex's per-query read limits: each event gets `BATCH_RESALE_LISTING_READ_BUDGET / eventCount` listings (at most 1,000), and when the count needs one ticket read per listing (some tiers not buyable for the caller) at most `RESALE_LISTING_SCAN_LIMIT` (50). A capped count sets `resaleAvailableCapped`.

Where it is enforced ([backend/convex/lib/access/ticket_tiers.ts](../../backend/convex/lib/access/ticket_tiers.ts), re-exported from `lib/access.ts`):

- Buying: `canPurchaseTicketTier`, called from `openPrimaryOrderState` and `openResaleOrderState` in [backend/convex/lib/orders/open.ts](../../backend/convex/lib/orders/open.ts) for paid, guest, free-claim, and resale opens, and before an existing open hold is reused or resumed. A locked tier fails with `TIER_VETTED_ONLY` (`error.data.tierId` names it). A hidden tier fails with exactly the unknown-tier error (`PRICE_MISMATCH`, "This ticket tier is not available for this event").
- Resale checkout (`openResaleOrderState`) opens a new hold only when the event is sold out for the caller (`isEventSoldOutForCaller`); otherwise it fails with `LISTING_UNAVAILABLE` ("Resale tickets are only available when the event is sold out"). That check does not depend on the requested tier, so a hidden tier and an unknown tier id still fail the same way at the tier gate after it. Signed-in users only; anonymous callers get `UNAUTHENTICATED` and guests have no resale entry point. Example: Open (sold out, one ticket listed) plus a hidden Secret tier with stock: an unvetted buyer sees the event sold out and can buy the Open listing; a vetted buyer sees Secret stock, the event is not sold out for them, and resale stays closed. With a visible vetted-only Members tier instead of Secret, the unvetted buyer sees Members stock (locked), so resale stays closed for them too. A hold the buyer already owns is resumed before this check, as before.
- Buyer payloads: `events.public.get`, `list`, `upcoming`, `listByOrganizer`, the anonymous landing cards (`GET /api/events/upcoming`), and availability (`soldOutTierIds`, `tierRemaining`, `resaleTierIds`, `resaleAvailable`, `isSoldOut`) leave hidden tiers out. Resale counts and `resaleTierIds` include only tiers the caller can buy.
- Ticket holders (`tickets.public.getMyTickets`, `tickets.public.get`) get the tiers they may see plus the tiers of their own tickets.
- Resale alerts (`notifySubscribersForListedTicket`, `lib/resale/notifications.ts`) go to a subscriber only when resale checkout would open for them: the event is sold out for them and they can buy the listed ticket's tier (`isResaleOpenForCaller`). Others stay subscribed. The mutation first works out the answer for a vetted and an unvetted subscriber with no lookups (`getResaleOpenByVettedStatus`); it resolves a subscriber's vetted status only when those differ (the listed tier is restricted, or the event is sold out only for people who cannot see some tier). Ordinary events cost no lookup beyond the event gate.
- Organizer surfaces (editor, management, analytics, check-in, scanner lists, exports, emails, receipts) always show every tier.

An order already open when the organizer narrows a tier, or when the buyer loses vetted status, is not reused on a new open, but a payment for it still completes (same as a tier whose sales were stopped). An order on a vetted-only tier of a public event records the vetted source (`direct` or `shared`) in `ticket_orders.trustSource`, not `open_access`.

If an unvetted buyer reports an event as sold out while organizers see stock, check whether the remaining stock is in a `private` (hidden) tier: that is expected, and resale is open to that buyer while it lasts. If a buyer reports "vetted only" on a tier they expect to buy, troubleshoot their vetted status with the trust checklist below, not the tier.

Draft, cancelled, and draft-community events are visible only to organizers who can modify the event — scoped `event:manage`/`event:edit`, held by community admins and root admins. Members and door-staff scanners hold neither, so they cannot read unpublished or cancelled events (a scanner denied a published private event must not gain access to its draft). Public event list queries and event detail queries should agree because they both route through the same access helper.

## Explain why a user still cannot access a trusted community

`trust_links.checkUserTrust` returns one of three sources:

- `direct`
- `shared`
- `null`

Use this checklist:

1. Confirm whether the event organizer trusts the user's source organizer, not the other way around.
2. Confirm that the relevant trust link exists. There is no paused, resumed, or expired trust-link state anymore.
3. Confirm that the user is a member of the trusted organizer. Approved applications and magic-link redemptions seed that membership inline.
4. Confirm that the access path does not rely on chaining. One trusted-organizer hop is the current supported policy.
5. Confirm that the user did not lose direct access through membership removal or a revoked organizer-scoped application.

Troubleshoot against the centralized helpers, not raw tuple queries:

- event purchase authorization: `backend/convex/lib/access.ts` `canPurchaseEvent(...)`
- organizer-level membership state: `backend/convex/lib/authz.ts` `isMember(...)`, `listOrganizerMembers(...)`
- organizer trust status API: `backend/convex/communities/trust_links.ts` `checkUserTrust`

Keep these boundaries in mind:

- a magic-link redemption grants direct access to the community that issued the link
- removing a trust link stops shared access immediately
- root admins bypass community vetting checks

## Troubleshoot revoked or broken community-admin links

`/community-admin/:tab?community=<slug-or-id>` and `/community-admin/events/new?community=<slug-or-id>` resolve the `?community=` parameter through `api.communities.profile.getAdminBySlugOrId` (slug checked before organizer ID via `findOrganizerBySlugOrId`, gated by `requireUser` and `canManageCommunity`). `CommunityContextService.selectedCommunityId` enforces that only organizers returned by `api.communities.admins.listMyCommunities` can become active.

Expected UI states:

- **Revoked or unknown `?community=` link:** `getAdminBySlugOrId` returns `null`, and the admin shell renders the `COMMUNITY NOT FOUND` error card with a switcher for the caller's remaining communities (if any) rather than mounting child admin tabs.
- **Transient or network lookup failure:** If `listMyCommunities` fails before loading or `getAdminBySlugOrId` throws, the admin shell renders the `UNABLE TO LOAD COMMUNITIES` error card so the caller can refresh and retry instead of seeing a false "not found" state.
- **Live revocation during editing:** In `/community-admin/:tab` with no pinned `?community=` param, dropping the active community falls back to the next managed community and surfaces a warning toast. In `/community-admin/settings`, switching or falling back to another community clears pending logo changes, and if `api.communities.profile.getAdmin` returns `null`, the settings page renders `SETTINGS UNAVAILABLE` and clears dirty-navigation blocking. In `/community-admin/events/new`, losing access to the draft's bound community blocks saving with an inline warning rather than silently retargeting the draft to another community.
- **Unhandled Convex server errors:** Frontend error extraction (`frontend/src/app/core/utils/error-message.utils.ts`) strips `[CONVEX ...]` and `Called by client` framing while preserving `[Request ID: <id>] Server Error` so operators can look up the exact request ID in Convex logs and Sentry.

## Rebuild the organizer admin directory projection

`api.users.profile.listWithApplications` now reads from the derived `organizer_user_directory` table instead of rescanning organizer-wide applications, magic-link redemptions, and trust links on every page load.

Use this section when:

- an organizer admin list looks stale after a deploy
- trust-link create/remove behavior was repaired and the admin list needs parity rebuilt

Use this checklist:

1. Confirm the deploy that writes `organizer_user_directory` on application review, membership changes, magic-link redemption, and trust-link changes is already live.
2. Confirm the deploy that mirrors trust links into `organizer_trust_links` is already live.
3. Confirm the relevant mutation path has enqueued its background reconciliation job. Trust-link changes enqueue an organizer rebuild; direct membership changes update the changed row synchronously and enqueue bounded shared-row propagation.
4. Verify parity in the community-admin UI after the background job drains:
   - approved applications with an active authz member edge show `approved_application`
   - redeemed invite links with an active authz member edge show `magic_link`
   - direct member/admin grants that are not explained by an approved application or invite link show `direct_member`
   - shared vetting still shows `shared` plus `trustedViaOrganizerName`
   - pending, rejected, and revoked application-only users stay out of the Members list and remain visible through the application tabs/history
   - users with revoked application history reappear only when they regain current access through authz-backed direct, invite-link, or shared access
   - older source-less projection rows are rechecked against current authz access before being hidden

Operational notes:

- The admin directory projection is read-model state only. Do not use it to reason about authorization. Access control still resolves through `backend/convex/lib/access.ts` and `backend/convex/lib/authz.ts`.
- There is no supported manual `pnpm convex run` entrypoint for ad hoc organizer-directory rebuilds. If the projection stays stale after the background jobs should have drained, treat it as an engineering incident and inspect the queued rebuild or propagation rows before adding a one-off repair.
- `listWithApplications` fills each page with active projection rows before returning it, so legacy application-only rows cannot make the Members list look empty while active members exist later in the projection.
- If an organizer has more than `20` active outgoing trust links, `listWithApplications` still fails with `Too many active trust links (...)`. Treat that as a trust-link limit incident, not as projection drift.
- Trust-link create/remove now enqueues an asynchronous organizer rebuild instead of recomputing every shared member inline. Expect brief eventual consistency in the admin list immediately after a trust-link change.
- Direct membership changes still update the changed organizer row synchronously, but shared rows in trusting organizers are now propagated asynchronously in bounded background batches. Propagation requests are coalesced per `(trustedOrganizerId, userId)` pair to avoid duplicate scans under retries or bursts. Expect brief eventual consistency there too.

## Reproduce the issue locally

Start the local app:

```bash
pnpm dev
```

Then verify the affected flow:

1. Open `/community-admin/magic-links` and create a test link.
2. Open `/invite/:token` in a signed-out session and confirm that the page shows sign-in options.
3. Sign in and confirm that the page redeems the link automatically.
4. Open `/community-admin/shared-vetting` and confirm the current trust-link state before you pause, resume, or revoke anything.
