import {
  test,
  expect,
  uniqueName,
  createEnvironment,
} from './helpers/test-setup';
import {api} from '@convex/_generated/api';
import {Id} from '@convex/_generated/dataModel';
import {UnsubscribeHarness} from '../src/app/features/legal/pages/unsubscribe/unsubscribe.harness';

/**
 * E2E Tests for BRA-60: Marketing Email Unsubscribe & Preferences
 */
test.describe('Marketing Email Announcement', () => {
  test('unsubscribe page shows confirmation after token redirect', async ({
    page,
    convexHelper,
  }) => {
    // Seed a user, org, and preference with a known token
    const token = `e2e-unsub-${Date.now()}-${Math.random().toString(36).slice(2)}`;

    const {userId} = await convexHelper.action(
      api.testing.users_node.seedUserAndGetTokens,
      {
        email: `unsub-${Date.now()}@test.com`,
        password: 'TestPassword123!',
        name: 'Unsub Test User',
      },
    );

    const orgId = await convexHelper.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: uniqueName('Unsub Org'),
      },
    );

    await convexHelper.mutation(api.testing.marketing.seedMarketingPreference, {
      userId: userId as Id<'users'>,
      organizerId: orgId,
      optedIn: true,
      unsubToken: token,
    });

    // Navigate to the Convex HTTP unsubscribe endpoint — it will redirect to the Angular app
    const convexSiteUrl = (
      process.env['CONVEX_SITE_URL'] || 'http://127.0.0.1:3211'
    ).replace(/\/$/, '');

    await page.goto(
      `${convexSiteUrl}/api/unsubscribe?token=${encodeURIComponent(token)}`,
    );

    // The HTTP endpoint redirects to /unsubscribe?token=...&done=true
    await expect(page).toHaveURL(/\/unsubscribe.*done=true/, {timeout: 10000});

    // Wait for the lazy-loaded component to be visible before acquiring the harness.
    // CDK harness locatorFor() does a single snapshot DOM query with no retry.
    await expect(page.locator('app-unsubscribe')).toBeVisible({timeout: 10000});

    const unsubHarness =
      await createEnvironment(page).getHarness(UnsubscribeHarness);
    await expect
      .poll(() => unsubHarness.isConfirmationVisible(), {timeout: 10000})
      .toBe(true);
  });

  test('unsubscribe all skips admin communities', async ({
    adminPage,
    convexHelper,
  }) => {
    const adminOrgName = uniqueName('Admin Unsub Org');
    const regularOrgName = uniqueName('Regular Unsub Org');

    const adminOrgId = await convexHelper.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: adminOrgName,
      },
    );
    const regularOrgId = await convexHelper.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: regularOrgName,
      },
    );

    const adminUser = await convexHelper.query(api.testing.users.getByEmail, {
      email: 'global-admin@example.com',
    });
    if (!adminUser) throw new Error('Admin user not found');

    // Seed all data BEFORE navigating
    await convexHelper.mutation(api.testing.communities.seedCommunityAdmin, {
      userId: adminUser._id,
      organizerId: adminOrgId,
      grantedBy: adminUser._id,
    });

    await convexHelper.mutation(api.testing.marketing.seedMarketingPreference, {
      userId: adminUser._id,
      organizerId: regularOrgId,
      optedIn: true,
      unsubToken: `e2e-unsub-reg-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    });

    await adminPage.goto('/account');
    await expect(adminPage.getByTestId('email-preferences-card')).toBeVisible({
      timeout: 10000,
    });

    const adminToggle = adminPage.getByTestId(`pref-toggle-${adminOrgId}`);
    await expect(adminToggle).toBeVisible({timeout: 15000});
    await expect(adminToggle).toBeDisabled();
    await expect(
      adminPage.getByTestId(`pref-toggle-${regularOrgId}`),
    ).toBeVisible({timeout: 15000});

    // Dismiss any toast before clicking unsubscribe
    await adminPage.keyboard.press('Escape');

    // Click unsubscribe all
    const unsubBtn = adminPage.getByRole('button', {
      name: /unsubscribe from all/i,
    });
    await expect(unsubBtn).toBeVisible({timeout: 5000});
    await unsubBtn.click();

    // Admin community stays ADMIN, regular community goes OFF
    await expect(
      adminPage.getByTestId(`pref-toggle-label-${adminOrgId}`),
    ).toHaveText(/ADMIN/i);
    await expect(
      adminPage.getByTestId(`pref-toggle-label-${regularOrgId}`),
    ).toHaveText(/OFF/i, {timeout: 10000});
  });
});
