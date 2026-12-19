import {describe, it, expect, beforeEach, vi} from 'vitest';
import {ChangeDetectionStrategy, Component} from '@angular/core';
import {TestBed, type ComponentFixture} from '@angular/core/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {provideRouter, Router} from '@angular/router';
import {CheckoutSidebarComponent} from './checkout-sidebar.component';
import {CheckoutSidebarHarness} from './checkout-sidebar.component.harness';
import {AuthService} from '@/core/services/auth.service';
import {STRIPE_CONFIG} from '@/app.tokens';
import {provideBra} from '@ui/core/provider/provide-bra';
import {type EventDetail} from '@/core/models/event.types';
import {type Id} from '@convex/_generated/dataModel';
import type {EventTicketTier} from '@shared/domain/ticket-tier';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '',
})
class CheckoutSidebarRouteStubComponent {}

const REGULAR: EventTicketTier = {
  id: 'regular',
  name: 'Regular',
  pricing: {kind: 'fixed', priceCents: 4000},
};
const SUPPORTER: EventTicketTier = {
  id: 'supporter',
  name: 'Supporter',
  description: 'Help us make events sustainable',
  details: 'Completely optional, no perks.',
  pricing: {kind: 'range', minCents: 5000},
};
const COMMUNITY: EventTicketTier = {
  id: 'notaflof',
  name: 'Community',
  description: 'No one turned away for lack of funds',
  pricing: {kind: 'range', minCents: 500, maxCents: 1000},
};
const FREE: EventTicketTier = {
  id: 'regular',
  name: 'Regular',
  pricing: {kind: 'fixed', priceCents: 0},
};

/**
 * Builds a minimal Event stub with the fields the component actually reads.
 * All other Doc<'events'> fields are left as defaults via the cast.
 */
function stubEvent(overrides: Partial<EventDetail> = {}): EventDetail {
  return {
    _id: 'event123' as Id<'events'>,
    _creationTime: Date.now(),
    title: 'Test Event',
    ticketTiers: [REGULAR, SUPPORTER, COMMUNITY],
    organizerPaymentReady: true,
    ...overrides,
  } as EventDetail;
}

