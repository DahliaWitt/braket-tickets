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

Each ticket tier has its own visibility setting, under **visibility** in the tier's form. A tier can only narrow its event, never open it up further. New tiers follow the event.

| Tier setting            | Who sees the tier              | Who can buy it                 |
| ----------------------- | ------------------------------ | ------------------------------ |
| **Follows the event**   | Everyone who can see the event | Everyone who can buy the event |
| **Vetted only**         | Everyone who can see the event | Vetted members only            |
| **Vetted only, hidden** | Vetted members only            | Vetted members only            |

What a tier setting changes depends on the event's own visibility:

- **Public event**: both settings matter. Use **vetted only** for a members' price everyone can see: people who aren't vetted see it locked and can't pick it. Use **vetted only, hidden** to keep a tier out of sight for anyone who isn't vetted.
- **Publicly viewable event**: only vetted members can buy anything already, so **vetted only** changes nothing. People who aren't vetted see the tiers as usual, and the event page tells them they need to get vetted first. **Vetted only, hidden** still keeps a tier out of sight for them.
- **Private event**: only vetted members see the event, so tier settings change nothing. They're saved anyway and apply if you later make the event publicly viewable or public.

Signed-out visitors to a publicly viewable event see "sign in for pricing" instead of prices, whatever the tier settings.

The editor helps you check before you save:

- Closed tier rows say "vetted only" or "vetted only, hidden", with "(no effect now)" when the event's visibility makes the setting moot.
- The **what buyers see** preview has a **preview as** switch. Pick **not vetted** to see what someone outside your community gets: which tiers are locked or gone, and whether they can buy at all. When they can't buy the tier you have open, the total shows "—" with a short reason under it.
- You get a warning (it doesn't block saving) when every tier is vetted only, hidden on an event others can see, or when a public event has nothing on sale that people who aren't vetted can buy. Each warning has a **go to who can buy** button that takes you to the event's visibility. If the second case is what you want, a publicly viewable event says so up front.

To people who aren't vetted, a **vetted only, hidden** tier doesn't exist. Once every tier they can see is gone, the event shows as sold out for them, even while the hidden tier still has tickets. On an event with resale on, they can then buy resale tickets in tiers they're allowed to buy and get resale notifications, as on any sold-out event. Vetted members still see the hidden tier on sale, so resale stays closed for them until it sells out too.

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
