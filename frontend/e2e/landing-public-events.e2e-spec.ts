import {test, expect, uniqueName} from './helpers/test-setup';
import {api} from '@convex/_generated/api';
import {EventDetailsPage} from './helpers/event-details-page';

/**
 * E2E Tests for Landing Page — Public Events
 * Uses the LandingPage harness adapter for stable, maintainable selectors.
 */
test.describe('Landing Page — Public Events', () => {
  test('event card navigates to event detail', async ({
    page,
    convexHelper,
    landingPage,
  }) => {
    const title = uniqueName('E2E Nav Event');

    const orgId = await convexHelper.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: uniqueName('Nav Org'),
        isPlatformOrganizer: true,
      },
    );
    const eventId = await convexHelper.mutation(api.testing.events.seedEvent, {
      title,
      // Use the earliest date so this event is always the featured (first)
      // event on the landing page, regardless of other parallel test data
      date: new Date(Date.now() + 3_600_000).toISOString(),
      price: 1000,
      totalTickets: 50,
      status: 'published',
      visibility: 'public',
      organizerId: orgId,
    });

    await landingPage.goto();
    await landingPage.waitForReady();

    await landingPage.expectEventVisible(title);
    await landingPage.clickEvent(title);

    await page.waitForURL(`**/events/${eventId}`, {timeout: 10000});
    const eventDetailsPage = new EventDetailsPage(page);
    await eventDetailsPage.expectSiteHeaderVisible();
    await expect(page.getByRole('heading', {level: 1})).toBeVisible({
      timeout: 10000,
    });
  });
});
