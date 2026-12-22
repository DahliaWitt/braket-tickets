---
title: Critical user journeys
category: Architecture
order: 2
description: What this product promises the people who use it, and what must never happen to them.
access: public
---

# Critical user journeys

This page says what the product promises the people who use it. It should let someone say "the app is wrong" without reading the code.

**If this page and the code disagree, ask the product owner which is right. Never edit this page to match the code.** Either one can be wrong. Only the product owner adds, changes or removes a promise.

Write what a person gets and what must never happen to them. If a line would change when the code is rewritten but the product stays the same, leave it out.

Numbers such as 5.2 are permanent, because tickets and reports cite them. Each appears in bold once. Don't renumber or reuse them.

## The six critical journeys

If one of these breaks, people lose money, safety, their account or their night.

### Buy a ticket and be able to use it

The most critical journey here. If buying a ticket breaks, there is no platform.

- **3.1 Members.** A member can see and buy tickets to events in their communities, and in communities that trust theirs. Starting checkout holds the ticket for them. If a payment fails, they can try again. Once they've paid, they get a ticket with a QR code and an email with a PDF copy, even if the payment is slow to confirm. Events can sell several kinds of ticket, called tiers, and one selling out doesn't stop the others. If sales are paused, ended or sold out, the page says which.
- **3.2 Guests.** Anyone can buy a ticket to a public event with an email address, without a password or an account. Their email has a link back to their ticket. If they later sign up with the same email, their tickets move into the account.
- **3.5 Getting back to a ticket.** Ticket holders can open their ticket, show its QR code and download the PDF. A guest whose link has stopped working can recover their ticket by email.

Must never happen:

- Someone is charged a different price from the one their checkout showed, even if the organizer changes it meanwhile.
- A member's own unfinished checkout makes a ticket look sold out to them.
- A failed or abandoned checkout holds on to tickets after the hold runs out.
- An organizer stops a tier's sales and cuts off someone already checking out for it.
- A guest gets a ticket, paid or free, without accepting the terms and privacy policy.
- Someone can't get in because the PDF failed. The QR code is the ticket.

### Get the right people through the door

Lines back up fast, and letting in the wrong person has real consequences.

- **5.2 Check-in.** Door staff and admins pick the event, then scan a ticket or find the person on a list. They see the name and tier before confirming. If a ticket is refused, they see why.

Must never happen:

- A used, refunded or resold ticket gets someone in.
- A ticket or guest pass for another event is accepted, or gets used up by the attempt.
- A broken or blocked camera stops check-in. The list still works.

### Decide who joins a community

Vetting is the safety promise this product makes.

- **2.1 Applying.** Someone with a verified email reads the community's code of conduct, answers its questions and waits for an admin to decide. They can see where their application stands. Each community decides separately, and people already approved don't apply again.
- **2.2 Invite links.** An invite link from a community lets someone they trust join without applying. They sign in or sign up first. If the link no longer works, they're told why. Opening it again after joining does no harm. Joining this way signs them up for that organizer's marketing email, unless they opted out of all marketing.
- **7.2 Questions and profile.** Admins write their community's public profile, code of conduct and vetting questions.
- **7.3 Reviewing.** Admins see the whole application, then approve or reject it. The applicant is emailed either way. If two admins decide differently, the later decision stands.
- **7.5 Removing a member.** Admins can find any member and remove them. The removal is logged with who did it.

Must never happen:

- Someone becomes a member without the community approving or inviting them.
- A paused, disabled, expired or used-up invite link lets a new person join. (3.3 has one exception for guests.)
- A removed member keeps their member access to buy tickets, even briefly.
- Removing a vetting question loses the answers people already gave. Those answers stay, with the question as it was asked.

### Get money back

