import {
  test,
  expect,
  createEnvironment,
  uniqueName,
} from './helpers/test-setup';
import {
  signInUser,
  waitForAuthenticatedDashboard,
} from './test-utils/auth-helpers';
import {api} from '@convex/_generated/api';
import {AccountComponentHarness} from '../src/app/features/auth/pages/account/account.component.harness';
import {LoginComponentHarness} from '../src/app/features/auth/pages/login/login.component.harness';

/**
 * E2E Tests for Account Management Page (/account)
 * - Change password (current -> new)
 * - Wrong current password rejected
 * - Profile updates persist (name - via user display if available)
 */
test.describe('Account Management', () => {
  test.describe('Password Change', () => {
    // NOTE: Signal Forms + Playwright fix verified working (zInput directive enables event detection).
    test('should change password successfully', async ({
      page,
      convexHelper,
    }) => {
      // Four sequential async operations (seed + login + form + re-login) need ample budget
      test.setTimeout(120_000);
      // 1. Seed a test user
      const accountSuffix = uniqueName('account-pwd-change')
        .replace(/\s+/g, '-')
        .toLowerCase();
      const testEmail = `${accountSuffix}@example.com`;
      const originalPassword = 'OriginalPassword123!';
      const newPassword = 'NewSecurePassword456!';

      await convexHelper.action(api.testing.users_node.seedUserAndGetTokens, {
        email: testEmail,
        password: originalPassword,
        name: 'Password Change Test User',
      });

      // 2. Login via UI (token injection doesn't work in E2E mode)
      await signInUser(page, testEmail, originalPassword);

      // 3. Navigate to account page
      await page.goto('/account');

      // Wait for the page to fully load (password form should be visible)
      const oldPwdInput = page.locator('input#oldPassword');
      await expect(oldPwdInput).toBeVisible({timeout: 15000});

      // 4. Fill the password change form via harness
      const env = createEnvironment(page);
      const harness = await env.getHarness(AccountComponentHarness);
      await harness.setOldPassword(originalPassword);
      await harness.setNewPassword(newPassword);
      await harness.setConfirmPassword(newPassword);

      // 5. Verify form is valid and submit button is enabled
      await expect
        .poll(() => harness.isPasswordSubmitEnabled(), {timeout: 5000})
        .toBe(true);

      // 6. Submit the form
      await harness.submitPassword();

      // 7. Password change now forces logout; verify we return to landing
      await expect(page).toHaveURL(/\/$/, {timeout: 15000});

      // 8. Verify new password works by logging in again
      await page.goto('/login');
      await expect(page.locator('app-login')).toBeVisible({timeout: 15000});
      const loginHarness = await createEnvironment(page).getHarness(
        LoginComponentHarness,
      );
      await loginHarness.setLoginEmail(testEmail);
      await loginHarness.setLoginPassword(newPassword);
      await loginHarness.submitLogin();

      // Should redirect to home on successful login
      await waitForAuthenticatedDashboard(page);
    });

    test('should reject wrong current password', async ({
      page,
      convexHelper,
    }) => {
      // Four sequential async operations need ample budget
      test.setTimeout(120_000);
      // 1. Seed a test user
      const testEmail = `account-pwd-wrong-${Date.now()}@example.com`;
      const originalPassword = 'CorrectPassword123!';
      const wrongPassword = 'WrongPassword999!';
      const newPassword = 'NewPassword456!';

      await convexHelper.action(api.testing.users_node.seedUserAndGetTokens, {
        email: testEmail,
        password: originalPassword,
        name: 'Wrong Password Test User',
      });

      // 2. Login via UI (token injection doesn't work in E2E mode)
      await signInUser(page, testEmail, originalPassword);

      // 3. Navigate to account page
      await page.goto('/account');

      // Wait for the page to fully load
      const oldPwdInput = page.locator('input#oldPassword');
      await expect(oldPwdInput).toBeVisible({timeout: 15000});

      // 4. Fill the password change form with WRONG current password via harness
      const env = createEnvironment(page);
      const harness = await env.getHarness(AccountComponentHarness);
      await harness.setOldPassword(wrongPassword);
      await harness.setNewPassword(newPassword);
      await harness.setConfirmPassword(newPassword);

      // 5. Verify the submit button is enabled (form is valid from validation perspective)
      await expect
        .poll(() => harness.isPasswordSubmitEnabled(), {timeout: 5000})
        .toBe(true);

      // 6. Submit the form
      await harness.submitPassword();

      // 7. Wait for the error message to appear (backend rejects wrong password)
      // The component displays passwordError() which contains the backend error message
      await expect
        .poll(() => harness.getPasswordError(), {timeout: 20000})
        .toMatch(/incorrect|invalid|wrong|failed/i);
    });
  });
});

test.describe('Profile Name Persistence', () => {
  test('should persist profile name after page reload', async ({
    page,
    convexHelper,
  }) => {
    // 1. Seed a test user
    const testEmail = `profile-persist-${Date.now()}@example.com`;
    const password = 'TestPassword123!';

    await convexHelper.action(api.testing.users_node.seedUserAndGetTokens, {
      email: testEmail,
      password,
      name: 'Initial Name',
    });

    // 2. Login via UI
    await signInUser(page, testEmail, password);

    // 3. Navigate to account page
    await page.goto('/account');

    // 4. Wait for profile form to load
    const nameInput = page.locator('input#profile-name');
    await expect(nameInput).toBeVisible({timeout: 15000});

    // 5. Create harness and verify initial name is loaded (wait for the effect to populate the form)
    const env = createEnvironment(page);
    const harness = await env.getHarness(AccountComponentHarness);
    await expect
      .poll(() => harness.getProfileNameValue(), {timeout: 10000})
      .toBe('Initial Name');

    // 6. Update the name via harness
    const newName = 'Updated Profile Name';
    await harness.setProfileName(newName);

    // 7. Click save via harness
    await expect
      .poll(() => harness.isProfileSubmitEnabled(), {timeout: 5000})
      .toBe(true);
    await harness.submitProfile();

    // 8. Wait for success message
    // TODO: Add data-testid="profile-success-message" to component template
    await expect(page.getByText(/profile updated/i)).toBeVisible({
      timeout: 10000,
    });

    // 9. Reload the page
    // Intentional reload: verifying profile changes persist across page loads
    await page.reload();

    // 10. Wait for profile form to load again
    await expect(nameInput).toBeVisible({timeout: 15000});

    // 11. Verify the name persisted — use Playwright locator (auto-reconnects after reload)
    await expect(nameInput).toHaveValue(newName, {timeout: 10000});
  });
});
