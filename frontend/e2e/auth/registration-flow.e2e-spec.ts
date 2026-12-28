import {createEnvironment, test, expect} from '../helpers/test-setup';
import {LoginComponentHarness} from '../../src/app/features/auth/pages/login/login.component.harness';
import {api} from '@convex/_generated/api';
import {LoginPage} from '../page-objects/login.page';
import {EmailHarness} from '../helpers/email-harness';
import {waitForAuthenticatedDashboard} from '../test-utils/auth-helpers';

test.describe('Registration Flow', () => {
  /**
   * Helper to navigate to the registration tab
   */
  async function goToRegistrationForm(loginPage: LoginPage) {
    await loginPage.goto();
    await loginPage.waitForReady();
    await loginPage.switchToRegister();
    await expect(loginPage.host().locator('#register-name')).toBeVisible();
  }

  test.describe('Valid Registration', () => {
    test(
      'should create user with valid registration data',
      {tag: '@smoke'},
      async ({page, loginPage, convexHelper}, testInfo) => {
        testInfo.setTimeout(120_000);
        const emailHarness = new EmailHarness(page, convexHelper);
        const testEmail = `register-valid-${Date.now()}-${Math.floor(Math.random() * 100000)}@example.com`;
        const testPassword = 'ValidPassword123!';
        const testName = `Test User ${Date.now()}`;

        await goToRegistrationForm(loginPage);

        // Fill registration form with valid data
        await loginPage.setRegisterName(testName);
        await loginPage.setRegisterEmail(testEmail);
        await loginPage.setRegisterPassword(testPassword);
        await loginPage.setRegisterPasswordConfirm(testPassword);

        // Check terms checkbox (required for form submission)
        await loginPage.acceptRegisterTerms();

        // Submit registration
        await loginPage.submitRegister();

        // Verify success message appears (email verification sent)
        await expect(loginPage.authMessage()).toContainText(
          /verification.*email|check.*email/i,
          {
            timeout: 15000,
          },
        );

        await emailHarness.navigateToLatestEmail(
          testEmail,
          /verify your email/i,
          {
            timeoutMs: 60000,
          },
        );
        await emailHarness.expectText(/almost done|one quick check/i);
        const verifyLink = await emailHarness.clickLink(
          /yep,\s*this is my email/i,
        );
        const verifyToken =
          new URL(verifyLink).searchParams.get('token') ??
          new URL(verifyLink).searchParams.get('code');
        expect(verifyToken).toBeTruthy();

        await page.goto(
          `/confirm/verification?token=${encodeURIComponent(verifyToken!)}`,
        );
        await waitForAuthenticatedDashboard(page);
      },
    );

    test(
      'should preserve an admin invite returnUrl through signup, verification, and redemption',
      {tag: '@smoke'},
      async ({page, loginPage, convexHelper}, testInfo) => {
        testInfo.setTimeout(180_000);
        const emailHarness = new EmailHarness(page, convexHelper);
        const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
        const rootEmail = `invite-root-${suffix}@example.com`;
        const inviteEmail = `invite-register-${suffix}@example.com`;
        const invitePassword = 'ValidPassword123!';
        const communityName = `Invite Signup ${suffix}`;
        const token = `invite-signup-${suffix}`;

        const rootAdminId = await convexHelper.mutation(
          api.testing.users.createUserDirectly,
          {
            email: rootEmail,
            name: 'Invite Root Admin',
            isRootAdmin: true,
            authEmailVerified: true,
            termsAcceptedAt: Date.now(),
          },
        );

        const organizerId = await convexHelper.mutation(
          api.testing.communities.seedOrganizer,
          {
            name: communityName,
            status: 'draft',
          },
        );
        await convexHelper.mutation(api.testing.admin.seedAdminInvite, {
          email: inviteEmail,
          organizerId,
          communityName,
          invitedBy: rootAdminId,
          token,
        });

        const invitePath = `/admin-invite/${token}`;

        await page.goto(invitePath);
        await expect(page.getByTestId('redeem-needs-login')).toBeVisible({
          timeout: 15000,
        });
        await page.getByRole('link', {name: /create account/i}).click();

        await loginPage.waitForReady();
        await expect(page).toHaveURL(
          new RegExp(
            `/login\\?returnUrl=%2Fadmin-invite%2F${token}&signup=true`,
          ),
        );
        await expect(loginPage.host().locator('#register-panel')).toBeVisible({
          timeout: 10000,
        });

        await loginPage.setRegisterName('Invited Admin');
        await loginPage.setRegisterEmail(inviteEmail);
        await loginPage.setRegisterPassword(invitePassword);
        await loginPage.setRegisterPasswordConfirm(invitePassword);
        await loginPage.acceptRegisterTerms();
        await loginPage.submitRegister();

        await expect(loginPage.authMessage()).toContainText(
          /verification.*email|check.*email/i,
          {timeout: 15000},
        );
        await expect(page).toHaveURL(
          new RegExp(`/login\\?returnUrl=%2Fadmin-invite%2F${token}`),
        );

        await emailHarness.navigateToLatestEmail(
          inviteEmail,
          /verify your email/i,
          {
            timeoutMs: 60000,
          },
        );
        await emailHarness.clickLink(/yep,\s*this is my email/i);

        await expect(page).toHaveURL(new RegExp(`/admin-invite/${token}`), {
          timeout: 20000,
        });
        await expect(page.getByTestId('redeem-success')).toBeVisible({
          timeout: 20000,
        });

        await page.getByRole('link', {name: /go to dashboard/i}).click();
        await expect(page).toHaveURL(/\/community-admin/, {timeout: 10000});
      },
    );
  });

  test.describe('Email Validation', () => {
    test('should handle duplicate email registration securely', async ({
      loginPage,
      convexHelper,
    }) => {
      const existingEmail = `existing-${Date.now()}-${Math.floor(Math.random() * 100000)}@example.com`;
      const existingPassword = 'ExistingPassword123!';

      // Seed an existing verified user
      await convexHelper.action(api.testing.users_node.seedUserViaSignUp, {
        email: existingEmail,
        name: 'Existing User',
        password: existingPassword,
      });

      await goToRegistrationForm(loginPage);

      // Try to register with the same email
      await loginPage.setRegisterName('Duplicate User');
      await loginPage.setRegisterEmail(existingEmail);
      await loginPage.setRegisterPassword('NewPassword456!');
      await loginPage.setRegisterPasswordConfirm('NewPassword456!');

      // Check terms checkbox (required for form submission)
      await loginPage.acceptRegisterTerms();

      // Submit registration
      await loginPage.submitRegister();

      // Duplicate email registration must produce visible feedback rather than
      // appearing to do nothing. The current auth policy uses the neutral
      // verification-pending state to avoid email enumeration.
      await expect(loginPage.authMessage()).toContainText(
        /if this email.*verification email/i,
        {timeout: 15000},
      );
    });
  });

  test.describe('Email Verification Gate', () => {
    test('blocks unverified sign-in and returns to the requested page after a resend', async ({
      page,
      loginPage,
      convexHelper,
    }) => {
      test.slow();
      const testEmail = `unverified-${Date.now()}-${Math.floor(Math.random() * 100000)}@example.com`;
      const testPassword = 'ValidPassword123!';
      const testName = `Unverified User ${Date.now()}`;

      await goToRegistrationForm(loginPage);
      await loginPage.setRegisterName(testName);
      await loginPage.setRegisterEmail(testEmail);
      await loginPage.setRegisterPassword(testPassword);
      await loginPage.setRegisterPasswordConfirm(testPassword);

      // Check terms checkbox (required for form submission)
      await loginPage.acceptRegisterTerms();

      await loginPage.submitRegister();

      // Wait for registration success (verification email sent message)
      await expect(loginPage.authMessage()).toContainText(
        /verification.*email|check.*email/i,
        {
          timeout: 15000,
        },
      );

      // Only the resent link should carry this destination.
      const returnUrl = '/tickets?source=checkout#details';
      await page.goto(`/login?returnUrl=${encodeURIComponent(returnUrl)}`);
      await loginPage.waitForReady();

      await loginPage.setLoginEmail(testEmail);
      await loginPage.setLoginPassword(testPassword);
      await loginPage.submitLogin();

      await expect(loginPage.authError()).toContainText(/verif|unverified/i, {
        timeout: 15000,
      });

      await expect(loginPage.authError().getByRole('button')).toBeVisible();
      const login = await createEnvironment(page).getHarness(
        LoginComponentHarness,
      );
      await login.clickResendVerification();
      await expect(loginPage.authMessage()).toBeVisible();

      const email = new EmailHarness(page, convexHelper);
      await email.navigateToLatestEmail(testEmail, /verify your email/i);
      await email.clickLink(/yep,\s*this is my email/i);
      await expect(page).toHaveURL(returnUrl, {timeout: 20000});
    });
  });
});
