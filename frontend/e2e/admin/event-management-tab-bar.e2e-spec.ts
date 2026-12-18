import {test, expect, uniqueName} from '../helpers/test-setup';
import {api} from '@convex/_generated/api';
import {EventManagementHarness} from '../../src/app/features/admin/pages/event-management/event-management.harness';
import {getHarnessWhenVisible} from '../helpers/harness-helpers';

/**
 * The tab bar scrolls sideways on narrow screens (`overflow-x-auto`), and that
 * makes the browser treat `overflow-y` as `auto` too. Anything that reaches
 * past the bar's bottom edge then turns it into a vertical scroller: scrolling
 * over the tabs nudges the bar by a pixel instead of scrolling the page. Each
 * tab's `-mb-px` used to do this. Layout only exists in a real browser, so
 * this check lives here rather than in the jsdom unit spec.
 */
test.describe('Event management tab bar', () => {
  test('does not scroll vertically', async ({adminPage, convexHelper}) => {
    const orgId = await convexHelper.mutation(
      api.testing.communities.seedOrganizer,
      {name: uniqueName('Tab Bar Org')},
    );
    const eventId = await convexHelper.mutation(api.testing.events.seedEvent, {
      title: uniqueName('Tab Bar Event'),
      date: new Date(Date.now() + 86400000).toISOString(),
      price: 2000,
      totalTickets: 50,
      status: 'published',
      organizerId: orgId,
    });

    await adminPage.goto(`/community-admin/events/${eventId}/manage`);
    const harness = await getHarnessWhenVisible(
      adminPage,
      EventManagementHarness,
      15000,
      'attached',
    );
    await harness.clickTab('resale');

    await expect.poll(() => harness.getTabBarVerticalOverflow()).toBe(0);
  });
});
