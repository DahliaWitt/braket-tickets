import {test, expect} from '../helpers/test-setup';
import {waitForAuthenticatedDashboard} from '../test-utils/auth-helpers';

test.describe('Security & RLS Enforcement', () => {
  // Extended timeout: auth redirects may be slow on first load
  test.setTimeout(60000);

  test.describe('Unauthenticated Access', () => {
    test('should redirect unauthenticated user from /admin to /login', async ({
      page,
    }) => {
      await page.goto('/admin');
      // Angular router guard runs client-side and needs time to bootstrap before redirecting
      await expect(page).toHaveURL(/\/login/, {timeout: 10000});
    });

    test('should redirect unauthenticated user from /tickets to /login', async ({
      page,
    }) => {
      await page.goto('/tickets');
      await expect(page).toHaveURL(/\/login/, {timeout: 10000});
    });
  });

  test.describe('Unauthorized Logic (Regular User)', () => {
    // authedPage provides a fresh page context per test — shared user but isolated navigation state
    test('should prevent regular user from accessing admin dashboard', async ({
      authedPage,
    }) => {
      // authedPage creates a standard fresh user (unvetted, not admin)
      await authedPage.goto('/admin');

      // Expectation: Redirected to home
      await waitForAuthenticatedDashboard(authedPage);

      // Ensure we are NOT on admin
      await expect(authedPage).not.toHaveURL(/\/admin/, {timeout: 10000});
    });
  });
});
