import {
  test,
  expect,
  uniqueName,
  createEnvironment,
  type ConvexHelper,
} from '../helpers/test-setup';
import {type Page} from '@playwright/test';
import {getHarnessWhenVisible} from '../helpers/harness-helpers';
import {signInUser} from '../test-utils/auth-helpers';
import {
  fillAndSubmitPayment,
  waitForPaymentSuccess,
} from '../test-utils/payment-helpers';
import {seedStripeReadyOrganizer} from '../test-utils/stripe-organizer-fixture';
import {api} from '@convex/_generated/api';
import {Id} from '@convex/_generated/dataModel';
import type {EventTicketTier} from '@shared/domain/ticket-tier';
import {CheckoutSidebarHarness} from '../../src/app/features/tickets/components/checkout-sidebar/checkout-sidebar.component.harness';
import {EventDetailsHarness} from '../../src/app/features/tickets/pages/event-details/event-details.component.harness';
import {ZardTicketsHarness} from '../../src/app/features/tickets/pages/tickets/tickets.component.harness';
import {EventManagementHarness} from '../../src/app/features/admin/pages/event-management/event-management.harness';
import type {EventEditorHarness} from '../../src/app/features/admin/pages/event-editor/event-editor.component.harness';
import {openEventEditor} from '../helpers/event-editor';
import {BraToastHarness} from '../../src/app/ui/components/composites/toast/toast.component.harness';

/** Seeds the classic tiers (ids regular, supporter, notaflof) from the price shorthand. */
interface ClassicTierPricing {
  price: number;
  supporterDefaultPrice: number;
  slidingScaleEnabled: boolean;
  slidingScaleMin?: number;
  slidingScaleMax?: number;
}

type TierTestOptions = {
  testEmail: string;
  userName: string;
  eventTitle: string;
} & (ClassicTierPricing | {ticketTiers: EventTicketTier[]});

interface TierTestResult {
  eventId: string;
  user: {userId: string};
  checkout: CheckoutSidebarHarness;
}

async function goToMyTickets(page: Page): Promise<ZardTicketsHarness> {
  const checkout = await getHarnessWhenVisible(
    page,
    CheckoutSidebarHarness,
    15000,
    'attached',
  );
  await expect
    .poll(() => checkout.isViewTicketsVisible(), {timeout: 20000})
    .toBe(true);
  await checkout.clickViewTickets();
  await expect(page).toHaveURL(/\/tickets/, {timeout: 20000});
  return getHarnessWhenVisible(page, ZardTicketsHarness);
}

/**
 * Seeds a vetted user and a tiered event, logs in, navigates to the event page,
 * and opens the checkout sidebar. Returns the seeded eventId and user.
 */
async function setupTierTest(
  convexHelper: ConvexHelper,
  page: Page,
  options: TierTestOptions,
): Promise<TierTestResult> {
  const {testEmail, userName, eventTitle} = options;
  const pricing =
    'ticketTiers' in options
      ? {ticketTiers: options.ticketTiers}
      : {
          price: options.price,
          supporterDefaultPrice: options.supporterDefaultPrice,
          slidingScaleEnabled: options.slidingScaleEnabled,
          ...(options.slidingScaleEnabled &&
          options.slidingScaleMin !== undefined
            ? {slidingScaleMin: options.slidingScaleMin}
            : {}),
          ...(options.slidingScaleEnabled &&
          options.slidingScaleMax !== undefined
            ? {slidingScaleMax: options.slidingScaleMax}
            : {}),
        };
  const expectedTierIds =
    'ticketTiers' in options
      ? options.ticketTiers.map((tier) => tier.id)
      : [
          'regular',
          'supporter',
          ...(options.slidingScaleEnabled ? ['notaflof'] : []),
        ];

  const user = await convexHelper.action(
    api.testing.users_node.seedUserAndGetTokens,
    {
      email: testEmail,
      password: 'Password123!',
      name: userName,
    },
  );

  const organizerId = await seedStripeReadyOrganizer(
    convexHelper,
    uniqueName('Tier Test Org'),
  );

  const eventId = await convexHelper.mutation(api.testing.events.seedEvent, {
    title: eventTitle,
    date: new Date(2030, 0, 1).toISOString(),
    ...pricing,
    totalTickets: 100,
    status: 'published',
    visibility: 'public',
    organizerId: organizerId as Id<'organizers'>,
    maxTicketsPerUser: 4,
  });

  await signInUser(page, testEmail, 'Password123!');

  const checkout = await reopenCheckout(page, eventId, eventTitle);
  for (const tierId of expectedTierIds) {
    await expect
      .poll(() => checkout.isTierVisible(tierId), {timeout: 20000})
      .toBe(true);
  }
  return {eventId, user, checkout};
}

