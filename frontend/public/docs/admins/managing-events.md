---
title: Managing Events
category: Events
categoryOrder: 3
order: 0
description: Create events, manage ticket sales, check people in, and track performance
access: public
---

# Managing events

## Create an event

1. Open your Community Admin dashboard and go to the **Events** tab
2. Click **New Event**
3. Fill in the details: title, date, time, location, and description
4. Set up ticket tiers with pricing and capacity
5. Choose the event's visibility
6. Save as draft or publish immediately

If you save as a draft, the event won't be visible to anyone until you publish.

## Event visibility

Who can see and buy tickets depends on the visibility you set:

| Visibility            | Who can see it                        | Who can buy tickets          |
| --------------------- | ------------------------------------- | ---------------------------- |
| **Private**           | Vetted members only                   | Vetted members only          |
| **Publicly viewable** | Anyone, including signed-out visitors | Vetted members only          |
| **Public**            | Anyone                                | Anyone — no vetting required |

## Tier visibility

Each ticket tier has its own visibility setting, under **visibility** in the tier's form. It uses the same three options as the event, applied to that one tier, and a tier can only narrow its event, never open it up further:

| Tier setting          | Who sees the tier              | Who can buy it          |
| --------------------- | ------------------------------ | ----------------------- |
| **Follows the event** | Everyone who can see the event | Everyone who can buy it |
| **Publicly viewable** | Everyone who can see the event | Vetted members only     |
| **Private**           | Vetted members only            | Vetted members only     |

People who aren't vetted see a publicly viewable tier marked as vetted only and can't pick it. A private tier doesn't show up for them at all. New tiers follow the event.

What a tier setting changes depends on the event's visibility:

- **Public event**: both settings matter. Use publicly viewable for a members' price everyone can see, or private to keep a tier to members entirely.
- **Publicly viewable event**: only vetted members can buy anything already, so publicly viewable changes nothing. Private hides the tier from everyone else.
- **Private event**: only vetted members see the event, so tier settings change nothing. They're saved anyway and apply if you later open the event up.

The editor helps you check before you save:

- Closed tier rows say "only vetted can buy" or "only vetted can see", with "(no effect now)" when the event's visibility makes the setting moot.
- The **what buyers see** preview has a **preview as** switch. Pick **not vetted** to see exactly what someone outside your community gets: locked tiers, hidden tiers gone, and what they'd pay.
- You get a warning (it doesn't block saving) when every tier is private on an event others can see, or when a public event has nothing on sale that people who aren't vetted can buy. If that second one is what you want, a publicly viewable event says so up front.

Tickets already sold in a tier stay valid when you change its visibility, and ticket holders always see their own tier's name. You and your team see every tier in the editor, analytics, check-in, and exports.

## Event lifecycle

Events have three states: draft, published, and cancelled.

A draft is just for you — nobody else can see it. Publish when you're ready and the event goes live according to your visibility setting, tickets on sale. If you need to cancel, the event gets pulled from public pages (existing ticket holders can still see the cancellation, but no new sales happen).

Cancelled events stick around in your admin dashboard for reference. They don't disappear — they just stop being public.

## The management page

Once an event exists, click into it from the Events tab to open the management page. This is where you run the event day-to-day.

The page has a payout status banner at the top (for paid Stripe events) and five tabs:

The **Analytics** tab shows ticket sales over time, revenue breakdown by tier, and how much capacity is left.

**Buyers** lists everyone who bought a ticket — name, email, tier, payment status. This is also where you issue refunds — select a ticket, hit refund, done. See [Refunds](./refunds.md).

**Guests** is your manual door list. Anyone you've added outside of ticket sales shows up here.

**Resale** shows active resale listings so you can keep an eye on how many tickets are circulating.

And **Email** lets you blast all ticket holders. Venue change? Schedule update? Pre-event hype? Send it from here.

## Check-in

Use the Scanner feature to check people in at the door. Scan the QR code on each person's ticket and the system verifies it in real time. Each ticket can only be scanned once.

You can assign door staff to handle scanning without giving them full admin access. See [Team management](./team-management.md) for how to set that up.

## Payout status

For events using Stripe, the management page shows a payout banner near the top:

- Before the event: a note about the 3-day post-event hold
- After the event: the date your payout is scheduled
- Once initiated: a confirmation that the transfer is on its way
- When complete: a green banner with the payout date

See [Payout schedule](./payout-schedule.md) for timing and what can delay things.
