import {
  test,
  expect,
  uniqueName,
  type ConvexHelper,
} from '../helpers/test-setup';
import {getHarnessWhenVisible} from '../helpers/harness-helpers';
import {signInUser} from '../test-utils/auth-helpers';
import {api} from '@convex/_generated/api';
import {Id} from '@convex/_generated/dataModel';
import {EventDetailsHarness} from '../../src/app/features/tickets/pages/event-details/event-details.component.harness';
import {CheckoutSidebarHarness} from '../../src/app/features/tickets/components/checkout-sidebar/checkout-sidebar.component.harness';

/**
 * Per-tier visibility, through the buyer's eyes. One public event with three
 * tiers:
 * - `open`: follows the event, anyone can buy it.
 * - `members`: `public_viewable`, so everyone sees it but only vetted members
 *   buy it. Free, so a member can get a ticket without a card.
 * - `backroom`: `private`, so only vetted members see it at all.
 *
 * A third test seeds its own event to cover the dead end where nothing a
 * visitor can see is left on sale. convexHelper only seeds; every assertion
 * is on the page.
 */
test.describe('Ticket tier visibility', () => {
  /**
   * Tier names render with a CSS text-transform, and Playwright reads the
   * rendered text, so compare case-insensitively.
   */
  async function tierNamesLowercase(
    checkout: CheckoutSidebarHarness,
  ): Promise<string[]> {
    return (await checkout.getTierNames()).map((name) => name.toLowerCase());
  }

  async function seedTieredEvent(convexHelper: ConvexHelper): Promise<{
    eventId: Id<'events'>;
    eventTitle: string;
    organizerId: Id<'organizers'>;
  }> {
    const eventTitle = uniqueName('E2E Tier Visibility');
    const organizerId = await convexHelper.mutation(
      api.testing.communities.seedOrganizer,
      {name: uniqueName('Tier Visibility Org')},
    );
    const eventId = await convexHelper.mutation(api.testing.events.seedEvent, {
      title: eventTitle,
      date: new Date(2030, 2, 14).toISOString(),
      totalTickets: 50,
      status: 'published',
      visibility: 'public',
      organizerId,
      maxTicketsPerUser: 2,
      ticketTiers: [
        {
          id: 'open',
          name: 'Open',
          pricing: {kind: 'fixed', priceCents: 1500},
        },
        {
          id: 'members',
          name: 'Members',
          pricing: {kind: 'fixed', priceCents: 0},
          visibility: 'public_viewable',
        },
        {
          id: 'backroom',
          name: 'Backroom',
          pricing: {kind: 'fixed', priceCents: 4000},
          visibility: 'private',
        },
      ],
    });
    return {eventId, eventTitle, organizerId};
  }

  test('a signed-out visitor sees the open and vetted-only tiers, not the hidden one, with one sign-in step', async ({
    page,
    convexHelper,
  }) => {
    const {eventId, eventTitle} = await seedTieredEvent(convexHelper);
    const guestEmail = `tier-guest-${uniqueName('g').replace(/\s+/g, '-').toLowerCase()}@example.com`;

    await page.goto(`/events/${eventId}`);
    const eventDetails = await getHarnessWhenVisible(page, EventDetailsHarness);
    await expect
      .poll(() => eventDetails.getEventTitle(), {timeout: 20000})
      .toBe(eventTitle);
    await expect
      .poll(() => eventDetails.isGetTicketsButtonVisible(), {timeout: 20000})
      .toBe(true);
    expect(await eventDetails.isVettedTiersGateVisible()).toBe(false);

    await eventDetails.clickGetTickets();
    const checkout = await getHarnessWhenVisible(
      page,
      CheckoutSidebarHarness,
      15000,
      'attached',
    );

    // The email step already says some rates need a vetted sign-in.
    await expect
      .poll(() => checkout.isGuestVettedHintVisible(), {timeout: 10000})
      .toBe(true);
    await checkout.setGuestEmail(guestEmail);
    await checkout.submitGuestEmail();

    await expect
      .poll(() => tierNamesLowercase(checkout), {timeout: 15000})
      .toEqual(['open', 'members']);
    expect(await checkout.isTierVisible('backroom')).toBe(false);

    expect(await checkout.isTierSelected('open')).toBe(true);
    expect(await checkout.isTierVettedLocked('members')).toBe(true);
    expect(await checkout.isTierDisabled('members')).toBe(true);
    expect(await checkout.getTierPriceText('members')).toBe('Free');
    expect(await checkout.isTierPriceStruckThrough('members')).toBe(false);

    expect(await checkout.getLockedTiersNoteText()).toBe(
      'the Members rate is for vetted community members',
    );
    expect(await checkout.countVettingSignInLinks()).toBe(1);
    const signInHref = await checkout.getCheckoutVettingSignInHref();
    expect(signInHref).not.toBeNull();
    const returnUrl = new URL(signInHref!, 'http://localhost').searchParams.get(
      'returnUrl',
    );
    expect(returnUrl).toContain(`/events/${eventId}`);
    // The locked card stays focusable but is `aria-disabled`, so it cannot
    // take the selection from the open tier; `isTierDisabled` above checks
    // that state, and the component spec covers that clicking it does nothing.
  });

  test('a vetted member sees every tier marked and gets a ticket in the vetted-only tier', async ({
    page,
    convexHelper,
  }) => {
    const {eventId, eventTitle, organizerId} =
      await seedTieredEvent(convexHelper);
    const nonce = uniqueName('member').replace(/\s+/g, '-').toLowerCase();
    const email = `tier-member-${nonce}@example.com`;
    const password = 'TierMember123!';

    const member = await convexHelper.action(
      api.testing.users_node.seedUserAndGetTokens,
      {email, password, name: `Tier Member ${nonce}`},
    );
    await convexHelper.mutation(
      api.testing.applications.seedApprovedApplication,
      {userId: member.userId as Id<'users'>, organizerId},
    );

    await signInUser(page, email, password);
    await page.goto(`/events/${eventId}`);
    const eventDetails = await getHarnessWhenVisible(page, EventDetailsHarness);
    await expect
      .poll(() => eventDetails.getEventTitle(), {timeout: 20000})
      .toBe(eventTitle);
    await eventDetails.clickGetTickets();

    const checkout = await getHarnessWhenVisible(
      page,
      CheckoutSidebarHarness,
      15000,
      'attached',
    );
    await expect
      .poll(() => tierNamesLowercase(checkout), {timeout: 15000})
      .toEqual(['open', 'members', 'backroom']);

    expect(await checkout.isTierVettedGranted('open')).toBe(false);
    expect(await checkout.isTierVettedGranted('members')).toBe(true);
    expect(await checkout.isTierVettedGranted('backroom')).toBe(true);
    expect(await checkout.isTierVettedLocked('members')).toBe(false);
    expect(await checkout.isLockedTiersNoteVisible()).toBe(false);

    await checkout.selectTier('members');
    await expect
      .poll(() => checkout.isTierSelected('members'), {timeout: 10000})
      .toBe(true);
    await expect
      .poll(() => checkout.isFreeTicketEnabled(), {timeout: 10000})
      .toBe(true);

    await checkout.claimFreeTicket();
    await expect
      .poll(async () => (await checkout.getHostText()).toLowerCase(), {
        timeout: 15000,
      })
      .toContain('ticket claimed');
    expect(await checkout.isViewTicketsVisible()).toBe(true);
  });

  test('a signed-out visitor whose only visible rate stopped selling sees sales ended and no buy button', async ({
    page,
    convexHelper,
  }) => {
    // The rate open to everyone has its sales stopped; a rate hidden from
    // the visitor still has stock. The page must read as ended for them, not
    // offer a checkout with nothing to pick.
    const eventTitle = uniqueName('E2E Tier Visibility Ended');
    const organizerId = await convexHelper.mutation(
      api.testing.communities.seedOrganizer,
      {name: uniqueName('Tier Visibility Ended Org')},
    );
    const eventId = await convexHelper.mutation(api.testing.events.seedEvent, {
      title: eventTitle,
      date: new Date(2030, 2, 14).toISOString(),
      totalTickets: 50,
      status: 'published',
      visibility: 'public',
      organizerId,
      maxTicketsPerUser: 2,
      ticketTiers: [
        {
          id: 'open',
          name: 'Open',
          pricing: {kind: 'fixed', priceCents: 1500},
          salesStopped: true,
        },
        {
          id: 'backroom',
          name: 'Backroom',
          pricing: {kind: 'fixed', priceCents: 4000},
          visibility: 'private',
        },
      ],
    });

    await page.goto(`/events/${eventId}`);
    const eventDetails = await getHarnessWhenVisible(page, EventDetailsHarness);
    await expect
      .poll(() => eventDetails.getEventTitle(), {timeout: 20000})
      .toBe(eventTitle);
    await expect
      .poll(() => eventDetails.isSalesEndedBannerVisible(), {timeout: 20000})
      .toBe(true);
    expect(await eventDetails.isGetTicketsButtonVisible()).toBe(false);
    expect(await eventDetails.isVettedTiersGateVisible()).toBe(false);
    expect(await eventDetails.isNoTicketsOnSaleVisible()).toBe(false);
  });
});