/** Buyer opens the event page and its checkout sidebar. */
async function reopenCheckout(
  page: Page,
  eventId: string,
  eventTitle: string,
): Promise<CheckoutSidebarHarness> {
  await page.goto(`/events/${eventId}`);
  const eventDetails = await getHarnessWhenVisible(page, EventDetailsHarness);
  await expect
    .poll(() => eventDetails.getEventTitle(), {timeout: 30000})
    .toBe(eventTitle);
  await expect
    .poll(() => eventDetails.isGetTicketsButtonVisible(), {timeout: 20000})
    .toBe(true);
  await eventDetails.clickGetTickets();

  const checkout = await getHarnessWhenVisible(
    page,
    CheckoutSidebarHarness,
    15000,
    'attached',
  );
  await expect
    .poll(() => checkout.getHeadingText(), {timeout: 10000})
    .toBe('Checkout');
  return checkout;
}

/** Saves a published event ("[ save changes ]") and waits for the success toast. */
async function saveEditorChanges(
  adminPage: Page,
  editor: EventEditorHarness,
): Promise<void> {
  await expect.poll(() => editor.isSaveButtonDisabled()).toBe(false);
  await editor.clickSave();
  const toast = await createEnvironment(adminPage).getHarness(BraToastHarness);
  await expect
    .poll(() => toast.hasToastWithText('Event updated successfully'), {
      timeout: 15000,
    })
    .toBe(true);
}

function lowerCase(names: string[]): string[] {
  return names.map((name) => name.toLowerCase());
}

/**
 * E2E Tests for Tiered/Sliding-Scale Purchase Flow
 *
 * Tests selecting an event's ticket tiers during checkout: the seeded classic
 * set (regular, supporter, community with id notaflof) and organizer-defined
 * tiers with opaque ids. Verifies the tier is recorded on tickets and revenue.
 */
