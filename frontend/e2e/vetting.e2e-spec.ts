import {
  test,
  expect,
  uniqueName,
  createEnvironment,
} from './helpers/test-setup';
import {
  signInUser,
  waitForAuthenticatedDashboard,
} from './test-utils/auth-helpers';
import {api} from '@convex/_generated/api';
import {VettingComponentHarness} from '../src/app/features/vetting/pages/vetting/vetting.component.harness';
import {DashboardComponentHarness} from '../src/app/features/dashboard/pages/dashboard/dashboard.component.harness';
import {BraDialogHarness} from '../src/app/ui/components/composites/dialog/dialog.component.harness';
import type {Page} from '@playwright/test';

/**
 * Helper to seed a community with vetting questions for vetting tests.
 */
type ConvexHelper = Parameters<Parameters<typeof test>[2]>[0]['convexHelper'];

async function seedCommunityWithVettingQuestions(convexHelper: ConvexHelper) {
  const orgId = await convexHelper.mutation(
    api.testing.communities.seedOrganizer,
    {
      name: uniqueName('Vetting Org'),
      codeOfConduct:
        'Be excellent to each other. Consent is mandatory and harassment is not tolerated.',
      vettingQuestions: [
        {
          id: 'referral',
          question: 'Who referred you or how did you find us?',
          type: 'text' as const,
          required: true,
        },
        {
          id: 'whyJoin',
          question: 'Why do you want to join?',
          type: 'long_text' as const,
          required: true,
        },
        {
          id: 'socials',
          question: 'Socials / Links (Optional)',
          type: 'text' as const,
          required: false,
        },
      ],
    },
  );
  return orgId;
}

/**
 * Gets the VettingComponentHarness after waiting for the component to be visible.
 * In zoneless Angular, getHarness() doesn't wait for elements to render, so we need
 * to explicitly wait for the host element to be visible first.
 */
async function getVettingHarness(page: Page): Promise<VettingComponentHarness> {
  await page.locator('app-vetting').waitFor({state: 'visible', timeout: 10000});
  const env = createEnvironment(page);
  return env.getHarness(VettingComponentHarness);
}

/**
 * E2E Tests for CUJ 4: Vetting Application Flow
 * Uses VettingComponentHarness for stable, maintainable selectors.
 */
test.describe('Vetting Application Flow', () => {
  test('should show pending status immediately after submitting vetting form and prevent duplicate submission', async ({
    page,
    convexHelper,
  }) => {
    const orgId = await seedCommunityWithVettingQuestions(convexHelper);
    const testEmail = `vetting-flow-${Date.now()}@example.com`;
    const testPassword = 'VettingTestPassword123!';

    await convexHelper.action(api.testing.users_node.seedUserAndGetTokens, {
      email: testEmail,
      password: testPassword,
      name: 'Vetting Flow Test User',
    });

    await signInUser(page, testEmail, testPassword);
    await page.goto('/vetting/' + orgId);
    await expect(page).toHaveURL(new RegExp(`/vetting/${orgId}`), {
      timeout: 10000,
    });

    const harness = await getVettingHarness(page);
    await expect
      .poll(() => harness.isCodeOfConductButtonVisible(), {timeout: 15000})
      .toBe(true);

    await harness.setReferral('My friend Alice referred me');
    await harness.setWhyJoin(
      'I am passionate about this community and want to contribute to its growth and success!',
    );

    // Reading the policy must leave consent unchecked.
    const env = createEnvironment(page);
    const link = await harness.getConductLink();
    await link.click();
    await expect.poll(() => env.hasHarness(BraDialogHarness)).toBe(true);
    const dialog = await env.getHarness(BraDialogHarness);
    await expect
      .poll(() => dialog.getContentText())
      .toContain('Be excellent to each other.');
    await dialog.clickOk();
    await expect.poll(() => env.hasHarness(BraDialogHarness)).toBe(false);
    await expect.poll(() => harness.isConductChecked()).toBe(false);
    await expect.poll(() => harness.isSubmitDisabled()).toBe(true);
    await harness.toggleConduct();

    // Assert submit is enabled before clicking
    await expect
      .poll(() => harness.isSubmitDisabled(), {timeout: 5000})
      .toBe(false);
    await harness.submit();

    // After submission, user is redirected to home
    await waitForAuthenticatedDashboard(page);

    // On home page, pending status appears in the community cell
    await page
      .locator('app-dashboard')
      .waitFor({state: 'visible', timeout: 10000});
    const dashboardEnv = createEnvironment(page);
    const dashboardHarness = await dashboardEnv.getHarness(
      DashboardComponentHarness,
    );
    await expect
      .poll(() => dashboardHarness.isApplicationStatusVisible(), {
        timeout: 10000,
      })
      .toBe(true);

    // Revisiting the vetting page shows pending state instead of the form
    await page.goto('/vetting/' + orgId);
    const harness2 = await getVettingHarness(page);
    await expect
      .poll(() => harness2.isPendingStateVisible(), {timeout: 15000})
      .toBe(true);
    await expect(page).toHaveURL(/\/vetting/, {timeout: 5000});
  });
});
