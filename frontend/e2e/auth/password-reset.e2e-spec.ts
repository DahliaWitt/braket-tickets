import {test, expect, uniqueName} from '../helpers/test-setup';
import {EmailHarness} from '../helpers/email-harness';
import {getHarnessWhenVisible} from '../helpers/harness-helpers';
import {seedStripeReadyOrganizer} from '../test-utils/stripe-organizer-fixture';
import {api} from '@convex/_generated/api';
import {LoginComponentHarness} from '../../src/app/features/auth/pages/login/login.component.harness';
import {ConfirmPasswordResetComponentHarness} from '../../src/app/features/auth/pages/confirm/confirm-password-reset.component.harness';
import {CheckoutSidebarHarness} from '../../src/app/features/tickets/components/checkout-sidebar/checkout-sidebar.component.harness';

test.describe('Password reset', () => {
  test.slow();

  test('returns to event checkout after resetting a password and signing in', async ({
    page,
    loginPage,
    convexHelper,
  }) => {
    test.setTimeout(120000);
    const emailHarness = new EmailHarness(page, convexHelper);
    const testEmail = `reset-${Date.now()}-${Math.floor(Math.random() * 100000)}@example.com`;
    const newPassword = 'NewSecurePassword789!';

    await convexHelper.action(api.testing.users_node.seedUserViaSignUp, {
      email: testEmail,
      name: `Reset User ${Date.now()}`,
      password: 'OldSecurePassword123!',
    });

    const organizerId = await seedStripeReadyOrganizer(convexHelper, 'Reset');
    const eventId = await convexHelper.mutation(api.testing.events.seedEvent, {
      organizerId,
      title: uniqueName('Password reset'),
      date: new Date(Date.now() + 86_400_000).toISOString(),
      price: 1200,
      totalTickets: 50,
      status: 'published',
      visibility: 'public',
    });
    const returnUrl = `/events/${eventId}?buy=true&source=sidebar#details`;
    await page.goto(returnUrl);
    const guestCheckout = await getHarnessWhenVisible(
      page,
      CheckoutSidebarHarness,
      15000,
      'attached',
    );
    await expect.poll(() => guestCheckout.isGuestEmailFormVisible()).toBe(true);
    await guestCheckout.clickGuestSidebarSignIn();

    const loginHarness = await getHarnessWhenVisible(
      page,
      LoginComponentHarness,
    );
    await loginHarness.enterResetMode();
    await loginHarness.setResetEmail(testEmail);
    await loginHarness.submitResetRequest();

    await expect
      .poll(async () => (await loginHarness.getResetSuccessText()) ?? '', {
        timeout: 15000,
      })
      .toMatch(/check.*email|reset.*sent|success/i);

    await emailHarness.navigateToLatestEmail(
      testEmail,
      /password reset link/i,
      {
        timeoutMs: 110000,
      },
    );
    await emailHarness.expectText(/password reset time|make new password/i);

    await emailHarness.clickLink(/make new password/i);

    await expect(page).toHaveURL(/\/confirm\/password-reset(?:\?.*)?$/, {
      timeout: 10000,
    });
    const confirmHarness = await getHarnessWhenVisible(
      page,
      ConfirmPasswordResetComponentHarness,
    );
    await confirmHarness.setPassword(newPassword);
    await confirmHarness.setPasswordConfirm(newPassword);
    await confirmHarness.submit();

    await expect
      .poll(() => confirmHarness.isSuccess(), {timeout: 10000})
      .toBe(true);

    await confirmHarness.clickLoginLink();
    await expect(page).toHaveURL(
      `/login?returnUrl=${encodeURIComponent(returnUrl)}`,
    );
    await loginPage.waitForReady();
    await loginPage.setLoginEmail(testEmail);
    await loginPage.setLoginPassword(newPassword);
    await loginPage.submitLogin();

    await expect(page).toHaveURL(returnUrl, {timeout: 20000});
    const checkout = await getHarnessWhenVisible(
      page,
      CheckoutSidebarHarness,
      15000,
      'attached',
    );
    await expect.poll(() => checkout.getQuantity()).toBe('1');
    await checkout.increaseQuantity();
    await expect.poll(() => checkout.getQuantity()).toBe('2');
  });
});