test.describe('Tiered Purchase Flow', () => {
  test.describe('Tier Selection Visibility', () => {
    test('event without sliding scale hides community tier', async ({
      page,
      convexHelper,
    }) => {
      const testEmail = `tier-noslidingscale-${Date.now()}@example.com`;
      const eventTitle = `E2E No Sliding Scale ${Date.now()}`;

      const {checkout} = await setupTierTest(convexHelper, page, {
        testEmail,
        userName: 'No Sliding Scale User',
        eventTitle,
        price: 2000,
        supporterDefaultPrice: 3000,
        slidingScaleEnabled: false,
      });

      // Regular and Supporter should be visible
      await expect.poll(() => checkout.isTierVisible('regular')).toBe(true);
      await expect.poll(() => checkout.isTierVisible('supporter')).toBe(true);

      // Community tier should NOT be visible
      await expect.poll(() => checkout.isTierVisible('notaflof')).toBe(false);
    });
  });

  test.describe('Tier Price Updates', () => {
    test('selecting supporter tier updates displayed price', async ({
      page,
      convexHelper,
    }) => {
      const testEmail = `tier-price-${Date.now()}@example.com`;
      const eventTitle = `E2E Price Update ${Date.now()}`;

      const {checkout} = await setupTierTest(convexHelper, page, {
        testEmail,
        userName: 'Price Update User',
        eventTitle,
        price: 2000, // $20.00
        supporterDefaultPrice: 3000, // $30.00
        slidingScaleEnabled: true,
        slidingScaleMin: 500,
        slidingScaleMax: 2000,
      });

      // Initially Regular tier should be selected, showing $20.00 in the Total Due section
      await expect.poll(() => checkout.getTotalText()).toContain('$20.00');

      // Click Supporter tier via harness
      await checkout.selectTier('supporter');

      // Total should now show $30.00
      await expect.poll(() => checkout.getTotalText()).toContain('$30.00');
    });
  });

  test.describe('Complete Purchase with Tier', () => {
    test('purchase with supporter tier records correct tier on ticket', async ({
      page,
      convexHelper,
    }) => {
      // Capture console errors for debugging
      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          console.log(`BROWSER [${msg.type()}]: ${msg.text()}`);
        }
      });

      const testEmail = `tier-purchase-${Date.now()}@example.com`;
      const eventTitle = `E2E Tier Purchase ${Date.now()}`;

      // 1. Seed user, vet, seed event, login, navigate, open checkout
      const {checkout: purchaseCheckout} = await setupTierTest(
        convexHelper,
        page,
        {
          testEmail,
          userName: 'Tier Purchase User',
          eventTitle,
          price: 1500, // $15.00
          supporterDefaultPrice: 2500, // $25.00
          slidingScaleEnabled: true,
          slidingScaleMin: 500,
          slidingScaleMax: 1500,
        },
      );

      // 2. Select Supporter tier via harness
      await purchaseCheckout.selectTier('supporter');

      // 4. Mount embedded checkout and complete the mock payment
      await fillAndSubmitPayment(page);

      // 5. Verify Success
      await waitForPaymentSuccess(page);

      // 7. Navigate to tickets page
      const tierTicketsHarness = await goToMyTickets(page);

      // 8. Verify ticket card appears with correct tier in the UI via harness
      await expect
        .poll(() => tierTicketsHarness.getTicketCardByEventTitle(eventTitle), {
          timeout: 30000,
          message: `Ticket card for "${eventTitle}" not found`,
        })
        .toBeTruthy();
      const tierTicketCard =
        (await tierTicketsHarness.getTicketCardByEventTitle(eventTitle))!;
      await expect
        .poll(() => tierTicketCard.getTierText(), {timeout: 10000})
        .toMatch(/supporter/i);
    });

    test('purchase with community tier records it on the ticket', async ({
      page,
      convexHelper,
    }) => {
      const testEmail = `community-tier-${Date.now()}@example.com`;
      const eventTitle = `E2E Community ${Date.now()}`;

      // 1. Seed user, vet, seed event, login, navigate, open checkout
      const {checkout: communityCheckout} = await setupTierTest(
        convexHelper,
        page,
        {
          testEmail,
          userName: 'Community Tier User',
          eventTitle,
          price: 2000, // $20.00
          supporterDefaultPrice: 3000,
          slidingScaleEnabled: true,
          slidingScaleMin: 500, // $5.00
          slidingScaleMax: 2000,
        },
      );

      // 2. Select Community tier via harness
      await communityCheckout.selectTier('notaflof');

      // 4. Community tier should show a slider - verify minimum amount shows ($5.00)
      await expect
        .poll(() => communityCheckout.getTotalText(), {timeout: 10000})
        .toContain('$5.00');

      // 5. Mount embedded checkout and complete the mock payment
      await fillAndSubmitPayment(page);

      // 6. Verify Success
      await waitForPaymentSuccess(page);

      // 7. Navigate to tickets page
      const communityTicketsHarness = await goToMyTickets(page);

      // 8. Verify ticket card shows the community tier by name via harness
      await expect
        .poll(
          () => communityTicketsHarness.getTicketCardByEventTitle(eventTitle),
          {
            timeout: 30000,
            message: `Ticket card for "${eventTitle}" not found`,
          },
        )
        .toBeTruthy();
      const communityTicketCard =
        (await communityTicketsHarness.getTicketCardByEventTitle(eventTitle))!;
      await expect
        .poll(() => communityTicketCard.getTierText(), {timeout: 10000})
        .toMatch(/community/i);
    });

    test('purchase with an organizer-defined tier shows its name on the ticket', async ({
      page,
      convexHelper,
    }) => {
      const testEmail = `custom-tier-${Date.now()}@example.com`;
      const eventTitle = uniqueName('E2E Custom Tiers');

      const {checkout: customCheckout} = await setupTierTest(
        convexHelper,
        page,
        {
          testEmail,
          userName: 'Custom Tier User',
          eventTitle,
          ticketTiers: [
            {
              id: 'tier_e2e_early',
              name: 'Early Bird',
              pricing: {kind: 'fixed', priceCents: 1200},
            },
            {
              id: 'tier_e2e_door',
              name: 'Door',
              description: 'Pay at the door price, online.',
              pricing: {kind: 'fixed', priceCents: 1800},
            },
            {
              id: 'tier_e2e_patron',
              name: 'Patron',
              pricing: {
                kind: 'range',
                minCents: 3000,
                maxCents: 6000,
                defaultCents: 4500,
              },
            },
          ],
        },
      );

      // Tiers render in the organizer's order, first one selected. Names are
      // uppercased with CSS, so compare without regard to case.
      await expect
        .poll(
          async () =>
            (await customCheckout.getTierNames()).map((name) =>
              name.toLowerCase(),
            ),
          {timeout: 10000},
        )
        .toEqual(['early bird', 'door', 'patron']);
      await expect
        .poll(() => customCheckout.isTierSelected('tier_e2e_early'))
        .toBe(true);
      await expect
        .poll(() => customCheckout.getTotalText())
        .toContain('$12.00');

      // A range tier starts at the organizer's default, not its minimum.
      await customCheckout.selectTier('tier_e2e_patron');
      await expect
        .poll(() => customCheckout.getTotalText())
        .toContain('$45.00');

      await customCheckout.selectTier('tier_e2e_door');
      await expect
        .poll(() => customCheckout.getTotalText())
        .toContain('$18.00');

      await fillAndSubmitPayment(page);
      await waitForPaymentSuccess(page);

      const customTicketsHarness = await goToMyTickets(page);
      await expect
        .poll(
          () => customTicketsHarness.getTicketCardByEventTitle(eventTitle),
          {
            timeout: 30000,
            message: `Ticket card for "${eventTitle}" not found`,
          },
        )
        .toBeTruthy();
      const customTicketCard =
        (await customTicketsHarness.getTicketCardByEventTitle(eventTitle))!;
      await expect
        .poll(() => customTicketCard.getTierText(), {timeout: 10000})
        .toMatch(/door/i);
    });
  });

  test.describe('Organizer tier changes reach checkout', () => {
    const twoTiers: EventTicketTier[] = [
      {
        id: 'tier_e2e_early',
        name: 'Early Bird',
        pricing: {kind: 'fixed', priceCents: 1200},
      },
      {
        id: 'tier_e2e_door',
        name: 'Door',
        pricing: {kind: 'fixed', priceCents: 1800},
      },
    ];

    test('stopping and resuming a tier changes what buyers can pick', async ({
      page,
      adminPage,
      convexHelper,
    }) => {
      test.slow(); // organizer edits twice, buyer checks out twice, one purchase
      const eventTitle = uniqueName('E2E Stop Tier');
      const {eventId} = await setupTierTest(convexHelper, page, {
        testEmail: `stop-tier-${Date.now()}@example.com`,
        userName: 'Stop Tier User',
        eventTitle,
        ticketTiers: twoTiers,
      });

      // Organizer stops sales of the first tier.
      const editor = await openEventEditor(adminPage, eventId, eventTitle);
      const tiers = await editor.getTicketTiersEditor();
      await (await tiers.getTier(0)).setSalesStopped(true);
      await saveEditorChanges(adminPage, editor);

      // Buyer: the stopped tier stays listed but cannot be picked; Door sells.
      let checkout = await reopenCheckout(page, eventId, eventTitle);
      await expect
        .poll(() => checkout.isTierSalesStopped('tier_e2e_early'), {
          timeout: 20000,
        })
        .toBe(true);
      await expect
        .poll(() => checkout.isTierDisabled('tier_e2e_early'))
        .toBe(true);
      await expect
        .poll(() => checkout.isTierSelected('tier_e2e_early'))
        .toBe(false);
      await checkout.selectTier('tier_e2e_door');
      await expect
        .poll(() => checkout.isTierSelected('tier_e2e_door'))
        .toBe(true);
      await expect.poll(() => checkout.getTotalText()).toContain('$18.00');
      await fillAndSubmitPayment(page);
      await waitForPaymentSuccess(page);

      // Organizer resumes sales.
      const resumeEditor = await openEventEditor(
        adminPage,
        eventId,
        eventTitle,
      );
      const resumeTiers = await resumeEditor.getTicketTiersEditor();
      const earlyRow = await resumeTiers.getTier(0);
      await expect.poll(() => earlyRow.isSalesStopped()).toBe(true);
      await earlyRow.setSalesStopped(false);
      await saveEditorChanges(adminPage, resumeEditor);

      // Buyer can pick the tier again.
      checkout = await reopenCheckout(page, eventId, eventTitle);
      await expect
        .poll(() => checkout.isTierSalesStopped('tier_e2e_early'), {
          timeout: 20000,
        })
        .toBe(false);
      await expect
        .poll(() => checkout.isTierDisabled('tier_e2e_early'))
        .toBe(false);
      await checkout.selectTier('tier_e2e_early');
      await expect
        .poll(() => checkout.isTierSelected('tier_e2e_early'))
        .toBe(true);
      await expect.poll(() => checkout.getTotalText()).toContain('$12.00');
    });

    test('reordering tiers in the editor changes the checkout order', async ({
      page,
      adminPage,
      convexHelper,
    }) => {
      const eventTitle = uniqueName('E2E Reorder Tiers');
      const {eventId, checkout} = await setupTierTest(convexHelper, page, {
        testEmail: `reorder-tier-${Date.now()}@example.com`,
        userName: 'Reorder Tier User',
        eventTitle,
        ticketTiers: [
          ...twoTiers,
          {
            id: 'tier_e2e_patron',
            name: 'Patron',
            pricing: {kind: 'range', minCents: 3000, maxCents: 6000},
          },
        ],
      });
      await expect
        .poll(async () => lowerCase(await checkout.getTierNames()), {
          timeout: 10000,
        })
        .toEqual(['early bird', 'door', 'patron']);

      // Organizer moves Patron to the top with the row arrows.
      const editor = await openEventEditor(adminPage, eventId, eventTitle);
      const tiers = await editor.getTicketTiersEditor();
      await (await tiers.getTier(2)).moveUp();
      await expect
        .poll(() => tiers.getTierNames())
        .toEqual(['Early Bird', 'Patron', 'Door']);
      await (await tiers.getTier(1)).moveUp();
      await expect
        .poll(() => tiers.getTierNames())
        .toEqual(['Patron', 'Early Bird', 'Door']);
      await saveEditorChanges(adminPage, editor);

      const reordered = await reopenCheckout(page, eventId, eventTitle);
      await expect
        .poll(async () => lowerCase(await reordered.getTierNames()), {
          timeout: 20000,
        })
        .toEqual(['patron', 'early bird', 'door']);
    });
  });

  test.describe('Revenue Verification', () => {
    test('admin event management shows revenue by tier', async ({
      page,
      adminPage,
      convexHelper,
    }) => {
      test.slow(); // This test performs a full purchase flow + admin verification, taking longer

      const testEmail = `revenue-test-${Date.now()}@example.com`;
      const eventTitle = `E2E Revenue Test ${Date.now()}`;

      // 1. Seed user, vet, seed event, login, navigate, open checkout
      const {eventId, checkout: revenueCheckout} = await setupTierTest(
        convexHelper,
        page,
        {
          testEmail,
          userName: 'Revenue Test User',
          eventTitle,
          price: 2000, // $20.00
          supporterDefaultPrice: 4000, // $40.00
          slidingScaleEnabled: false,
        },
      );

      // 2. User purchases with supporter tier via harness
      await revenueCheckout.selectTier('supporter');

      await fillAndSubmitPayment(page);
      await waitForPaymentSuccess(page);

      // 3. Admin navigates to event management
      // Note: adminPage is a shared fixture — this test reads admin data but does not mutate admin user state
      await adminPage.goto(`/admin/events/${eventId}/manage`);
      await expect(adminPage).toHaveURL(
        new RegExp(`/admin/events/${eventId}/manage`),
        {
          timeout: 15000,
        },
      );

      // 4. Verify revenue by tier is displayed correctly
      const eventManagement = await getHarnessWhenVisible(
        adminPage,
        EventManagementHarness,
      );
      await expect
        .poll(() => eventManagement.getTicketsSoldText(), {timeout: 10000})
        .not.toBe('');
      await expect
        .poll(() => eventManagement.getRevenueTierText('Supporter'), {
          timeout: 10000,
        })
        .toContain('$40.00');
    });
  });
});
