// Buys a ticket as a guest through Stripe's real sandbox checkout, on `pnpm dev`.
//   node .agents/skills/verify/scripts/sandbox-buy.cjs <event path> <card number> <success|declined> <output dir>
// Exits 1 unless the page shows the expected result.
const {createRequire} = require('node:module');
const {resolve} = require('node:path');

const {chromium} = createRequire(resolve('frontend/package.json'))(
  '@playwright/test',
);
const [eventPath, card, expected, out] = process.argv.slice(2);

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({viewport: {width: 1280, height: 1000}});
  page.setDefaultTimeout(25000);
  try {
    await page.goto(`http://127.0.0.1:4200${eventPath}`);
    await page
      .getByRole('button', {name: /ticket/i})
      .first()
      .click();
    await page
      .locator('#guest-sidebar-email')
      .fill(`sandbox-${Date.now()}@example.test`);
    await page.getByTestId('guest-sidebar-continue').click();
    await page.getByTestId('checkout-terms-checkbox').click();
    await page.getByTestId('stripe-pay-button').click();

    const stripe = page
      .frameLocator('iframe[name^="embedded-checkout"]')
      .first();
    await stripe.locator('#cardNumber').fill(card);
    await stripe.locator('#cardExpiry').fill('12 / 34');
    await stripe.locator('#cardCvc').fill('123');
    await stripe.locator('#billingName').fill('Sandbox Buyer');
    await stripe.locator('#billingPostalCode').fill('94107');
    // Left on, "Save my information with Link" makes a phone number required.
    const link = stripe.locator('#enableStripePass');
    if ((await link.count()) && (await link.isChecked())) {
      await link.evaluate((el) => el.click());
    }
    // Stripe drops a click made while the form is still collapsing.
    await page.waitForTimeout(1500);
    await page.screenshot({path: `${out}/${card}-form.png`});
    await stripe.getByTestId('hosted-payment-submit-button').click();

    // The app keeps retrying the confirmation for about 37 seconds.
    const result = await Promise.any([
      page
        .getByText(/see you there/i)
        .waitFor({timeout: 45000})
        .then(() => 'success'),
      stripe
        .getByText(/declined/i)
        .first()
        .waitFor({timeout: 45000})
        .then(() => 'declined'),
    ]);
    console.log(`${card}: ${result}, expected ${expected}`);
    if (result !== expected) process.exitCode = 1;
  } catch (error) {
    console.error(`${card}: failed`, error);
    process.exitCode = 1;
  } finally {
    await page.screenshot({path: `${out}/${card}-result.png`});
    await browser.close();
  }
})();
