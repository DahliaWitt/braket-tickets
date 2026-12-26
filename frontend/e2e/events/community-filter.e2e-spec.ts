import {test, expect, uniqueName} from '../helpers/test-setup';
import {api} from '@convex/_generated/api';

test.describe('Events — Community Filter (BRA-178 Regression)', () => {
  test('public community event-card More Info opens the selected event detail page', async ({
    page,
    convexHelper,
  }) => {
    const orgName = uniqueName('More Info Community');
    const slug = uniqueName('more-info-community').replace(/\s/g, '-');
    const eventTitle = uniqueName('More Info Event');

    const orgId = await convexHelper.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: orgName,
        slug,
        isPublicDirectory: true,
      },
    );

    const eventId = await convexHelper.mutation(api.testing.events.seedEvent, {
      title: eventTitle,
      date: new Date(2030, 11, 22).toISOString(),
      price: 1500,
      totalTickets: 100,
      status: 'published',
      visibility: 'public',
      organizerId: orgId,
    });

    await page.goto(`/communities/${slug}`);

    // The header names the community instead of 'UNKNOWN COMMUNITY'.
    await expect(page.getByRole('heading', {level: 1})).toContainText(orgName, {
      ignoreCase: true,
      timeout: 15000,
    });

    const eventCard = page
      .locator('[data-testid="community-event-card"]')
      .filter({
        hasText: eventTitle,
      });
    await expect(eventCard).toBeVisible({timeout: 15000});

    await eventCard.getByTestId('event-card-more-info').click();

    await expect(page).toHaveURL(new RegExp(`/events/${eventId}(?:[?#].*)?$`), {
      timeout: 10000,
    });
    await expect(
      page.getByRole('heading', {level: 1, name: eventTitle}),
    ).toBeVisible({
      timeout: 15000,
    });
  });
});
