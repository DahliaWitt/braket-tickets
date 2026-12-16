import {test, expect} from '../helpers/test-setup';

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
});
