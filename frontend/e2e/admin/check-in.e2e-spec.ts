import {
  test,
  expect,
  uniqueName,
  createEnvironment,
} from '../helpers/test-setup';
import {api} from '@convex/_generated/api';
import {Id} from '@convex/_generated/dataModel';
import {CheckInComponentHarness} from '../../src/app/features/admin/pages/check-in/check-in.component.harness';
import {BraAlertDialogHarness} from '../../src/app/ui/components/composites/alert-dialog/alert-dialog.component.harness';
import {getHarnessWhenVisible} from '../helpers/harness-helpers';

/**
 * E2E Tests for Check-In Flow (UI-focused)
 *
 * Tests the check-in page UI: event selection, filtering, tier/type display,
 * and status badges. Backend check-in logic (success, errors, audit) is
 * covered by Convex unit tests (backend/convex/events/check_in.test.ts).
 */
test.describe('Check-In Flow', () => {
  test.slow();

  test.describe('Status Display', () => {
    test(
      'guest types are displayed correctly',
      {tag: '@smoke'},
      async ({adminPage, convexHelper}) => {
      const eventTitle = uniqueName('Guest Types Event');
      const guestTypesOrgId = await convexHelper.mutation(
        api.testing.communities.seedOrganizer,
        {
          name: uniqueName('Guest Types Org'),
        },
      );
      const eventId = await convexHelper.mutation(
        api.testing.events.seedEvent,
        {
          title: eventTitle,
          date: '2030-08-03',
          price: 2000,
          totalTickets: 100,
          status: 'published',
          organizerId: guestTypesOrgId,
        },
      );

      // Seed different guest types
      await convexHelper.mutation(api.testing.guests.seedGuest, {
        eventId: eventId as Id<'events'>,
        name: 'Regular Guest',
        type: 'guest',
      });

      await convexHelper.mutation(api.testing.guests.seedGuest, {
        eventId: eventId as Id<'events'>,
        name: 'Artist Guest Person',
        type: 'artist guest',
      });

      await convexHelper.mutation(api.testing.guests.seedGuest, {
        eventId: eventId as Id<'events'>,
        name: 'Staff Member',
        type: 'staff',
      });

      // Note: /admin/check-in redirects to /scanner, so navigate directly to /scanner
      await adminPage.goto('/scanner');
      await expect(
        adminPage.getByRole('heading', {name: 'Check-In'}),
      ).toBeVisible();
      const guestTypesHarness = await createEnvironment(adminPage).getHarness(
        CheckInComponentHarness,
      );
      await expect(
        adminPage.locator('select[aria-label="Select event"] option', {
          hasText: eventTitle,
        }),
      ).toBeAttached({timeout: 10000});
      await guestTypesHarness.selectEventByLabel(eventTitle);
      // Switch to Guestlist tab via native Playwright click (CDK tab.click() unreliable in zoneless)
      await adminPage.getByRole('tab', {name: /Guestlist/i}).click();
      await expect(
        adminPage.getByRole('tab', {name: /Guestlist/i}),
      ).toHaveAttribute('aria-selected', 'true', {timeout: 10000});

      // Wait for guestlist data to load — guest entries are rendered outside the loading-state panel div
      await expect(
        adminPage.locator('[data-testid="buyer-entry"]').first(),
      ).toBeVisible({
        timeout: 20000,
      });

      // Verify each guest type badge is shown (filter to exact matches)
      await expect(
        adminPage.locator('span').filter({hasText: /^guest$/}),
      ).toBeVisible({
        timeout: 15000,
      });
      await expect(
        adminPage.locator('span').filter({hasText: /^artist guest$/}),
      ).toBeVisible({
        timeout: 15000,
      });
      await expect(
        adminPage.locator('span').filter({hasText: /^staff$/}),
      ).toBeVisible({
        timeout: 15000,
      });
    });

    test('different ticket tiers are displayed correctly', async ({
      adminPage,
      convexHelper,
    }) => {
      const eventTitle = uniqueName('Tier Display Event');
      const tierDisplayOrgId = await convexHelper.mutation(
        api.testing.communities.seedOrganizer,
        {
          name: uniqueName('Tier Display Org'),
        },
      );
      const eventId = await convexHelper.mutation(
        api.testing.events.seedEvent,
        {
          title: eventTitle,
          date: '2030-11-01',
          price: 2000,
          totalTickets: 100,
          status: 'published',
          organizerId: tierDisplayOrgId,
        },
      );

      // Create users for each tier
      const regularUser = await convexHelper.mutation(
        api.testing.users.createUserDirectly,
        {
          email: `regular-tier-${Date.now()}@test.com`,
          name: 'Regular Tier User',
        },
      );

      const supporterUser = await convexHelper.mutation(
        api.testing.users.createUserDirectly,
        {
          email: `supporter-tier-${Date.now()}@test.com`,
          name: 'Supporter Tier User',
        },
      );

      const notaflofUser = await convexHelper.mutation(
        api.testing.users.createUserDirectly,
        {
          email: `notaflof-tier-${Date.now()}@test.com`,
          name: 'Notaflof Tier User',
        },
      );

      await convexHelper.mutation(api.testing.tickets.seedTicket, {
        userId: regularUser as Id<'users'>,
        eventId: eventId as Id<'events'>,
        status: 'valid',
        tier: 'regular',
        trustSource: 'open_access',
      });

      await convexHelper.mutation(api.testing.tickets.seedTicket, {
        userId: supporterUser as Id<'users'>,
        eventId: eventId as Id<'events'>,
        status: 'valid',
        tier: 'supporter',
        trustSource: 'open_access',
      });

      await convexHelper.mutation(api.testing.tickets.seedTicket, {
        userId: notaflofUser as Id<'users'>,
        eventId: eventId as Id<'events'>,
        status: 'valid',
        tier: 'notaflof',
        trustSource: 'open_access',
      });

      // Note: /admin/check-in redirects to /scanner, so navigate directly to /scanner
      await adminPage.goto('/scanner');
      await expect(
        adminPage.getByRole('heading', {name: 'Check-In'}),
      ).toBeVisible();
      const tierDisplayHarness = await createEnvironment(adminPage).getHarness(
        CheckInComponentHarness,
      );
      await expect(
        adminPage.locator('select[aria-label="Select event"] option', {
          hasText: eventTitle,
        }),
      ).toBeAttached({timeout: 10000});
      await tierDisplayHarness.selectEventByLabel(eventTitle);

      // Verify tier badges are displayed (filter to exact matches)
      await expect(
        adminPage.locator('span').filter({hasText: /^regular$/}),
      ).toBeVisible({
        timeout: 15000,
      });
      await expect(
        adminPage.locator('span').filter({hasText: /^supporter$/}),
      ).toBeVisible();
      await expect(
        adminPage.locator('span').filter({hasText: /^notaflof$/}),
      ).toBeVisible();
    });
  });

  test.describe('Check-in actions', () => {
    test('admin can confirm and undo a native ticket check-in', async ({
      adminPage,
      convexHelper,
    }) => {
      const eventTitle = uniqueName('Undo Check-in Event');
      const holderName = uniqueName('Undo Check-in Holder');
      const holderEmail = `${uniqueName('undo-holder')
        .replace(/\s+/g, '-')
        .toLowerCase()}@test.com`;
      const organizerId = await convexHelper.mutation(
        api.testing.communities.seedOrganizer,
        {name: uniqueName('Undo Check-in Org')},
      );
      const eventId = await convexHelper.mutation(
        api.testing.events.seedEvent,
        {
          title: eventTitle,
          date: '2030-08-15',
          price: 2000,
          totalTickets: 50,
          status: 'published',
          organizerId,
        },
      );
      const userId = await convexHelper.mutation(
        api.testing.users.createUserDirectly,
        {email: holderEmail, name: holderName},
      );
      await convexHelper.mutation(api.testing.tickets.seedTicket, {
        userId: userId as Id<'users'>,
        eventId: eventId as Id<'events'>,
        status: 'valid',
        tier: 'regular',
        trustSource: 'open_access',
      });

      await adminPage.goto('/scanner');
      const checkIn = await getHarnessWhenVisible(
        adminPage,
        CheckInComponentHarness,
        15000,
        'attached',
      );
      await checkIn.selectEventByLabel(eventTitle);

      await expect
        .poll(() => checkIn.getCheckInButtonLabels(), {timeout: 15000})
        .toHaveLength(1);
      await checkIn.clickCheckInOnItem(0);
      await expect
        .poll(
          async () =>
            (await checkIn.getManualFeedbackText())?.toLowerCase() ?? null,
          {timeout: 15000},
        )
        .toContain('ticket checked in');
      await expect
        .poll(() => checkIn.getTicketRevertButtonLabels(), {timeout: 15000})
        .toHaveLength(1);

      await checkIn.clickTicketRevertOnItem(0);
      const confirmation = await getHarnessWhenVisible(
        adminPage,
        BraAlertDialogHarness,
        15000,
        'attached',
      );
      expect((await confirmation.getTitleText())?.toLowerCase()).toContain(
        'undo check-in?',
      );
      expect((await confirmation.getOkText())?.toLowerCase()).toBe(
        'undo check-in',
      );
      await confirmation.clickOk();

      await expect
        .poll(
          async () =>
            (await checkIn.getManualFeedbackText())?.toLowerCase() ?? null,
          {timeout: 15000},
        )
        .toContain('check-in undone. ticket is valid again.');
      await expect
        .poll(() => checkIn.getTicketRevertButtonLabels(), {timeout: 15000})
        .toHaveLength(0);
      await expect
        .poll(() => checkIn.getCheckInButtonLabels(), {timeout: 15000})
        .toHaveLength(1);
    });
  });
});