- **4.1 Selling a ticket on.** If the event allows resale, a ticket holder can list an unused ticket until sales end or the event happens, including when it's sold out. If they can't, they're told why. When it sells, they get back what they paid, minus the event's resale fee. They can cancel the listing until someone is buying it. If that buyer gives up, the ticket goes back in line.
- **4.2 Buying a resold ticket.** When an event is sold out, meaning every tier is sold out or stopped, signed-in members can buy listed tickets. In each tier, the first ticket listed sells first. Nobody can buy their own. The buyer gets a new ticket.
- **6.9 Refunds.** An admin can refund one ticket, all unused tickets in an order, or everything left on the order, including used tickets. The buyer gets their money back under the refund policy, and an email confirming it. Refunds made directly in Stripe show up here too. Chargebacks are tracked separately.

Must never happen:

- A seller loses their ticket before someone has paid for it.
- Both the seller's old ticket and the buyer's new one work.
- One listed ticket is sold to two people.
- A refunded ticket still works, or its seat stays counted as sold.
- Refunding only the unused tickets touches a used one.

### Pay organizers

- **6.1 Getting set up.** A community connects its own Stripe account without leaving the site, and can see whether setup is finished. The platform's own community doesn't need this.
- **6.10 Payouts.** After an event ends, its organizer is paid automatically and emailed when the money is sent. If the money hasn't cleared yet, the payout waits until it has.

Must never happen:

- An organizer is paid before the event ends, or twice for the same event.
- A community that can't take payments puts a paid event on sale.
- A problem with one organizer's account holds up everyone else's payout.

### Stay in control of your account and inbox

- **1.2 Signing in.** People with a verified email sign in and land where they were headed.
- **1.3 Google or Discord.** People can sign in or sign up with either. If the email matches an account they already have, they get that account.
- **1.4 Forgotten password.** People can set a new password from a link sent to their email.
- **1.6 Changing email.** The old address confirms the change first, then the new one. If the old address ignores it, nothing changes. An address already in use is refused.
- **1.7 Marketing email.** People can opt out of one organizer or all of them, from their account, or from any marketing email without signing in. They can see who still emails them. An opt-out takes effect from the next send. Tickets, password resets and other essential email still arrive.

Must never happen:

- A failed sign-in or a password reset request reveals whether an email address has an account.
- A Google or Discord account with an unverified email gets into someone's existing account.
- An account's email changes without a yes from both the old and new address.
- A password reset link works twice, or after it expires.
- Marketing email reaches someone who opted out of it.

## Everything else we promise

The list above is short on purpose. These promises still have to hold.

### Accounts

- **1.1 Signing up.** People sign up with a name, email and password, and verify the email before they can apply to a community or buy as a member. An expired verification link can be replaced. An email already in use is refused with a clear message. Passwords known from data breaches are refused here and in 1.4. If we can't check, sign-up stops.
- **1.5 Linking Google or Discord.** People can link or unlink either one, but can't remove their only way to sign in.

### Buying and reselling

- **3.3 Coming back to an unfinished guest checkout.** A guest can always start again with the same email, on any device. We may email a link back to the first checkout, but never flood an inbox with them. Using that link signs the first device out of the checkout. The ticket limit covers everything bought or held with that email, and an unfinished checkout counts for up to 30 minutes. A guest's use of an invite link counts once per email, and they can come back through it after it fills up. We don't verify guest emails, so the link itself is the secret: anyone who has it, and the email of a guest who used it, can use it too.
- **3.4 Free tickets.** Members and guests can claim a free ticket without a payment step. The per-person limit still applies. Resale tickets can't be claimed for free.
- **3.6 Sold-out alerts.** Members can ask for an email when a ticket to a sold-out event is listed, and can stop these at any time.

### At the door

- **5.1 Becoming door staff.** An admin enters the email of someone who already has an account. That person sees only that community's events. Only door staff and admins can check people in.
- **5.3 Undoing a check-in.** Staff can undo a mistaken check-in, and the ticket works again.
- **5.4 Finding people and exporting the list.** Staff can search attendees by name or email and see who is in. Organizers can export the full list. An export is complete or refused, never cut short.

### Running an event