describe('CheckoutSidebarComponent', () => {
  let fixture: ComponentFixture<CheckoutSidebarComponent>;
  let component: CheckoutSidebarComponent;
  let harness: CheckoutSidebarHarness;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      imports: [CheckoutSidebarComponent, CheckoutSidebarRouteStubComponent],
      providers: [
        // Registers the `(keydown.{...})` multi-key syntax the slider uses.
        provideBra(),
        provideRouter([
          {path: '**', component: CheckoutSidebarRouteStubComponent},
        ]),
        {
          provide: AuthService,
          useValue: {isAuthenticated: () => false, user: () => null},
        },
        {
          provide: STRIPE_CONFIG,
          useValue: {publishableKey: 'pk_test_fake', mockPayments: true},
        },
      ],
    });

    fixture = TestBed.createComponent(CheckoutSidebarComponent);
    component = fixture.componentInstance;
    const router = TestBed.inject(Router);
    await router.navigateByUrl(
      '/events/event123?buy=true&source=sidebar#details',
    );

    // Set all required inputs to valid defaults
    const ref = fixture.componentRef;
    ref.setInput('event', stubEvent());
    ref.setInput('isOpen', false);
    ref.setInput('initialized', false);
    ref.setInput('paymentStatus', 'idle');
    ref.setInput('paymentErrorMessage', null);
    ref.setInput('ticketQuantity', 1);
    ref.setInput('selectedTier', REGULAR);
    ref.setInput('purchaseBlockedByVetting', false);
    ref.setInput('customAmount', 4000);
    ref.setInput('amountError', null);
    ref.setInput('unitAmount', 4000);
    ref.setInput('totalAmount', 4000);
    ref.setInput('maxTickets', 4);
    ref.setInput('isAtMaxTickets', false);
    ref.setInput('checkoutLocked', false);
    ref.setInput('checkoutSessionFetcher', () =>
      Promise.resolve({clientSecret: 'cs_fake'}),
    );

    await fixture.whenStable();
    harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      CheckoutSidebarHarness,
    );
  });

  async function selectRangeTier(
    tier: EventTicketTier,
    amountCents: number,
  ): Promise<void> {
    fixture.componentRef.setInput('selectedTier', tier);
    fixture.componentRef.setInput('customAmount', amountCents);
    fixture.componentRef.setInput('unitAmount', amountCents);
    fixture.componentRef.setInput('totalAmount', amountCents);
    await fixture.whenStable();
  }

  describe('tier list', () => {
    it('lists organizer-defined tiers with opaque ids', async () => {
      fixture.componentRef.setInput(
        'event',
        stubEvent({
          ticketTiers: [
            {
              id: 'tier_a1b2c3d4e5f6',
              name: 'Early bird',
              pricing: {kind: 'fixed', priceCents: 1500},
            },
            {
              id: 'tier_f6e5d4c3b2a1',
              name: 'Door',
              pricing: {kind: 'fixed', priceCents: 2500},
            },
          ],
        }),
      );
      await fixture.whenStable();

      expect(await harness.getTierNames()).toEqual(['Early bird', 'Door']);
      expect(await harness.getTierPriceText('tier_f6e5d4c3b2a1')).toBe(
        '$25.00',
      );
      expect(await harness.isTierVisible('regular')).toBe(false);
    });

    it('shows the note of a selected fixed-price tier without an amount input', async () => {
      const door: EventTicketTier = {
        id: 'tier_a1b2c3d4e5f6',
        name: 'Door',
        details: 'Cash only at the door.',
        pricing: {kind: 'fixed', priceCents: 2500},
      };
      fixture.componentRef.setInput('event', stubEvent({ticketTiers: [door]}));
      fixture.componentRef.setInput('selectedTier', door);
      await fixture.whenStable();

      expect(await harness.getSelectedTierDetails()).toBe(
        'Cash only at the door.',
      );
      expect(await harness.isCustomAmountVisible()).toBe(false);
    });

    it('marks only the selected tier as pressed', async () => {
      expect(await harness.isTierSelected('regular')).toBe(true);
      expect(await harness.isTierSelected('supporter')).toBe(false);

      await selectRangeTier(SUPPORTER, 5000);

      expect(await harness.isTierSelected('regular')).toBe(false);
      expect(await harness.isTierSelected('supporter')).toBe(true);
    });

    it('emits the tier id when a tier is clicked', async () => {
      const emitSpy = vi.spyOn(component.tierSelected, 'emit');
      await harness.selectTier('notaflof');
      expect(emitSpy).toHaveBeenCalledWith('notaflof');
    });

    it('shows a sold-out tier as sold out and does not let it be chosen', async () => {
      fixture.componentRef.setInput('soldOutTierIds', new Set(['notaflof']));
      await fixture.whenStable();

      expect(await harness.isTierSoldOut('notaflof')).toBe(true);
      expect(await harness.isTierDisabled('notaflof')).toBe(true);
      expect(await harness.isTierSoldOut('regular')).toBe(false);
      expect(await harness.isTierDisabled('regular')).toBe(false);

      const emitSpy = vi.spyOn(component.tierSelected, 'emit');
      await harness.selectTier('notaflof');
      expect(emitSpy).not.toHaveBeenCalled();
    });

    it('shows a stopped tier as sales ended and does not let it be chosen', async () => {
      fixture.componentRef.setInput(
        'salesStoppedTierIds',
        new Set(['supporter']),
      );
      await fixture.whenStable();

      expect(await harness.isTierSalesStopped('supporter')).toBe(true);
      expect(await harness.isTierSoldOut('supporter')).toBe(false);
      expect(await harness.isTierDisabled('supporter')).toBe(true);
      expect(await harness.getTierNames()).toContain('Supporter');
      expect(await harness.isTierSalesStopped('regular')).toBe(false);

      const emitSpy = vi.spyOn(component.tierSelected, 'emit');
      await harness.selectTier('supporter');
      expect(emitSpy).not.toHaveBeenCalled();
    });

    it('says sales ended, not sold out, for a tier that is both', async () => {
      fixture.componentRef.setInput('soldOutTierIds', new Set(['notaflof']));
      fixture.componentRef.setInput(
        'salesStoppedTierIds',
        new Set(['notaflof']),
      );
      await fixture.whenStable();

      expect(await harness.isTierSalesStopped('notaflof')).toBe(true);
      expect(await harness.isTierSoldOut('notaflof')).toBe(false);
    });

    it('disables every tier while the checkout is locked', async () => {
      fixture.componentRef.setInput('checkoutLocked', true);
      await fixture.whenStable();

      expect(await harness.isTierDisabled('regular')).toBe(true);
      expect(await harness.isTierDisabled('supporter')).toBe(true);
      expect(await harness.isTierDisabled('notaflof')).toBe(true);
    });

    it('shows the unit price of the selection', async () => {
      expect(await harness.getUnitPriceText()).toBe('$40.00');
      await selectRangeTier(COMMUNITY, 750);
      expect(await harness.getUnitPriceText()).toBe('$7.50');
    });

    it('draws the selected tier card from the selected tier, not the live event', async () => {
      // During an open checkout the parent passes the tier as it was when
      // checkout started; an organizer's later edit must not reprice its card.
      fixture.componentRef.setInput(
        'event',
        stubEvent({
          ticketTiers: [
            {...REGULAR, pricing: {kind: 'fixed', priceCents: 6000}},
            SUPPORTER,
            {...COMMUNITY, pricing: {kind: 'range', minCents: 2000}},
          ],
        }),
      );
      await fixture.whenStable();

      expect(await harness.isTierSelected('regular')).toBe(true);
      expect(await harness.getTierPriceText('regular')).toBe('$40.00');
      expect(await harness.getTierPriceText('notaflof')).toBe('$20.00');
    });
  });

  describe('range tier amount', () => {
    it('offers no amount controls for a fixed-price tier', async () => {
      expect(await harness.isCustomAmountVisible()).toBe(false);
      expect(await harness.getAmountSlider()).toBeNull();
    });

    it('slides a bounded range across exactly its range, in dollars', async () => {
      await selectRangeTier(COMMUNITY, 700);

      const slider = await harness.getAmountSlider();
      expect(slider).not.toBeNull();
      expect(await slider!.getMin()).toBe(5);
      expect(await slider!.getMax()).toBe(10);
      expect(await slider!.getValue()).toBe(7);
      expect(await harness.getCustomAmountValue()).toBe('7');
      expect(await harness.getCustomAmountLabel()).toBe(
        'Enter custom amount for Community',
      );
      expect(await harness.getCustomAmountPrefix()).toBe('$');
    });

    it('emits slider amounts in cents and never past the range maximum', async () => {
      await selectRangeTier(COMMUNITY, 500);
      const emitSpy = vi.spyOn(component.sliderChanged, 'emit');

      await harness.pressAmountSliderKey('right');
      expect(emitSpy).toHaveBeenLastCalledWith(600);

      await harness.pressAmountSliderKey('end');
      expect(emitSpy).toHaveBeenLastCalledWith(1000);
    });

    it('slides an open-ended range on a log scale from its minimum', async () => {
      await selectRangeTier(SUPPORTER, 5000);

      const slider = await harness.getAmountSlider();
      expect(await slider!.getMin()).toBe(0);
      expect(await slider!.getMax()).toBe(100);
      expect(await slider!.getValue()).toBe(0);
    });

    it('keeps a typed amount reachable after sliding back down', async () => {
      const open: EventTicketTier = {
        ...SUPPORTER,
        pricing: {kind: 'range', minCents: 0},
      };
      await selectRangeTier(open, 0);
      // The buyer types $800, then slides down; the slider still ends at $800.
      await selectRangeTier(open, 80000);
      await selectRangeTier(open, 10000);

      const slider = await harness.getAmountSlider();
      expect(await slider!.getMax()).toBe(800);
      expect(await slider!.getValue()).toBe(100);
    });

    it('draws an amount below a bounded range at its minimum, not the slider default', async () => {
      await selectRangeTier(COMMUNITY, 100);

      const slider = await harness.getAmountSlider();
      expect(await slider!.getValue()).toBe(5);
    });

    it('draws an amount above a bounded range at its maximum', async () => {
      await selectRangeTier(COMMUNITY, 5000);

      const slider = await harness.getAmountSlider();
      expect(await slider!.getValue()).toBe(10);
    });

    it('lands on whole dollars when the range minimum has cents', async () => {
      const cents: EventTicketTier = {
        ...COMMUNITY,
        pricing: {
          kind: 'range',
          minCents: 1250,
          maxCents: 3000,
          defaultCents: 2000,
        },
      };
      await selectRangeTier(cents, 2000);
      const slider = await harness.getAmountSlider();
      expect(await slider!.getValue()).toBe(20);

      const emitSpy = vi.spyOn(component.sliderChanged, 'emit');
      await harness.pressAmountSliderKey('right');
      expect(emitSpy).toHaveBeenLastCalledWith(2100);
      await harness.pressAmountSliderKey('home');
      expect(emitSpy).toHaveBeenLastCalledWith(1250);
    });

    it('announces the amount in dollars and names the slider after the tier', async () => {
      await selectRangeTier(SUPPORTER, 7100);

      const slider = await harness.getAmountSlider();
      expect(await slider!.getValueText()).toBe('$71');
      expect(await slider!.getAccessibleName()).toBe('Amount for Supporter');
    });

    it('shows dashes instead of stale totals while the typed amount is not a number', async () => {
      await selectRangeTier(SUPPORTER, 6000);
      fixture.componentRef.setInput('amountUnparseable', true);
      fixture.componentRef.setInput('amountError', 'Invalid amount');
      await fixture.whenStable();

      expect(await harness.getUnitPriceText()).toBe('—');
      expect(await harness.getTotalText()).toBe('—');
    });

    it('emits the typed value instead of the raw DOM event', async () => {
      await selectRangeTier(SUPPORTER, 5000);
      const emitSpy = vi.spyOn(component.customAmountInput, 'emit');

      await harness.setCustomAmount('42.5');

      expect(emitSpy).toHaveBeenCalledWith('42.5');
    });

    it('shows the amount error under the controls', async () => {
      await selectRangeTier(COMMUNITY, 1500);
      fixture.componentRef.setInput('amountError', 'Maximum amount is $10.00');
      await fixture.whenStable();

      expect(await harness.getAmountErrorText()).toBe(
        'Maximum amount is $10.00',
      );
    });

    it('disables the amount controls while the checkout is locked', async () => {
      await selectRangeTier(COMMUNITY, 700);
      fixture.componentRef.setInput('checkoutLocked', true);
      await fixture.whenStable();

      const slider = await harness.getAmountSlider();
      expect(await slider!.isDisabled()).toBe(true);
      const emitSpy = vi.spyOn(component.sliderChanged, 'emit');
      await harness.pressAmountSliderKey('right');
      expect(emitSpy).not.toHaveBeenCalled();
    });
  });

  describe('keyboard accessibility', () => {
    it('emits closeRequested when Escape is pressed inside the open dialog', async () => {
      fixture.componentRef.setInput('isOpen', true);
      await fixture.whenStable();

      const emitSpy = vi.spyOn(component.closeRequested, 'emit');

      await harness.pressEscape();

      expect(emitSpy).toHaveBeenCalled();
    });
  });

  describe('purchase blockers', () => {
    it('prioritizes the vetting requirement message over payment setup copy', async () => {
      fixture.componentRef.setInput(
        'event',
        stubEvent({
          organizerId: 'org123' as Id<'organizers'>,
          organizerPaymentReady: false,
        }),
      );
      fixture.componentRef.setInput('purchaseBlockedByVetting', true);
      fixture.componentRef.setInput('isGuest', false);
      await fixture.whenStable();

      expect(await harness.isVettingRequiredVisible()).toBe(true);
      expect(await harness.isPaymentSetupIncomplete()).toBe(false);
      expect(await harness.hasApplyForVettingLink()).toBe(true);
      expect(await harness.getVettingRequiredText()).toContain(
        'Tickets unavailable — community vetting required.',
      );
    });

    it('preserves the current URL on the guest sign-in CTA', async () => {
      fixture.componentRef.setInput('isGuest', true);
      fixture.componentRef.setInput('purchaseBlockedByVetting', false);
      await fixture.whenStable();

      const href = await harness.getGuestSidebarSignInHref();
      expect(href).not.toBeNull();

      const url = new URL(href!, 'http://localhost');
      expect(url.pathname).toBe('/login');
      expect(url.searchParams.get('returnUrl')).toBe(
        '/events/event123?buy=true&source=sidebar#details',
      );
    });

    it('adds buy=true to the guest sign-in returnUrl when the sidebar opened before router URL sync', async () => {
      const router = TestBed.inject(Router);
      await router.navigateByUrl('/events/event123?source=sidebar#details');

      fixture.componentRef.setInput('isOpen', true);
      fixture.componentRef.setInput('isGuest', true);
      fixture.componentRef.setInput('purchaseBlockedByVetting', false);
      await fixture.whenStable();

      const href = await harness.getGuestSidebarSignInHref();
      expect(href).not.toBeNull();

      const url = new URL(href!, 'http://localhost');
      expect(url.pathname).toBe('/login');
      expect(url.searchParams.get('returnUrl')).toBe(
        '/events/event123?source=sidebar&buy=true#details',
      );
    });

    it('preserves the current URL on the vetting sign-in CTA', async () => {
      fixture.componentRef.setInput('isGuest', true);
      fixture.componentRef.setInput('guestEmail', 'guest@example.com');
      fixture.componentRef.setInput('purchaseBlockedByVetting', true);
      await fixture.whenStable();

      const href = await harness.getCheckoutVettingSignInHref();
      expect(href).not.toBeNull();
      // The event-level gate keeps its wording.
      expect(await harness.getCheckoutVettingSignInText()).toBe(
        'sign in to get started',
      );

      const url = new URL(href!, 'http://localhost');
      expect(url.pathname).toBe('/login');
      expect(url.searchParams.get('returnUrl')).toBe(
        '/events/event123?buy=true&source=sidebar#details',
      );
    });

    it('keeps a genuinely free ticket available when organizer payment setup is incomplete', async () => {
      fixture.componentRef.setInput(
        'event',
        stubEvent({ticketTiers: [FREE], organizerPaymentReady: false}),
      );
      fixture.componentRef.setInput('selectedTier', FREE);
      fixture.componentRef.setInput('unitAmount', 0);
      fixture.componentRef.setInput('totalAmount', 0);
      await fixture.whenStable();

      expect(await harness.isPaymentSetupIncomplete()).toBe(false);
      expect(await harness.isFreeTicketVisible()).toBe(true);
      expect(await harness.isFreeTicketEnabled()).toBe(true);
    });

    it('keeps the Stripe form of an open checkout when organizer payment setup turns incomplete', async () => {
      fixture.componentRef.setInput('selectedTier', REGULAR);
      fixture.componentRef.setInput('totalAmount', 4000);
      fixture.componentRef.setInput('checkoutLocked', true);
      fixture.componentRef.setInput(
        'event',
        stubEvent({organizerPaymentReady: false}),
      );
      await fixture.whenStable();

      expect(await harness.isPaymentSetupIncomplete()).toBe(false);
      expect(await harness.isStripePaymentVisible()).toBe(true);
    });

    it('offers $0 when payment setup is incomplete and the selected range can be free', async () => {
      const payWhatYouCan: EventTicketTier = {
        ...COMMUNITY,
        pricing: {kind: 'range', minCents: 0, maxCents: 2000},
      };
      fixture.componentRef.setInput(
        'event',
        stubEvent({
          ticketTiers: [payWhatYouCan],
          organizerPaymentReady: false,
        }),
      );
      await selectRangeTier(payWhatYouCan, 1500);

      expect(await harness.getPaymentSetupIncompleteText()).toContain(
        'Paid tickets unavailable',
      );
      expect(await harness.isStripePaymentVisible()).toBe(false);
      const emitSpy = vi.spyOn(component.sliderChanged, 'emit');
      await harness.chooseFreeAmount();
      expect(emitSpy).toHaveBeenCalledWith(0);

      // The parent feeds $0 back in; the free claim is offered.
      await selectRangeTier(payWhatYouCan, 0);
      expect(await harness.isPaymentSetupIncomplete()).toBe(false);
      expect(await harness.isFreeTicketVisible()).toBe(true);
    });

    it('does not offer $0 on a resale purchase while payment setup is incomplete', async () => {
      const payWhatYouCan: EventTicketTier = {
        ...COMMUNITY,
        pricing: {kind: 'range', minCents: 0, maxCents: 2000},
      };
      fixture.componentRef.setInput(
        'event',
        stubEvent({
          ticketTiers: [payWhatYouCan],
          organizerPaymentReady: false,
        }),
      );
      fixture.componentRef.setInput('isResalePurchase', true);
      await selectRangeTier(payWhatYouCan, 1500);

      expect(await harness.isPaymentSetupIncomplete()).toBe(true);
      expect(await harness.canChooseFreeAmount()).toBe(false);
    });

    it('still blocks paid checkout when organizer payment setup is incomplete', async () => {
      fixture.componentRef.setInput(
        'event',
        stubEvent({organizerPaymentReady: false}),
      );
      fixture.componentRef.setInput('selectedTier', REGULAR);
      fixture.componentRef.setInput('totalAmount', 4000);
      await fixture.whenStable();

      expect(await harness.isPaymentSetupIncomplete()).toBe(true);
      expect(await harness.isStripePaymentVisible()).toBe(false);
      expect(await harness.isFreeTicketVisible()).toBe(false);
      expect(await harness.canChooseFreeAmount()).toBe(false);
    });
  });

  // GET TICKET and VIEW TICKETS are the checkout's primary actions, so they
  // use the default (primary) z-button like the guest Continue button and
  // Stripe's own pay button. Color overrides passed through class can't beat
  // the variant's dark: classes, which is how VIEW TICKETS once rendered green
  // text on a pink fill.
  describe('primary checkout actions', () => {
    it('renders VIEW TICKETS as a plain primary button', async () => {
      fixture.componentRef.setInput('isGuest', false);
      fixture.componentRef.setInput('paymentStatus', 'success');
      await fixture.whenStable();

      expect(await harness.isViewTicketsVisible()).toBe(true);
      expect(await harness.getViewTicketsType()).toBe('default');
      expect(await harness.viewTicketsHasClass('text-primary-foreground')).toBe(
        true,
      );
      expect(await harness.viewTicketsHasClass('bg-primary')).toBe(true);
    });

    it('renders GET TICKET as a plain primary button', async () => {
      const freeTier = {
        id: 'regular',
        name: 'Regular',
        pricing: {kind: 'fixed' as const, priceCents: 0},
      };
      fixture.componentRef.setInput('isGuest', false);
      fixture.componentRef.setInput(
        'event',
        stubEvent({ticketTiers: [freeTier]}),
      );
      fixture.componentRef.setInput('selectedTier', freeTier);
      fixture.componentRef.setInput('totalAmount', 0);
      await fixture.whenStable();

      expect(await harness.getFreeTicketType()).toBe('default');
      expect(await harness.freeTicketHasClass('text-primary-foreground')).toBe(
        true,
      );
      expect(await harness.freeTicketHasClass('bg-primary')).toBe(true);
    });
  });

  describe('max ticket notice copy', () => {
    it('omits the vetting referral for public events and pluralizes when remaining > 1', async () => {
      fixture.componentRef.setInput('event', stubEvent({visibility: 'public'}));
      fixture.componentRef.setInput('maxTickets', 2);
      fixture.componentRef.setInput('isAtMaxTickets', true);
      await fixture.whenStable();

      const text = await harness.getHostText();

      expect(text).toContain(
        'You can buy up to 2 more tickets for this event.',
      );
      expect(text).not.toContain(
        'Have your friends complete the vetting process.',
      );
    });

    it('keeps the vetting referral for vetted events', async () => {
      fixture.componentRef.setInput(
        'event',
        stubEvent({visibility: 'public_viewable'}),
      );
      fixture.componentRef.setInput('maxTickets', 2);
      fixture.componentRef.setInput('isAtMaxTickets', true);
      await fixture.whenStable();

      const text = await harness.getHostText();

      expect(text).toContain(
        'You can buy up to 2 more tickets for this event.',
      );
      expect(text).toContain('Have your friends complete the vetting process.');
    });

    it('uses singular copy when remaining is exactly 1', async () => {
      fixture.componentRef.setInput('event', stubEvent({visibility: 'public'}));
      fixture.componentRef.setInput('maxTickets', 1);
      fixture.componentRef.setInput('isAtMaxTickets', true);
      await fixture.whenStable();

      const text = await harness.getHostText();

      expect(text).toContain('You can buy 1 more ticket for this event.');
      expect(text).not.toContain('1 more tickets');
    });

    it('names the tier when its own limit is what caps the quantity', async () => {
      fixture.componentRef.setInput(
        'event',
        stubEvent({visibility: 'public_viewable'}),
      );
      fixture.componentRef.setInput('maxTickets', 2);
      fixture.componentRef.setInput('isAtMaxTickets', true);
      fixture.componentRef.setInput('maxTicketsLimitingTier', {
        id: 'regular',
        name: 'Early Bird',
        pricing: {kind: 'fixed', priceCents: 1500},
        limit: 10,
      });
      await fixture.whenStable();

      const text = await harness.getHostText();

      expect(text).toContain('Only 2 left in the Early Bird tier.');
      expect(text).not.toContain('more tickets for this event');
      expect(text).not.toContain('vetting process');
    });
  });

  describe('Stripe payment footer', () => {
    it('hides secure checkout when totalAmount is 0', async () => {
      fixture.componentRef.setInput('totalAmount', 0);
      fixture.componentRef.setInput('selectedTier', REGULAR);
      await fixture.whenStable();

      expect(await harness.isStripePaymentVisible()).toBe(false);
      expect(await harness.isFreeTicketVisible()).toBe(true);
    });

    it('shows secure checkout when totalAmount is greater than 0', async () => {
      fixture.componentRef.setInput('totalAmount', 4000);
      fixture.componentRef.setInput('selectedTier', REGULAR);
      await fixture.whenStable();

      expect(await harness.isStripePaymentVisible()).toBe(true);
      expect(await harness.isStripePayButtonVisible()).toBe(true);
      expect(await harness.isFreeTicketVisible()).toBe(false);
    });
  });

  describe('m24 — invalid custom amount CTA (never a free claim on a paid event)', () => {
    it('shows a disabled paid CTA (not GET TICKET) when a below-min amount collapses the total to 0', async () => {
      // Paid $40 event, $5-$10 community tier, buyer typed $0 → below the min, so
      // totalAmount is 0 but a validation error is set. This must NOT morph into
      // the free "GET TICKET" claim path (which the backend rejects).
      fixture.componentRef.setInput('selectedTier', COMMUNITY);
      fixture.componentRef.setInput('customAmount', 0);
      fixture.componentRef.setInput('totalAmount', 0);
      fixture.componentRef.setInput('amountError', 'Minimum amount is $5.00');
      await fixture.whenStable();

      expect(await harness.isFreeTicketVisible()).toBe(false);
      expect(await harness.isStripePaymentVisible()).toBe(false);
      expect(await harness.isAmountInvalidVisible()).toBe(true);
      expect(await harness.isAmountInvalidCtaDisabled()).toBe(true);
      expect(await harness.getAmountInvalidMessage()).toContain(
        'Minimum amount is $5.00',
      );
    });

    it('shows the disabled CTA (not the live Stripe form) when an above-max amount keeps a positive total', async () => {
      // Community tier, $15 chosen against a $10 max → totalAmount > 0 but
      // invalid. The Stripe form must not mount for an amount the server rejects.
      fixture.componentRef.setInput('selectedTier', COMMUNITY);
      fixture.componentRef.setInput('customAmount', 1500);
      fixture.componentRef.setInput('totalAmount', 1500);
      fixture.componentRef.setInput('amountError', 'Maximum amount is $10.00');
      await fixture.whenStable();

      expect(await harness.isStripePaymentVisible()).toBe(false);
      expect(await harness.isFreeTicketVisible()).toBe(false);
      expect(await harness.isAmountInvalidVisible()).toBe(true);
      expect(await harness.isAmountInvalidCtaDisabled()).toBe(true);
    });

    it('shows the disabled CTA with the reason when no tier can be bought', async () => {
      fixture.componentRef.setInput('soldOutTierIds', new Set(['regular']));
      fixture.componentRef.setInput(
        'salesStoppedTierIds',
        new Set(['supporter', 'notaflof']),
      );
      fixture.componentRef.setInput('selectedTier', null);
      fixture.componentRef.setInput('unitAmount', 0);
      fixture.componentRef.setInput('totalAmount', 0);
      fixture.componentRef.setInput('amountError', 'No tiers are available');
      await fixture.whenStable();

      expect(await harness.isFreeTicketVisible()).toBe(false);
      expect(await harness.isStripePaymentVisible()).toBe(false);
      expect(await harness.isAmountInvalidCtaDisabled()).toBe(true);
      expect(await harness.getAmountInvalidMessage()).toBe(
        'No tiers are available',
      );
    });

    it('still shows the free GET TICKET path for a genuinely free ticket (no error)', async () => {
      fixture.componentRef.setInput('selectedTier', REGULAR);
      fixture.componentRef.setInput('customAmount', 0);
      fixture.componentRef.setInput('totalAmount', 0);
      fixture.componentRef.setInput('amountError', null);
      await fixture.whenStable();

      expect(await harness.isAmountInvalidVisible()).toBe(false);
      expect(await harness.isFreeTicketVisible()).toBe(true);
    });

    it('locks quantity controls while the checkout session is locked (m25)', async () => {
      // Quantity 2 with room to move (not at max, above 1) so the disabled
      // state is driven purely by checkoutLocked, not the min/max clamps.
      fixture.componentRef.setInput('selectedTier', REGULAR);
      fixture.componentRef.setInput('ticketQuantity', 2);
      fixture.componentRef.setInput('isAtMaxTickets', false);
      fixture.componentRef.setInput('totalAmount', 8000);
      fixture.componentRef.setInput('checkoutLocked', false);
      await fixture.whenStable();

      expect(await harness.isIncreaseDisabled()).toBe(false);
      expect(await harness.isDecreaseDisabled()).toBe(false);

      fixture.componentRef.setInput('checkoutLocked', true);
      await fixture.whenStable();

      expect(await harness.isIncreaseDisabled()).toBe(true);
      expect(await harness.isDecreaseDisabled()).toBe(true);
    });
  });

  describe('success copy', () => {
    it('uses claimed copy for authenticated free tickets', async () => {
      fixture.componentRef.setInput('paymentStatus', 'success');
      fixture.componentRef.setInput('totalAmount', 0);
      fixture.componentRef.setInput('isGuest', false);
      await fixture.whenStable();

      const text = await harness.getHostText();
      expect(text).toMatch(
        /Ticket claimed\. Your ticket\(s\) have been added to your wallet\./,
      );
      expect(text).not.toContain('Payment successful.');
    });

    it('keeps payment copy for authenticated paid orders', async () => {
      fixture.componentRef.setInput('paymentStatus', 'success');
      fixture.componentRef.setInput('totalAmount', 4000);
      fixture.componentRef.setInput('isGuest', false);
      await fixture.whenStable();

      const text = await harness.getHostText();
      expect(text).toContain(
        'Payment successful. Your tickets have been added to your wallet.',
      );
    });
  });

  describe('guest ToS assent (BRA-455)', () => {
    // Puts the sidebar into the guest ticket-selection view (email already
    // collected) so the payment gate cascade renders.
    function asGuestWithEmail(): void {
      fixture.componentRef.setInput('isGuest', true);
      fixture.componentRef.setInput('guestEmail', 'guest@example.com');
      fixture.componentRef.setInput('selectedTier', REGULAR);
    }

    it('shows the assent block and gates the Stripe mount until accepted', async () => {
      asGuestWithEmail();
      fixture.componentRef.setInput('totalAmount', 4000);
      fixture.componentRef.setInput('termsAccepted', false);
      await fixture.whenStable();

      expect(await harness.isTermsCheckboxVisible()).toBe(true);
      expect(await harness.isStripePaymentVisible()).toBe(false);

      fixture.componentRef.setInput('termsAccepted', true);
      await fixture.whenStable();

      // Checkbox stays visible above the now-mounted payment element.
      expect(await harness.isTermsCheckboxVisible()).toBe(true);
      expect(await harness.isStripePaymentVisible()).toBe(true);
    });

    it('keeps the free ticket button disabled until terms are accepted', async () => {
      asGuestWithEmail();
      fixture.componentRef.setInput('totalAmount', 0);
      fixture.componentRef.setInput('termsAccepted', false);
      await fixture.whenStable();

      expect(await harness.isTermsCheckboxVisible()).toBe(true);
      expect(await harness.isFreeTicketVisible()).toBe(true);
      expect(await harness.isFreeTicketEnabled()).toBe(false);

      fixture.componentRef.setInput('termsAccepted', true);
      await fixture.whenStable();

      expect(await harness.isFreeTicketEnabled()).toBe(true);
    });

    it('gates a free guest claim on terms even when organizer payment setup is incomplete', async () => {
      asGuestWithEmail();
      fixture.componentRef.setInput(
        'event',
        stubEvent({ticketTiers: [FREE], organizerPaymentReady: false}),
      );
      fixture.componentRef.setInput('totalAmount', 0);
      fixture.componentRef.setInput('termsAccepted', false);
      await fixture.whenStable();

      expect(await harness.isPaymentSetupIncomplete()).toBe(false);
      expect(await harness.isTermsCheckboxVisible()).toBe(true);
      expect(await harness.isFreeTicketVisible()).toBe(true);
      expect(await harness.isFreeTicketEnabled()).toBe(false);

      fixture.componentRef.setInput('termsAccepted', true);
      await fixture.whenStable();

      expect(await harness.isFreeTicketEnabled()).toBe(true);
    });

    it('links to the terms of service and privacy policy pages', async () => {
      asGuestWithEmail();
      fixture.componentRef.setInput('totalAmount', 4000);
      fixture.componentRef.setInput('termsAccepted', false);
      await fixture.whenStable();

      const hrefs = await harness.getTermsLinkHrefs();
      expect(hrefs.terms).toBe('/terms');
      expect(hrefs.privacy).toBe('/privacy');
    });

    it('emits termsAcceptedChange when the checkbox is toggled', async () => {
      asGuestWithEmail();
      fixture.componentRef.setInput('totalAmount', 4000);
      fixture.componentRef.setInput('termsAccepted', false);
      await fixture.whenStable();

      const emitSpy = vi.spyOn(component.termsAcceptedChange, 'emit');

      await harness.toggleTerms();

      expect(emitSpy).toHaveBeenCalledWith(true);
    });

    it('shows no assent checkbox for signed-in users', async () => {
      fixture.componentRef.setInput('isGuest', false);
      fixture.componentRef.setInput('selectedTier', REGULAR);
      fixture.componentRef.setInput('totalAmount', 4000);
      await fixture.whenStable();

      expect(await harness.isTermsCheckboxVisible()).toBe(false);
      expect(await harness.isStripePaymentVisible()).toBe(true);
    });

    it('does not disable the free ticket button for signed-in users', async () => {
      fixture.componentRef.setInput('isGuest', false);
      fixture.componentRef.setInput('selectedTier', REGULAR);
      fixture.componentRef.setInput('totalAmount', 0);
      await fixture.whenStable();

      expect(await harness.isTermsCheckboxVisible()).toBe(false);
      expect(await harness.isFreeTicketVisible()).toBe(true);
      expect(await harness.isFreeTicketEnabled()).toBe(true);
    });
  });

  describe('vetted-only tiers', () => {
    const MEMBERS: EventTicketTier = {
      id: 'members',
      name: 'Members',
      pricing: {kind: 'fixed', priceCents: 1500},
      visibility: 'public_viewable',
    };
    const VIP: EventTicketTier = {
      id: 'vip',
      name: 'VIP',
      pricing: {kind: 'fixed', priceCents: 9000},
      visibility: 'private',
    };

    async function showTiers(
      options: {
        tiers?: EventTicketTier[];
        locked?: string[] | null;
        visibility?: 'public' | 'public_viewable';
        isGuest?: boolean;
        guestEmail?: string | null;
        pending?: boolean;
      } = {},
    ): Promise<void> {
      const ref = fixture.componentRef;
      ref.setInput(
        'event',
        stubEvent({
          visibility: options.visibility ?? 'public',
          organizerId: 'org123' as Id<'organizers'>,
          organizer: {slug: 'void-collective'} as EventDetail['organizer'],
          ticketTiers: options.tiers ?? [REGULAR, MEMBERS],
        }),
      );
      ref.setInput(
        'lockedTierIds',
        options.locked === null ? null : new Set(options.locked ?? []),
      );
      ref.setInput('isGuest', options.isGuest ?? false);
      ref.setInput('guestEmail', options.guestEmail ?? null);
      ref.setInput('vettingApplicationPending', options.pending ?? false);
      await fixture.whenStable();
    }

    it('shows a locked tier priced, not struck through, and not pickable', async () => {
      await showTiers({locked: ['members']});
      const emitted: string[] = [];
      component.tierSelected.subscribe((id) => emitted.push(id));

      expect(await harness.getTierNames()).toEqual(['Regular', 'Members']);
      expect(await harness.isTierVettedLocked('members')).toBe(true);
      expect(await harness.getTierPriceText('members')).toBe('$15.00');
      expect(await harness.isTierPriceStruckThrough('members')).toBe(false);
      expect(await harness.isTierDisabled('members')).toBe(true);
      await harness.selectTier('members');
      expect(emitted).toEqual([]);
    });

    it('says sold out, not vetted only, for a locked tier that sold out', async () => {
      await showTiers({locked: ['members']});
      fixture.componentRef.setInput('soldOutTierIds', new Set(['members']));
      await fixture.whenStable();

      expect(await harness.isTierSoldOut('members')).toBe(true);
      expect(await harness.isTierVettedLocked('members')).toBe(false);
      expect(await harness.isLockedTiersNoteVisible()).toBe(false);
    });

    it('names a single locked tier in one note with a sign-in step for a guest', async () => {
      await showTiers({
        locked: ['members'],
        isGuest: true,
        guestEmail: 'guest@example.com',
      });

      expect(await harness.getLockedTiersNoteText()).toBe(
        'the Members rate is for vetted community members',
      );
      expect(await harness.hasLockedTiersNoteStrongEdge()).toBe(true);
      expect(await harness.countVettingSignInLinks()).toBe(1);
      // The guest is already buying another rate and may well be vetted, so
      // the step is plain "sign in", not "get started".
      expect(await harness.getCheckoutVettingSignInText()).toBe('sign in');
      expect(await harness.areVettingStepsButtons()).toBe(true);
      expect(await harness.countApplyForVettingLinks()).toBe(0);
      const href = await harness.getCheckoutVettingSignInHref();
      const url = new URL(href!, 'http://localhost');
      expect(url.pathname).toBe('/login');
      expect(url.searchParams.get('returnUrl')).toBe(
        '/events/event123?buy=true&source=sidebar#details',
      );
    });

    it('gives several locked tiers one note and one next step', async () => {
      const PATRON: EventTicketTier = {
        ...MEMBERS,
        id: 'patron',
        name: 'Patron',
      };
      await showTiers({
        tiers: [REGULAR, MEMBERS, PATRON],
        locked: ['members', 'patron'],
      });

      expect(await harness.isTierVettedLocked('members')).toBe(true);
      expect(await harness.isTierVettedLocked('patron')).toBe(true);
      expect(await harness.getLockedTiersNoteText()).toBe(
        'some rates are for vetted community members',
      );
      expect(await harness.countApplyForVettingLinks()).toBe(1);
      expect(await harness.countVettingSignInLinks()).toBe(0);
      expect(await harness.areVettingStepsButtons()).toBe(true);
    });

    it('sends a signed-in buyer who is not vetted to apply with this community', async () => {
      await showTiers({locked: ['members']});

      expect(await harness.getApplyForVettingHref()).toBe(
        '/vetting/void-collective',
      );
    });

    it('tells a buyer with an application in review to wait, without a link', async () => {
      await showTiers({locked: ['members'], pending: true});

      expect(await harness.isVettingPendingVisible()).toBe(true);
      expect(await harness.countApplyForVettingLinks()).toBe(0);
    });

    it('marks tiers a vetted buyer qualifies for and lets them pick one', async () => {
      await showTiers({tiers: [REGULAR, MEMBERS, VIP]});
      const emitted: string[] = [];
      component.tierSelected.subscribe((id) => emitted.push(id));

      expect(await harness.isTierVettedGranted('regular')).toBe(false);
      expect(await harness.isTierVettedGranted('members')).toBe(true);
      expect(await harness.isTierVettedGranted('vip')).toBe(true);
      expect(await harness.isTierDisabled('members')).toBe(false);
      expect(await harness.isLockedTiersNoteVisible()).toBe(false);
      await harness.selectTier('members');
      expect(emitted).toEqual(['members']);
    });

    it("never marks a tier as the buyer's before availability has loaded", async () => {
      await showTiers({tiers: [REGULAR, MEMBERS, VIP], locked: null});

      expect(await harness.isTierVettedGranted('members')).toBe(false);
      expect(await harness.isTierVettedGranted('vip')).toBe(false);
      expect(await harness.isTierVettedLocked('members')).toBe(false);
    });

    // A publicly viewable event already needs vetting to buy, so its tiers
    // look exactly as they did before tier visibility existed.
    it('does not mark a hidden tier on a publicly viewable event', async () => {
      await showTiers({tiers: [REGULAR, VIP], visibility: 'public_viewable'});

      expect(await harness.isTierVettedGranted('vip')).toBe(false);
      expect(await harness.isTierVettedLocked('vip')).toBe(false);
      expect(await harness.isLockedTiersNoteVisible()).toBe(false);
    });

    it('keeps the guest email step when the event itself needs vetting', async () => {
      await showTiers({isGuest: true, visibility: 'public_viewable'});
      fixture.componentRef.setInput('purchaseBlockedByVetting', true);
      await fixture.whenStable();

      expect(await harness.isGuestEmailStepVisible()).toBe(true);
    });

    it('does not mark tiers on a vetted event, where every tier is the same', async () => {
      await showTiers({tiers: [REGULAR, VIP]});
      fixture.componentRef.setInput(
        'event',
        stubEvent({visibility: 'private', ticketTiers: [REGULAR, VIP]}),
      );
      await fixture.whenStable();

      expect(await harness.isTierVettedGranted('vip')).toBe(false);
    });

    it('hints at vetted rates on the guest email step', async () => {
      await showTiers({locked: ['members'], isGuest: true});

      expect(await harness.isGuestEmailStepVisible()).toBe(true);
      expect(await harness.getGuestVettedHintText()).toBe(
        "the Members rate is for vetted community members. sign in first if you're vetted.",
      );
    });

    it('hints at several vetted rates without naming them', async () => {
      await showTiers({
        tiers: [REGULAR, MEMBERS, {...MEMBERS, id: 'patron', name: 'Patron'}],
        locked: ['members', 'patron'],
        isGuest: true,
      });

      expect(await harness.getGuestVettedHintText()).toBe(
        "some rates are for vetted community members. sign in first if you're vetted.",
      );
    });

    it('leaves the guest email step alone when nothing is locked', async () => {
      await showTiers({isGuest: true});

      expect(await harness.isGuestVettedHintVisible()).toBe(false);
    });

    it('shows the vetted-only panel, not the email step, when only locked tiers are left', async () => {
      await showTiers({locked: ['members'], isGuest: true});
      fixture.componentRef.setInput('purchaseBlockedByVetting', true);
      fixture.componentRef.setInput(
        'vettedOnlyMessage',
        'the Regular rate is sold out; the Members rate is still on sale for vetted community members',
      );
      fixture.componentRef.setInput('selectedTier', null);
      fixture.componentRef.setInput('soldOutTierIds', new Set(['regular']));
      await fixture.whenStable();

      expect(await harness.isGuestEmailStepVisible()).toBe(false);
      expect(await harness.isVettingRequiredVisible()).toBe(true);
      expect(await harness.getVettingRequiredMessage()).toBe(
        'the Regular rate is sold out; the Members rate is still on sale for vetted community members',
      );
      // The panel carries the one next step; the note under the list steps aside.
      expect(await harness.isLockedTiersNoteVisible()).toBe(false);
      expect(await harness.countVettingSignInLinks()).toBe(1);
      expect(await harness.isStripePaymentVisible()).toBe(false);
      expect(await harness.isFreeTicketVisible()).toBe(false);
    });
  });
});
