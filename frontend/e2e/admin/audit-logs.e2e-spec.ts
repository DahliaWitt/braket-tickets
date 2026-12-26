import {
  test,
  expect,
  uniqueName,
  createEnvironment,
} from '../helpers/test-setup';
import {api} from '@convex/_generated/api';
import {BraDatePickerComponentHarness} from '../../src/app/ui/components/composites/date-picker/date-picker.component.harness';

test.describe('Admin Audit Logs', () => {
  test.slow();

  test('should generate an audit log when an admin updates an event', async ({
    adminPage,
    convexHelper,
  }) => {
    // 1. Seed an organizer (required for community-admin routes) and an event
    const orgId = await convexHelper.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: uniqueName('Audit Log Org'),
      },
    );
    const eventTitle = uniqueName('Audit Log Test Event');
    await convexHelper.mutation(api.testing.events.seedEvent, {
      title: eventTitle,
      date: '2030-06-15T20:00:00.000Z',
      price: 1000,
      totalTickets: 50,
      status: 'draft',
      organizerId: orgId,
    });

    // 2. Navigate to event list and edit
    await adminPage.goto(`/community-admin/events?community=${orgId}`);

    const eventItem = adminPage
      .locator('[data-testid="event-entry"]:visible')
      .filter({hasText: eventTitle});
    await expect(eventItem).toBeVisible({timeout: 15000});
    await eventItem.getByRole('link', {name: /EDIT/i}).click();

    // Wait for form to load using #title (Signal Forms uses [field] with id attribute)
    // The editor shows a loading state first, so wait for the actual input
    await expect(adminPage.locator('#title')).toBeVisible({timeout: 15000});

    // Wait for form to be populated from backend
    await expect(adminPage.locator('#title')).toHaveValue(
      new RegExp(eventTitle),
      {
        timeout: 5000,
      },
    );

    // Wait for date picker to show a date (not placeholder)
    const datePickerEnv = createEnvironment(adminPage);
    const datePicker = await datePickerEnv.getHarness(
      BraDatePickerComponentHarness,
    );
    const displayText = await datePicker.getDisplayText();
    expect(displayText).not.toContain('Pick a date');

    // Wait for form to be fully interactive (title input populated + save button enabled)
    const saveButton = adminPage.locator('[data-testid="save-draft-btn"]');
    await expect(saveButton).toBeEnabled({timeout: 5000});

    // Clear and retype title using keyboard simulation for Signal Forms
    const titleInput = adminPage.locator('#title');
    await titleInput.click();
    await titleInput.selectText();
    const newTitle = `Updated Audit Event ${Date.now()}`;
    await titleInput.pressSequentially(newTitle, {delay: 10});
    await titleInput.blur();

    // Click save button
    await expect(saveButton).toBeEnabled({timeout: 5000});
    await saveButton.click();

    // Wait for success toast to appear (confirms save completed)
    // Seeded event is a draft → saving produces "Draft saved successfully"
    await expect(adminPage.getByText(/draft saved/i)).toBeVisible({
      timeout: 10000,
    });

    // 3. Verify Audit Log entry appears in the UI
    // Pass organizerId as query param so the community context selects the correct org
    await adminPage.goto(`/community-admin/audit-log?community=${orgId}`);
    // Desktop table rows are inside div.hidden.md:block; scope to avoid strict-mode violation
    // with the duplicate mobile rows (both share data-testid="audit-log-row")
    const desktopTable = adminPage.locator('div.hidden.md\\:block');
    const updateRow = desktopTable
      .locator('[data-testid="audit-log-row"]')
      .filter({hasText: newTitle});
    await expect(updateRow).toBeVisible({timeout: 15000});
    await expect(updateRow).toContainText(/updated event/i);
  });
});