- **6.2 Creating and publishing.** Organizers set the event's details, tickets, limit per person and resale rules, and see roughly what they'll earn per ticket. Each ticket tier has a fixed price or a range the buyer picks from. Prices are either zero or from $0.50 to $10,000. A tier someone has bought or is buying can be changed or stopped, never deleted. To publish an event, its community must be published. That takes at least one vetting question and, except for the platform's own community, a finished Stripe setup. If payment setup is unfinished on a live event, paid tickets can't be bought but free ones can be claimed. Organizers can schedule an announcement when they publish. They are warned before leaving with unsaved changes, and a failed image upload doesn't lose their work.
- **6.3 Editing a published event.** Changes show to everyone straight away, but checkouts already open keep their price. Capacity can't go below what's already sold.
- **6.4 Watching sales.** Organizers see live sales, buyers, revenue and every fee taken out. They can pause, resume or end sales, and buyers see that straight away. Changing how a tier is priced doesn't change how past sales are counted.
- **6.5 Guest list.** Organizers can add, import and remove people they're letting in without a ticket. Import problems show before confirming. Everyone on the list shows at the door, even without an email. Those with one get broadcasts and reminders.
- **6.6 Tickets sold elsewhere.** Organizers can import them, see problem rows before confirming, and remove a whole import. Those people can be found by name or barcode and checked in, but never count as our sales or revenue.
- **6.7 Broadcasts.** An organizer can email everyone with a current ticket, including guest buyers and the guest list. Each person gets one copy, however many tickets they hold. Organizers choose whether to include people from 6.6, and can see what they sent before. Unsafe links are blocked, here and in 6.8.
- **6.8 Event reminders.** An organizer can send ticket holders a reminder before the event, with their own message.
- **Cancelling an event (no number).** Not offered yet. When it is, it must tell buyers, handle their refunds and deal with payments that arrive late.

### Running a community

- **7.1 Becoming an admin.** An admin invite works only for the email it was sent to, once, before it expires, and for that community only.
- **7.4 Daily digest.** Admins who opt in get an email about applications waiting for review, at the hour they choose. The setting makes the time zone clear. If nothing is waiting, no email.
- **7.6 Managing door staff.** Admins can add and remove door staff. A removed person loses access the next time they open a page.
- **7.7 Trusting another community.** An admin can let another community's approved members buy tickets to their events. It works one way. Ending it stops their access from then on, checked at the moment they buy, and drops them from scheduled announcements. A community can't trust itself or the same community twice, and there is a limit on how many it can trust.
- **7.8 Audit log.** Admins can search who did what and when, in their own community only. That covers removals, application reviews, door staff changes, broadcasts and similar actions. Old entries are deleted, and the log says how far back it goes.
- **7.9 Managing invite links.** Admins can name a link, set an expiry and a maximum number of uses, and pause, disable or delete it. They can see who used it. People who already joined stay until an admin removes them.
- **8.1 Starting a community.** Only platform admins can create one, and they can invite its first admin as they do, and more later. It starts as a draft. A web address already in use is refused.

### Marketing email

- **9.1 Announcements.** An organizer can schedule an email to people who opted in, in their own community and ones they trust. They see how many people it will reach, and can cancel it before it sends. If the audience is too large, it can't be scheduled.
- **9.2 Opens and clicks.** We record opens and clicks for each email, and organizers see the counts. Opens are an undercount, because some email apps block tracking.
- **9.3 Bounces and complaints.** Failed emails and spam complaints are recorded, so someone can look into them.

### Finding things without an account

None of these may leak operational data.

- **10.1 Community directory.** Anyone can browse the communities that chose to be listed, and their upcoming public events. An unlisted community can still be opened by direct link.
- **10.2 Public events.** Anyone can see a public event in full and buy a ticket. Events that aren't public stay hidden from people without access.
- **10.3 Public data for other sites.** Other sites can show our public events and communities. In a browser, that works only on sites we allow. They depend on it staying stable, and heavy use is limited.
