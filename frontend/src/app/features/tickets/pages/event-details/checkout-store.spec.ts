import {describe, it, expect, beforeEach} from 'vitest';
import {signal} from '@angular/core';
import type {WritableSignal} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {CheckoutStore, type SessionCreation} from './checkout-store';
import {AuthService} from '@/core/services/auth.service';
import {type EventDetail} from '@/core/models/event.types';
import {type Id} from '@convex/_generated/dataModel';
import type {EventTicketTier} from '@shared/domain/ticket-tier';

const REGULAR: EventTicketTier = {
  id: 'regular',
  name: 'Regular',
  pricing: {kind: 'fixed', priceCents: 2000},
};
const SUPPORTER: EventTicketTier = {
  id: 'supporter',
  name: 'Supporter',
  pricing: {kind: 'range', minCents: 2500},
};
const COMMUNITY: EventTicketTier = {
  id: 'notaflof',
  name: 'Community',
  pricing: {kind: 'range', minCents: 500, maxCents: 1000},
};

/**
 * Minimal Event stub with the fields the store reads. All other
 * Doc<'events'> fields are defaulted via the cast.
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

/** A created checkout session. */
function session(overrides: Partial<{orderId: string}> = {}): {
  orderId: string;
  stripeCheckoutSessionId: string;
  connectedAccountId: string | null;
} {
  return {
    orderId: 'order_1',
    stripeCheckoutSessionId: 'cs_1',
    connectedAccountId: null,
    ...overrides,
  };
}

describe('CheckoutStore', () => {
  let store: CheckoutStore;
  let event: WritableSignal<EventDetail | null>;
  let soldOutTierIds: WritableSignal<string[]>;
  let isSoldOut: WritableSignal<boolean>;
  let resaleEnabled: WritableSignal<boolean>;
  let resaleAvailable: WritableSignal<number>;
  let tierRemaining: WritableSignal<Record<string, number>>;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        CheckoutStore,
        {
          provide: AuthService,
          useValue: {email: () => null, user: () => null},
        },
      ],
    });
    store = TestBed.inject(CheckoutStore);
    event = signal<EventDetail | null>(stubEvent());
    soldOutTierIds = signal<string[]>([]);
    isSoldOut = signal(false);
    resaleEnabled = signal(false);
    resaleAvailable = signal(0);
    tierRemaining = signal<Record<string, number>>({});
    store.bind({
      event,
      remainingTickets: signal<number | null>(null),
      userTicketCount: signal(0),
      resaleEnabled,
      resaleAvailable,
      isSoldOut,
      soldOutTierIds,
      tierRemaining,
    });
  });

  describe('tier list and initial selection', () => {
    it('selects the first tier by default', () => {
      expect(store.selectedTier()?.id).toBe('regular');
    });

    it('selects the first tier that is not sold out', () => {
      soldOutTierIds.set(['regular']);
      expect(store.selectedTier()?.id).toBe('supporter');
    });

    it('resetPaymentForm returns to the first available tier at its minimum', () => {
      store.selectTier('notaflof');
      store.updateCustomAmountFromInput('9');
      store.updateQuantity(2);

      soldOutTierIds.set(['regular']);
      store.resetPaymentForm();

      expect(store.selectedTier()?.id).toBe('supporter');
      expect(store.customAmount()).toBe(2500);
      expect(store.ticketQuantity()).toBe(1);
      expect(store.amountError()).toBeNull();
    });
  });

  describe('fixed-price tier', () => {
    it('charges the tier price per ticket', () => {
      expect(store.unitAmount()).toBe(2000);
      store.updateQuantity(2);
      expect(store.totalAmount()).toBe(6000);
      expect(store.amountError()).toBeNull();
    });

    it('ignores slider and typed amounts', () => {
      store.updateCustomAmountFromSlider(100);
      store.updateCustomAmountFromInput('1');
      expect(store.unitAmount()).toBe(2000);
      expect(store.amountError()).toBeNull();
    });

    it('treats a $0 fixed tier as free with no error', () => {
      event.set(
        stubEvent({
          ticketTiers: [
            {id: 'free', name: 'Free', pricing: {kind: 'fixed', priceCents: 0}},
          ],
        }),
      );
      expect(store.totalAmount()).toBe(0);
      expect(store.amountError()).toBeNull();
    });
  });

  describe('range tier amount (frontend/backend parity)', () => {
    it("starts the amount at the organizer's default, and returns to it on every tier change", () => {
      event.set(
        stubEvent({
          ticketTiers: [
            REGULAR,
            {
              ...COMMUNITY,
              pricing: {
                kind: 'range',
                minCents: 500,
                maxCents: 1000,
                defaultCents: 800,
              },
            },
          ],
        }),
      );
      store.selectTier('notaflof');
      expect(store.customAmount()).toBe(800);
      expect(store.totalAmount()).toBe(800);
      store.updateCustomAmountFromInput('6');
      store.selectTier('regular');
      store.selectTier('notaflof');
      expect(store.customAmount()).toBe(800);
    });

    it('resets the amount to the new minimum on every tier change', () => {
      store.selectTier('notaflof');
      store.updateCustomAmountFromInput('8');
      store.selectTier('supporter');
      expect(store.customAmount()).toBe(2500);
      store.selectTier('notaflof');
      expect(store.customAmount()).toBe(500);
    });

    it('blocks an above-max slider amount and keeps the amount as chosen', () => {
      store.selectTier('notaflof');
      store.updateCustomAmountFromSlider(1500);

      expect(store.amountError()).toBe('Maximum amount is $10.00');
      expect(store.customAmount()).toBe(1500);
    });

    it('blocks a below-min slider amount', () => {
      store.selectTier('notaflof');
      store.updateCustomAmountFromSlider(200);

      expect(store.amountError()).toBe('Minimum amount is $5.00');
      expect(store.customAmount()).toBe(200);
    });

    it('clears the error once the amount is back in range', () => {
      store.selectTier('notaflof');
      store.updateCustomAmountFromInput('15');
      expect(store.amountError()).not.toBeNull();

      store.updateCustomAmountFromSlider(800);
      expect(store.amountError()).toBeNull();
      expect(store.customAmount()).toBe(800);
    });

    it('enforces the max on the typed input', () => {
      store.selectTier('notaflof');
      store.updateCustomAmountFromInput('12');

      expect(store.amountError()).toBe('Maximum amount is $10.00');
      expect(store.customAmount()).toBe(1200);
    });

    it('accepts the exact bounds', () => {
      store.selectTier('notaflof');
      store.updateCustomAmountFromInput('5');
      expect(store.amountError()).toBeNull();
      store.updateCustomAmountFromInput('10');
      expect(store.amountError()).toBeNull();
    });

    it('has no ceiling on an open-ended range', () => {
      store.selectTier('supporter');
      store.updateCustomAmountFromInput('5000');
      expect(store.amountError()).toBeNull();
      expect(store.customAmount()).toBe(500000);
    });

    it('enforces the minimum on an open-ended range', () => {
      store.selectTier('supporter');
      store.updateCustomAmountFromInput('24.99');
      expect(store.amountError()).toBe('Minimum amount is $25.00');
    });

    it('rounds typed amounts to whole cents', () => {
      store.selectTier('supporter');
      store.updateCustomAmountFromInput('30.556');
      expect(store.customAmount()).toBe(3056);
    });

    it('reports an unparseable or negative typed amount and keeps the last amount', () => {
      store.selectTier('notaflof');
      store.updateCustomAmountFromInput('7');
      store.updateCustomAmountFromInput('');
      expect(store.amountError()).toBe('Invalid amount');
      expect(store.customAmount()).toBe(700);

      store.updateCustomAmountFromInput('-3');
      expect(store.amountError()).toBe('Invalid amount');

      store.updateCustomAmountFromSlider(600);
      expect(store.amountError()).toBeNull();
    });

    it('rejects a typed amount that parses to infinity', () => {
      store.selectTier('supporter');
      store.updateCustomAmountFromInput('1e400');
      expect(store.amountError()).toBe('Invalid amount');
      expect(store.amountUnparseable()).toBe(true);
    });

    it('flags the totals as stale while the typed amount is not a number', () => {
      store.selectTier('notaflof');
      store.updateCustomAmountFromInput('7');
      expect(store.amountUnparseable()).toBe(false);

      store.updateCustomAmountFromInput('');
      expect(store.amountUnparseable()).toBe(true);

      store.updateCustomAmountFromInput('8');
      expect(store.amountUnparseable()).toBe(false);
    });

    it('clears an invalid-input error when the tier changes', () => {
      store.selectTier('notaflof');
      store.updateCustomAmountFromInput('abc');
      store.selectTier('supporter');
      expect(store.amountError()).toBeNull();
    });

    it('treats a $0 amount on a range starting at $0 as free', () => {
      event.set(
        stubEvent({
          ticketTiers: [
            {
              id: 'pwyc',
              name: 'Pay what you can',
              pricing: {kind: 'range', minCents: 0, maxCents: 2000},
            },
          ],
        }),
      );
      expect(store.totalAmount()).toBe(0);
      expect(store.amountError()).toBeNull();
    });

    it('flags an amount that falls out of range after the organizer edits the tier', () => {
      store.selectTier('notaflof');
      store.updateCustomAmountFromInput('6');
      event.set(
        stubEvent({
          ticketTiers: [
            REGULAR,
            SUPPORTER,
            {...COMMUNITY, pricing: {kind: 'range', minCents: 700}},
          ],
        }),
      );
      expect(store.amountError()).toBe('Minimum amount is $7.00');
    });
  });

  describe('sold-out tiers', () => {
    it('refuses to select a sold-out tier', () => {
      soldOutTierIds.set(['notaflof']);
      store.selectTier('notaflof');
      expect(store.selectedTier()?.id).toBe('regular');
    });

    it('refuses an id that is not one of the event tiers', () => {
      store.selectTier('tier_unknown');
      expect(store.selectedTier()?.id).toBe('regular');
    });

    it('moves off a tier that sells out while the buyer is choosing', () => {
      store.selectTier('notaflof');
      store.updateCustomAmountFromInput('9');

      soldOutTierIds.set(['notaflof']);

      expect(store.selectedTier()?.id).toBe('regular');
      expect(store.totalAmount()).toBe(2000);
      expect(store.amountError()).toBeNull();
    });

    it('lands on the next available tier at its minimum when earlier ones are sold out', () => {
      store.selectTier('notaflof');
      soldOutTierIds.set(['regular', 'notaflof']);

      expect(store.selectedTier()?.id).toBe('supporter');
      expect(store.customAmount()).toBe(2500);
    });

    it('moves off a tier the organizer removed', () => {
      store.selectTier('notaflof');
      event.set(stubEvent({ticketTiers: [REGULAR, SUPPORTER]}));
      expect(store.selectedTier()?.id).toBe('regular');
    });

    it('keeps the tier pinned while a checkout session is being created', () => {
      // The buyer's own hold can be what exhausts the tier. Moving the
      // selection then would make the displayed total drift from the charge.
      store.selectTier('notaflof');
      store.updateCustomAmountFromInput('9');
      store.beginSessionCreation();

      soldOutTierIds.set(['notaflof']);

      expect(store.selectedTier()?.id).toBe('notaflof');
      expect(store.totalAmount()).toBe(900);
    });

    it('keeps the tier pinned while a claim or payment is processing or finished', () => {
      store.selectTier('notaflof');
      store.paymentStatus.set('processing');
      soldOutTierIds.set(['notaflof']);
      expect(store.selectedTier()?.id).toBe('notaflof');

      store.paymentStatus.set('success');
      expect(store.selectedTier()?.id).toBe('notaflof');
    });

    it('releases the pinned tier once the buyer retries after a TIER_SOLD_OUT error', () => {
      store.selectTier('notaflof');
      store.setPaymentError(
        'There are not enough tickets left in that tier. Choose fewer tickets or another tier.',
      );
      soldOutTierIds.set(['notaflof']);
      expect(store.selectedTier()?.id).toBe('notaflof');

      store.retryPayment();

      expect(store.paymentStatus()).toBe('idle');
      expect(store.selectedTier()?.id).toBe('regular');
      store.selectTier('supporter');
      expect(store.selectedTier()?.id).toBe('supporter');
    });

    it('reports that no tier can be chosen when every tier is sold out', () => {
      soldOutTierIds.set(['regular', 'supporter', 'notaflof']);
      expect(store.selectedTier()).toBeNull();
      expect(store.totalAmount()).toBe(0);
      expect(store.amountError()).toBe('Every tier is sold out');
    });

    it('reports that nothing is on sale for an event without tiers', () => {
      event.set(stubEvent({ticketTiers: []}));
      expect(store.selectedTier()).toBeNull();
      expect(store.amountError()).toBe('No tickets are on sale');
    });

    it('refuses a $0 resale purchase, which the server cannot sell', () => {
      event.set(
        stubEvent({
          ticketTiers: [
            {
              id: 'pwyc',
              name: 'Pay what you can',
              pricing: {kind: 'range', minCents: 0, maxCents: 2000},
            },
            {id: 'free', name: 'Free', pricing: {kind: 'fixed', priceCents: 0}},
          ],
        }),
      );
      isSoldOut.set(true);
      resaleEnabled.set(true);
      resaleAvailable.set(1);

      expect(store.amountError()).toBe(
        'Resale tickets need an amount above $0',
      );
      store.updateCustomAmountFromSlider(500);
      expect(store.amountError()).toBeNull();

      store.selectTier('free');
      expect(store.amountError()).toBe('Free tickets are not sold on resale');
    });

    it('ignores tier sell-outs for a resale purchase', () => {
      // Resale opens only once primary stock is gone, and listings are matched
      // by tier, so an exhausted tier is exactly what resale sells.
      isSoldOut.set(true);
      resaleEnabled.set(true);
      resaleAvailable.set(1);
      soldOutTierIds.set(['regular', 'supporter', 'notaflof']);

      expect(store.isResalePurchase()).toBe(true);
      expect(store.soldOutTierIds().size).toBe(0);
      expect(store.selectedTier()?.id).toBe('regular');
      store.selectTier('notaflof');
      expect(store.selectedTier()?.id).toBe('notaflof');
    });
  });

  describe('stopped tiers', () => {
    const stop = (tier: EventTicketTier): EventTicketTier => ({
      ...tier,
      salesStopped: true,
    });

    it('lists stopped tiers as stopped', () => {
      event.set(
        stubEvent({ticketTiers: [REGULAR, stop(SUPPORTER), COMMUNITY]}),
      );
      expect([...store.salesStoppedTierIds()]).toEqual(['supporter']);
    });

    it('never selects a stopped tier by default', () => {
      event.set(
        stubEvent({ticketTiers: [stop(REGULAR), SUPPORTER, COMMUNITY]}),
      );
      expect(store.selectedTier()?.id).toBe('supporter');
    });

    it('refuses to select a stopped tier', () => {
      event.set(
        stubEvent({ticketTiers: [REGULAR, SUPPORTER, stop(COMMUNITY)]}),
      );
      store.selectTier('notaflof');
      expect(store.selectedTier()?.id).toBe('regular');
    });

    it('moves off a tier the organizer stops while the buyer is choosing', () => {
      store.selectTier('notaflof');
      store.updateCustomAmountFromInput('9');

      event.set(
        stubEvent({ticketTiers: [REGULAR, SUPPORTER, stop(COMMUNITY)]}),
      );

      expect(store.selectedTier()?.id).toBe('regular');
      expect(store.totalAmount()).toBe(2000);
      expect(store.amountError()).toBeNull();
    });

    it('resetPaymentForm skips stopped tiers', () => {
      event.set(
        stubEvent({ticketTiers: [stop(REGULAR), SUPPORTER, COMMUNITY]}),
      );
      store.selectTier('notaflof');
      store.resetPaymentForm();
      expect(store.selectedTier()?.id).toBe('supporter');
    });

    it('releases the pinned tier once the buyer retries after a TIER_NOT_ON_SALE error', () => {
      store.selectTier('notaflof');
      store.setPaymentError(
        'That tier is no longer on sale. Choose another tier.',
      );
      event.set(
        stubEvent({ticketTiers: [REGULAR, SUPPORTER, stop(COMMUNITY)]}),
      );
      expect(store.selectedTier()?.id).toBe('notaflof');

      store.retryPayment();

      expect(store.selectedTier()?.id).toBe('regular');
      store.selectTier('notaflof');
      expect(store.selectedTier()?.id).toBe('regular');
    });

    it('reports that ticket sales have ended when every tier is stopped', () => {
      event.set(
        stubEvent({
          ticketTiers: [stop(REGULAR), stop(SUPPORTER), stop(COMMUNITY)],
        }),
      );
      expect(store.selectedTier()).toBeNull();
      expect(store.totalAmount()).toBe(0);
      expect(store.amountError()).toBe('Ticket sales have ended');
    });

    it('reports that no tier is available when every tier is stopped or sold out', () => {
      event.set(
        stubEvent({ticketTiers: [stop(REGULAR), SUPPORTER, COMMUNITY]}),
      );
      soldOutTierIds.set(['supporter', 'notaflof']);
      expect(store.selectedTier()).toBeNull();
      expect(store.amountError()).toBe('No tiers are available');
    });

    it('ignores stopped tiers for a resale purchase', () => {
      isSoldOut.set(true);
      resaleEnabled.set(true);
      resaleAvailable.set(1);
      event.set(
        stubEvent({ticketTiers: [stop(REGULAR), SUPPORTER, COMMUNITY]}),
      );

      expect(store.salesStoppedTierIds().size).toBe(0);
      expect(store.selectedTier()?.id).toBe('regular');
    });
  });

  describe('m25 — lock engages when session creation starts', () => {
    it('is unlocked before any session activity', () => {
      expect(store.checkoutLocked()).toBe(false);
    });

    it('locks the moment session creation begins, before the session id lands', () => {
      store.beginSessionCreation();
      expect(store.checkoutLocked()).toBe(true);
      expect(store.activeCheckoutSessionId()).toBeNull();
    });

    it('stays locked once the active session id is set, after the in-flight flag clears', () => {
      const creation = store.beginSessionCreation();
      store.setActiveCheckoutSession(creation, session());
      store.endSessionCreation(creation);
      expect(store.checkoutLocked()).toBe(true);
    });

    it('releases the lock when session creation ends without a session id', () => {
      store.endSessionCreation(store.beginSessionCreation());
      expect(store.checkoutLocked()).toBe(false);
    });

    it('keeps the lock held for a newer creation when a stale creation ends (counter, not boolean)', () => {
      // A remount (stripeResetKey bump) can start a second creation while the
      // first is still pending. The stale creation's endSessionCreation must NOT
      // release the lock the newer creation is holding.
      const a = store.beginSessionCreation();
      const b = store.beginSessionCreation();
      expect(store.checkoutLocked()).toBe(true);

      store.endSessionCreation(a);
      expect(store.checkoutLocked()).toBe(true);

      store.endSessionCreation(b);
      expect(store.checkoutLocked()).toBe(false);
    });

    it('never drops below zero when endSessionCreation is over-called', () => {
      const creation = store.beginSessionCreation();
      store.endSessionCreation(creation);
      store.endSessionCreation(creation);
      expect(store.checkoutLocked()).toBe(false);

      store.beginSessionCreation();
      expect(store.checkoutLocked()).toBe(true);
    });
  });

  describe('m25 — structural mutation guards while locked', () => {
    it('ignores quantity, tier, slider and input changes once creation is in flight', () => {
      store.selectTier('notaflof');
      store.updateCustomAmountFromInput('8'); // valid within [5,10]
      const tierBefore = store.selectedTier();
      const amountBefore = store.customAmount();
      const totalBefore = store.totalAmount();

      store.beginSessionCreation();
      expect(store.checkoutLocked()).toBe(true);

      store.updateQuantity(1);
      store.selectTier('supporter');
      store.updateCustomAmountFromSlider(900);
      store.updateCustomAmountFromInput('7');

      expect(store.ticketQuantity()).toBe(1);
      expect(store.selectedTier()).toBe(tierBefore);
      expect(store.customAmount()).toBe(amountBefore);
      expect(store.totalAmount()).toBe(totalBefore);
    });
  });

  describe('quantity capped by the selected tier', () => {
    it('caps the quantity at what the selected tier has left', () => {
      tierRemaining.set({regular: 2});

      store.updateQuantity(5);

      expect(store.maxTickets()).toBe(2);
      expect(store.ticketQuantity()).toBe(2);
      expect(store.isAtMaxTickets()).toBe(true);
      expect(store.maxTicketsLimitingTier()?.id).toBe('regular');
    });

    it('keeps the per-person maximum when the tier has more left, or no limit', () => {
      tierRemaining.set({regular: 4});
      expect(store.maxTickets()).toBe(4);
      expect(store.maxTicketsLimitingTier()).toBeNull();

      store.selectTier('supporter');
      expect(store.maxTickets()).toBe(4);
      expect(store.maxTicketsLimitingTier()).toBeNull();
    });

    it('brings the quantity down when the buyer switches to a tier with less left', () => {
      tierRemaining.set({supporter: 1});
      store.updateQuantity(3);
      expect(store.ticketQuantity()).toBe(4);

      store.selectTier('supporter');

      expect(store.ticketQuantity()).toBe(1);
      expect(store.totalAmount()).toBe(2500);
    });

    it('brings the quantity down when availability drops while choosing', () => {
      store.updateQuantity(3);

      tierRemaining.set({regular: 3});

      expect(store.ticketQuantity()).toBe(3);
    });

    it('leaves the quantity alone while the selection is pinned', () => {
      store.updateQuantity(3);
      store.beginSessionCreation();

      // The buyer's own hold is what used the tier up.
      tierRemaining.set({regular: 0});

      expect(store.ticketQuantity()).toBe(4);
      expect(store.totalAmount()).toBe(8000);
    });

    it('ignores tier limits for a resale purchase', () => {
      isSoldOut.set(true);
      resaleEnabled.set(true);
      resaleAvailable.set(1);
      tierRemaining.set({regular: 0});

      expect(store.maxTicketsLimitingTier()).toBeNull();
      expect(store.checkoutQuantity()).toBe(1);
    });
  });

  describe('price committed when checkout starts', () => {
    // The server charges the amount the order was opened with, so an open
    // checkout keeps showing that price; organizer edits apply to the next one.
    function editTier(tierId: string, edit: Partial<EventTicketTier>): void {
      event.set(
        stubEvent({
          ticketTiers: [REGULAR, SUPPORTER, COMMUNITY].map((tier) =>
            tier.id === tierId ? {...tier, ...edit} : tier,
          ),
        }),
      );
    }

    it('returns the selection it commits, which is what the store then shows', () => {
      store.selectTier('notaflof');
      store.updateCustomAmountFromInput('6');
      store.updateQuantity(1);

      const {commitment} = store.beginSessionCreation();

      expect(commitment).toEqual({
        tier: COMMUNITY,
        tierIndex: 2,
        unitAmount: 600,
        quantity: 2,
        isResale: false,
        maxTickets: 4,
        limitedByTier: false,
      });
      expect(store.totalAmount()).toBe(1200);
    });

    it('keeps the amount and total when the organizer raises a range minimum above it', () => {
      store.selectTier('notaflof');
      store.updateCustomAmountFromInput('6');
      store.updateQuantity(1);
      store.beginSessionCreation();

      editTier('notaflof', {
        pricing: {kind: 'range', minCents: 2000, maxCents: 3000},
      });

      expect(store.amountError()).toBeNull();
      expect(store.selectedTier()).toEqual(COMMUNITY);
      expect(store.unitAmount()).toBe(600);
      expect(store.totalAmount()).toBe(1200);
    });

    it('keeps the amount when the organizer lowers the maximum or switches the tier to fixed', () => {
      store.selectTier('notaflof');
      store.updateCustomAmountFromInput('9');
      store.beginSessionCreation();

      editTier('notaflof', {
        pricing: {kind: 'range', minCents: 500, maxCents: 700},
      });
      expect(store.amountError()).toBeNull();
      expect(store.totalAmount()).toBe(900);

      editTier('notaflof', {pricing: {kind: 'fixed', priceCents: 1500}});
      expect(store.amountError()).toBeNull();
      expect(store.selectedTier()?.pricing.kind).toBe('range');
      expect(store.totalAmount()).toBe(900);
    });

    it('keeps the total when a fixed tier is repriced, including to $0', () => {
      store.updateQuantity(1);
      store.beginSessionCreation();

      editTier('regular', {pricing: {kind: 'fixed', priceCents: 3500}});
      expect(store.unitAmount()).toBe(2000);
      expect(store.totalAmount()).toBe(4000);

      // A $0 total would offer the free claim in place of the paid hold.
      editTier('regular', {pricing: {kind: 'fixed', priceCents: 0}});
      expect(store.totalAmount()).toBe(4000);
      expect(store.amountError()).toBeNull();
    });

    it('stays a one-ticket resale purchase when primary stock reopens', () => {
      store.updateQuantity(2);
      isSoldOut.set(true);
      resaleEnabled.set(true);
      resaleAvailable.set(1);
      expect(store.checkoutQuantity()).toBe(1);
      store.beginSessionCreation();

      isSoldOut.set(false);
      resaleAvailable.set(0);

      expect(store.isResalePurchase()).toBe(true);
      expect(store.checkoutQuantity()).toBe(1);
      expect(store.totalAmount()).toBe(2000);
    });

    it('stays a primary purchase when the event sells out into resale', () => {
      store.updateQuantity(2);
      store.beginSessionCreation();

      isSoldOut.set(true);
      resaleEnabled.set(true);
      resaleAvailable.set(1);

      expect(store.isResalePurchase()).toBe(false);
      expect(store.checkoutQuantity()).toBe(3);
      expect(store.totalAmount()).toBe(6000);
    });

    it('does not list the committed tier as sold out or stopped, but still lists others', () => {
      store.selectTier('notaflof');
      store.beginSessionCreation();

      soldOutTierIds.set(['notaflof', 'regular']);
      editTier('notaflof', {salesStopped: true});

      expect([...store.soldOutTierIds()]).toEqual(['regular']);
      expect(store.salesStoppedTierIds().size).toBe(0);
      expect(store.selectedTier()?.id).toBe('notaflof');
    });

    it("keeps the quantity limit it had, so the buyer's own hold does not change the notice", () => {
      tierRemaining.set({regular: 2});
      store.updateQuantity(1);
      expect(store.maxTicketsLimitingTier()?.id).toBe('regular');
      store.beginSessionCreation();

      // The hold just opened is what used the tier up.
      tierRemaining.set({regular: 0});
      soldOutTierIds.set(['regular']);

      expect(store.maxTickets()).toBe(2);
      expect(store.maxTicketsLimitingTier()?.id).toBe('regular');
      expect(store.isAtMaxTickets()).toBe(true);
      expect(store.soldOutTierIds().has('regular')).toBe(false);
    });

    it('keeps the committed price through processing, success, and payment errors', () => {
      const creation = store.beginSessionCreation();
      store.setActiveCheckoutSession(creation, session());
      store.endSessionCreation(creation);
      editTier('regular', {pricing: {kind: 'fixed', priceCents: 0}});

      store.paymentStatus.set('processing');
      expect(store.totalAmount()).toBe(2000);
      store.paymentStatus.set('success');
      expect(store.totalAmount()).toBe(2000);
      store.setPaymentError('Your reservation expired');
      expect(store.totalAmount()).toBe(2000);
    });

    it('pins a free claim while it is processing and after it succeeds', () => {
      event.set(
        stubEvent({
          ticketTiers: [
            {id: 'free', name: 'Free', pricing: {kind: 'fixed', priceCents: 0}},
          ],
        }),
      );

      const claimed = store.beginFreeClaim();

      expect(claimed?.commitment.tier.id).toBe('free');
      expect(store.paymentStatus()).toBe('processing');
      event.set(
        stubEvent({
          ticketTiers: [
            {
              id: 'free',
              name: 'Free',
              pricing: {kind: 'fixed', priceCents: 1000},
            },
          ],
        }),
      );
      expect(store.totalAmount()).toBe(0);
      store.paymentStatus.set('success');
      expect(store.totalAmount()).toBe(0);
    });

    it('does not start a free claim when no tier can be chosen', () => {
      soldOutTierIds.set(['regular', 'supporter', 'notaflof']);
      expect(store.beginFreeClaim()).toBeNull();
      expect(store.paymentStatus()).toBe('idle');
    });

    describe('after the checkout ends, live prices apply again', () => {
      let creation: SessionCreation;

      beforeEach(() => {
        creation = store.beginSessionCreation();
      });

      function startedSession(): void {
        store.setActiveCheckoutSession(creation, session());
        store.endSessionCreation(creation);
      }

      function repriceRegular(): void {
        editTier('regular', {pricing: {kind: 'fixed', priceCents: 3500}});
        expect(store.totalAmount()).toBe(2000);
      }

      it('when the buyer closes checkout', () => {
        startedSession();
        repriceRegular();

        store.closeCheckout();
        store.resetSidebarState();

        expect(store.totalAmount()).toBe(3500);
        expect(store.beginSessionCreation().commitment?.unitAmount).toBe(3500);
      });

      it('when session creation fails', () => {
        repriceRegular();

        store.endSessionCreation(creation);

        expect(store.checkoutLocked()).toBe(false);
        expect(store.totalAmount()).toBe(3500);
      });

      it('when the buyer retries after a payment error', () => {
        startedSession();
        repriceRegular();
        store.setPaymentError('Your reservation expired');

        store.retryPayment();

        expect(store.totalAmount()).toBe(3500);
      });

      it('when the payment form resets', () => {
        startedSession();
        repriceRegular();

        store.resetPaymentForm();

        expect(store.totalAmount()).toBe(3500);
      });

      it('and a range amount the organizer moved out of bounds is flagged', () => {
        store.endSessionCreation(creation);
        store.selectTier('notaflof');
        store.updateCustomAmountFromInput('6');
        creation = store.beginSessionCreation();
        startedSession();
        editTier('notaflof', {pricing: {kind: 'range', minCents: 700}});
        expect(store.amountError()).toBeNull();

        store.retryPayment();

        expect(store.amountError()).toBe('Minimum amount is $7.00');
      });
    });
  });
  describe('the tier of an open checkout leaves the live event', () => {
    // The organizer hides the tier (or the buyer loses access to it) while
    // the buyer pays: the live event stops carrying it, but the order is open
    // and the server still completes it.
    function dropSupporter(): void {
      event.set(stubEvent({ticketTiers: [REGULAR, COMMUNITY]}));
    }

    beforeEach(() => {
      store.selectTier('supporter');
      store.updateCustomAmountFromInput('30');
    });

    it('keeps the tier listed, selected, and priced in its old place', () => {
      const creation = store.beginSessionCreation();
      store.setActiveCheckoutSession(creation, session());
      store.endSessionCreation(creation);

      dropSupporter();

      expect(store.ticketTiers().map(({id}) => id)).toEqual([
        'regular',
        'supporter',
        'notaflof',
      ]);
      expect(store.selectedTier()).toEqual(SUPPORTER);
      expect(store.totalAmount()).toBe(3000);
      expect(store.noTiersVisible()).toBe(false);
      expect(store.soldOutTierIds().has('supporter')).toBe(false);
      expect(store.amountError()).toBeNull();
    });

    it('keeps it while the session is still being created', () => {
      store.beginSessionCreation();
      dropSupporter();
      expect(store.ticketTiers().some(({id}) => id === 'supporter')).toBe(true);
      expect(store.selectedTier()?.id).toBe('supporter');
    });

    it('keeps it once the payment completed, until checkout closes', () => {
      const creation = store.beginSessionCreation();
      store.setActiveCheckoutSession(creation, session());
      store.endSessionCreation(creation);
      dropSupporter();
      store.paymentStatus.set('success');

      expect(store.selectedTier()?.id).toBe('supporter');

      store.closeCheckout();

      expect(store.ticketTiers().map(({id}) => id)).toEqual([
        'regular',
        'notaflof',
      ]);
      expect(store.selectedTier()?.id).toBe('regular');
    });

    it('drops it once the order is released and the buyer retries', () => {
      const creation = store.beginSessionCreation();
      store.setActiveCheckoutSession(creation, session());
      store.endSessionCreation(creation);
      dropSupporter();
      store.setPaymentError('Your reservation expired');

      expect(store.selectedTier()?.id).toBe('supporter');

      store.retryPayment();

      expect(store.ticketTiers().some(({id}) => id === 'supporter')).toBe(
        false,
      );
      expect(store.selectedTier()?.id).toBe('regular');
    });

    it('keeps the only tier, so the page never reads as nothing on sale', () => {
      event.set(stubEvent({ticketTiers: [SUPPORTER]}));
      store.selectTier('supporter');
      store.beginSessionCreation();

      event.set(stubEvent({ticketTiers: []}));

      expect(store.ticketTiers()).toEqual([SUPPORTER]);
      expect(store.noTiersVisible()).toBe(false);
    });

    it('does not keep a tier the buyer only picked, before checkout started', () => {
      dropSupporter();
      expect(store.ticketTiers().some(({id}) => id === 'supporter')).toBe(
        false,
      );
      expect(store.selectedTier()?.id).toBe('regular');
    });
  });

  describe('availability from the server', () => {
    it('uses the counts as given, with no client-side credit for a closed checkout', () => {
      tierRemaining.set({regular: 2});
      store.updateQuantity(1);
      const creation = store.beginSessionCreation();
      store.setActiveCheckoutSession(creation, session());
      store.endSessionCreation(creation);
      store.closeCheckout();

      tierRemaining.set({regular: 0});
      soldOutTierIds.set(['regular']);
      isSoldOut.set(true);

      expect(store.isSoldOut()).toBe(true);
      expect(store.soldOutTierIds().has('regular')).toBe(true);
    });

    it('lets the buyer pick any tier the server gives back capacity for', () => {
      // Capacity 1, and the buyer's own closed hold takes it: the server
      // reports both tiers as buyable for this buyer.
      event.set(
        stubEvent({
          ticketTiers: [
            {...REGULAR, limit: 10},
            {...SUPPORTER, limit: 10},
          ],
        }),
      );
      tierRemaining.set({regular: 1, supporter: 1});

      store.selectTier('supporter');

      expect(store.selectedTier()?.id).toBe('supporter');
      expect(store.maxTickets()).toBe(1);
      expect(store.amountError()).toBeNull();
    });

    it('counts a resale listing the server reports as available', () => {
      isSoldOut.set(true);
      resaleEnabled.set(true);
      resaleAvailable.set(1);

      expect(store.resaleAvailable()).toBe(1);
      expect(store.isResalePurchase()).toBe(true);
    });
  });

  describe('guest session used for availability', () => {
    it('keeps the latest guest session after checkout closes', () => {
      store.setGuestSession('first@example.com', 'token_first');
      store.closeCheckout();

      expect(store.guestSessionToken()).toBeNull();
      expect(store.holdOwnerGuestToken()).toBe('token_first');
    });

    it('switches to the session of a different email entered later', () => {
      store.setGuestSession('first@example.com', 'token_first');
      store.closeCheckout();
      store.setGuestSession('second@example.com', 'token_second');

      expect(store.holdOwnerGuestToken()).toBe('token_second');
    });
  });

  describe('guest email request', () => {
    it('blocks a second submit within one opening', () => {
      const first = store.beginGuestEmailSubmission();

      expect(first).not.toBeNull();
      expect(store.guestEmailSubmitting()).toBe(true);
      expect(store.beginGuestEmailSubmission()).toBeNull();
    });

    it('drops the request when checkout closes so the next opening can submit', () => {
      const stale = store.beginGuestEmailSubmission()!;
      store.closeCheckout();

      expect(store.guestEmailSubmitting()).toBe(false);
      expect(store.isCurrentGuestEmailSubmission(stale)).toBe(false);

      const next = store.beginGuestEmailSubmission()!;
      store.endGuestEmailSubmission(stale);

      expect(store.isCurrentGuestEmailSubmission(next)).toBe(true);
      expect(store.guestEmailSubmitting()).toBe(true);

      store.endGuestEmailSubmission(next);
      expect(store.guestEmailSubmitting()).toBe(false);
    });

    it('drops the request on sidebar and event resets', () => {
      const viaSidebar = store.beginGuestEmailSubmission()!;
      store.resetSidebarState();
      expect(store.isCurrentGuestEmailSubmission(viaSidebar)).toBe(false);

      const viaEvent = store.beginGuestEmailSubmission()!;
      store.resetPaymentForm();
      expect(store.isCurrentGuestEmailSubmission(viaEvent)).toBe(false);
    });
  });

  describe('free claim identity', () => {
    beforeEach(() => {
      event.set(
        stubEvent({
          ticketTiers: [
            {id: 'free', name: 'Free', pricing: {kind: 'fixed', priceCents: 0}},
          ],
        }),
      );
    });

    it('belongs to the open checkout until it closes', () => {
      const claim = store.beginFreeClaim()!;
      expect(store.isCurrentFreeClaim(claim)).toBe(true);

      store.closeCheckout();

      expect(store.isCurrentFreeClaim(claim)).toBe(false);
    });

    it('is not current once a newer claim starts', () => {
      const first = store.beginFreeClaim()!;
      store.closeCheckout();
      const second = store.beginFreeClaim()!;

      expect(store.isCurrentFreeClaim(first)).toBe(false);
      expect(store.isCurrentFreeClaim(second)).toBe(true);
    });
  });

  describe('minimum card payment', () => {
    const QUARTER: EventTicketTier = {
      id: 'quarter',
      name: 'Quarter',
      pricing: {kind: 'fixed', priceCents: 25},
    };
    const CHEAP_RANGE: EventTicketTier = {
      id: 'cheap_range',
      name: 'Cheap Range',
      pricing: {kind: 'range', minCents: 0, maxCents: 500},
    };

    beforeEach(() => {
      event.set(stubEvent({ticketTiers: [QUARTER, CHEAP_RANGE]}));
    });

    it('tells the buyer to add tickets when one $0.25 ticket is below it', () => {
      expect(store.totalAmount()).toBe(25);
      expect(store.amountError()).toBe(
        'Minimum card payment is $0.50. Choose at least 2 tickets',
      );
    });

    it('accepts two $0.25 tickets', () => {
      store.updateQuantity(1);

      expect(store.totalAmount()).toBe(50);
      expect(store.amountError()).toBeNull();
    });

    it('tells the buyer to raise a range amount below it', () => {
      store.selectTier('cheap_range');
      store.updateCustomAmountFromInput('0.25');

      expect(store.amountError()).toBe(
        'Minimum card payment is $0.50. Choose a higher amount',
      );
    });

    it('keeps a $0 claim valid', () => {
      store.selectTier('cheap_range');
      store.updateCustomAmountFromInput('0');

      expect(store.totalAmount()).toBe(0);
      expect(store.amountError()).toBeNull();
    });

    it('applies to a one-ticket resale purchase', () => {
      isSoldOut.set(true);
      resaleEnabled.set(true);
      resaleAvailable.set(1);
      store.selectTier('cheap_range');
      store.updateCustomAmountFromInput('0.25');

      expect(store.isResalePurchase()).toBe(true);
      expect(store.amountError()).toBe(
        'Minimum card payment is $0.50. Choose a higher amount',
      );
    });

    it('cannot suggest more tickets past the quantity limit', () => {
      tierRemaining.set({quarter: 1});

      expect(store.amountError()).toBe('Minimum card payment is $0.50');
    });
  });

  describe('closing checkout while a session is being created', () => {
    it('unlocks at once and ignores the late result', () => {
      const creation = store.beginSessionCreation();
      store.closeCheckout();
      expect(store.checkoutLocked()).toBe(false);

      store.setActiveCheckoutSession(creation, session());
      store.endSessionCreation(creation);

      expect(store.activeCheckoutSessionId()).toBeNull();
      expect(store.activeOrderId()).toBeNull();
      expect(store.checkoutLocked()).toBe(false);
    });

    it('does not let the late end release a newer creation', () => {
      const stale = store.beginSessionCreation();
      store.closeCheckout();
      store.beginSessionCreation();

      store.endSessionCreation(stale);

      expect(store.checkoutLocked()).toBe(true);
    });

    it('ignores a result superseded by a newer creation', () => {
      const first = store.beginSessionCreation();
      const second = store.beginSessionCreation();

      store.setActiveCheckoutSession(first, session({orderId: 'order_old'}));
      expect(store.activeOrderId()).toBeNull();

      store.setActiveCheckoutSession(second, session({orderId: 'order_new'}));
      expect(store.activeOrderId()).toBe('order_new');
    });
  });

  describe('resale tiers with listings', () => {
    let resaleTierIds: WritableSignal<string[] | null>;

    beforeEach(() => {
      resaleTierIds = signal<string[] | null>(null);
      store.bind({
        event,
        remainingTickets: signal<number | null>(null),
        userTicketCount: signal(0),
        resaleEnabled,
        resaleAvailable,
        isSoldOut,
        soldOutTierIds,
        tierRemaining,
        resaleTierIds,
      });
      isSoldOut.set(true);
      resaleEnabled.set(true);
      resaleAvailable.set(1);
    });

    it('preselects the first tier with a listed resale ticket', () => {
      resaleTierIds.set(['notaflof']);

      expect(store.selectedTier()?.id).toBe('notaflof');
      expect([...store.soldOutTierIds()]).toEqual(['regular', 'supporter']);
    });

    it('stays out of resale mode when only the buyer own listing exists (resaleTierIds empty)', () => {
      resaleTierIds.set([]);

      expect(store.isResalePurchase()).toBe(false);
    });
  });

  describe('adversarial checkout edge cases', () => {
    it('marks non-safe huge numeric inputs as unparseable instead of overflowing', () => {
      store.selectTier('notaflof');
      store.updateCustomAmountFromInput('1e307');

      expect(store.amountUnparseable()).toBe(true);
      expect(store.amountError()).toBe('Invalid amount');
    });

    it('blocks primary checkout via amountError when maxTickets reaches zero', () => {
      tierRemaining.set({regular: 0});
      soldOutTierIds.set([]);

      expect(store.maxTickets()).toBe(0);
      expect(store.amountError()).toBe(
        "You've reached the ticket limit for this event",
      );
    });

    it('scopes in-flight session creations by eventId', () => {
      // A stale session creation from Event A returns false after switching to Event B.
      const staleCreation = store.beginSessionCreation();
      event.set({...event()!, _id: 'evt_third' as EventDetail['_id']});
      expect(store.setActiveCheckoutSession(staleCreation, session())).toBe(
        false,
      );
      expect(store.activeOrderId()).toBeNull();
    });
  });

  describe('vetted-only tiers', () => {
    const MEMBERS: EventTicketTier = {
      id: 'members',
      name: 'Members',
      pricing: {kind: 'fixed', priceCents: 1000},
      visibility: 'public_viewable',
    };
    let lockedTierIds: WritableSignal<string[]>;

    beforeEach(() => {
      lockedTierIds = signal<string[]>([]);
      event.set(stubEvent({ticketTiers: [MEMBERS, REGULAR, SUPPORTER]}));
      store.bind({
        event,
        remainingTickets: signal<number | null>(null),
        userTicketCount: signal(0),
        resaleEnabled,
        resaleAvailable,
        isSoldOut,
        soldOutTierIds,
        tierRemaining,
        lockedTierIds,
      });
    });

    it('never preselects a locked tier', () => {
      lockedTierIds.set(['members']);
      expect(store.selectedTier()?.id).toBe('regular');
      expect(store.unitAmount()).toBe(2000);
    });

    it('preselects a vetted-only tier for a buyer who may buy it', () => {
      expect(store.selectedTier()?.id).toBe('members');
    });

    it('refuses to select a locked tier', () => {
      lockedTierIds.set(['members']);
      store.selectTier('members');
      expect(store.selectedTier()?.id).toBe('regular');
    });

    it('moves off a tier that becomes locked while the buyer is choosing', () => {
      store.updateQuantity(1);
      expect(store.selectedTier()?.id).toBe('members');

      lockedTierIds.set(['members']);

      expect(store.selectedTier()?.id).toBe('regular');
      expect(store.totalAmount()).toBe(4000);
    });

    it('moves off a selected tier that disappears from the list', () => {
      store.selectTier('supporter');
      event.set(stubEvent({ticketTiers: [MEMBERS, REGULAR]}));
      expect(store.selectedTier()?.id).toBe('members');
    });

    it('keeps the tier of an open checkout even if it becomes locked', () => {
      store.beginSessionCreation();
      lockedTierIds.set(['members']);
      expect(store.selectedTier()?.id).toBe('members');
      expect(store.lockedTierIds().has('members')).toBe(false);
      expect(store.vettedOnlyReason()).toBeNull();
    });

    it('rejoins the live list once a failed checkout is retried', () => {
      const creation = store.beginSessionCreation();
      lockedTierIds.set(['members']);
      store.endSessionCreation(creation);
      expect(store.selectedTier()?.id).toBe('regular');
    });

    it('has no vetted-only reason while an open tier can be bought', () => {
      lockedTierIds.set(['members']);
      expect(store.vettedOnlyReason()).toBeNull();
    });

    it('says every tier is vetted-only when all of them are locked', () => {
      event.set(stubEvent({ticketTiers: [MEMBERS]}));
      lockedTierIds.set(['members']);
      expect(store.selectedTier()).toBeNull();
      expect(store.vettedOnlyReason()).toBe('all-locked');
      expect(store.amountError()).toBe(
        'These rates are for vetted community members',
      );
      expect(store.vettedOnlyRates()).toEqual({
        goneRateNames: [],
        lockedRateNames: ['Members'],
      });
    });

    it('says the open tiers sold out when only locked ones are left', () => {
      lockedTierIds.set(['members']);
      soldOutTierIds.set(['regular', 'supporter']);
      expect(store.selectedTier()).toBeNull();
      expect(store.vettedOnlyReason()).toBe('sold-out');
      expect(store.amountError()).toBe(
        'The rates left are for vetted community members',
      );
      expect(store.vettedOnlyRates()).toEqual({
        goneRateNames: ['Regular', 'Supporter'],
        lockedRateNames: ['Members'],
      });
      expect(store.nothingLeftReason()).toBeNull();
    });

    it('says open sales ended when the open tiers are stopped', () => {
      lockedTierIds.set(['members']);
      event.set(
        stubEvent({
          ticketTiers: [
            MEMBERS,
            {...REGULAR, salesStopped: true},
            {...SUPPORTER, salesStopped: true},
          ],
        }),
      );
      expect(store.vettedOnlyReason()).toBe('sales-ended');
    });

    it('says the open tiers are gone when some sold out and some stopped', () => {
      lockedTierIds.set(['members']);
      soldOutTierIds.set(['regular']);
      event.set(
        stubEvent({
          ticketTiers: [MEMBERS, REGULAR, {...SUPPORTER, salesStopped: true}],
        }),
      );
      expect(store.vettedOnlyReason()).toBe('gone');
    });

    it('offers no vetted path when the locked tier is gone too', () => {
      lockedTierIds.set(['members']);
      soldOutTierIds.set(['regular', 'supporter', 'members']);
      expect(store.vettedOnlyReason()).toBeNull();
      expect(store.vettedOnlyRates()).toBeNull();
      expect(store.amountError()).toBe('Every tier is sold out');
      expect(store.nothingLeftReason()).toBe('sold-out');
    });

    // The server may still call the event on sale (a hidden tier has stock),
    // but nothing this buyer sees is left: the page must not offer checkout.
    it('finds nothing left when every visible tier is stopped and none is locked', () => {
      event.set(
        stubEvent({
          ticketTiers: [
            {...REGULAR, salesStopped: true},
            {...SUPPORTER, salesStopped: true},
          ],
        }),
      );
      expect(store.isSoldOut()).toBe(false);
      expect(store.nothingLeftReason()).toBe('sales-ended');
      expect(store.vettedOnlyReason()).toBeNull();
      expect(store.selectedTier()).toBeNull();
    });

    it('finds nothing left when visible tiers are sold out or stopped', () => {
      soldOutTierIds.set(['regular', 'members']);
      event.set(
        stubEvent({
          ticketTiers: [MEMBERS, REGULAR, {...SUPPORTER, salesStopped: true}],
        }),
      );
      expect(store.nothingLeftReason()).toBe('sold-out');
    });

    it('finds something left while one visible tier can be bought', () => {
      soldOutTierIds.set(['regular']);
      expect(store.nothingLeftReason()).toBeNull();
    });

    it('leaves nothing-left to the server once it reports the event sold out', () => {
      soldOutTierIds.set(['regular', 'supporter', 'members']);
      isSoldOut.set(true);
      expect(store.nothingLeftReason()).toBeNull();
    });

    it('does not report nothing left while a checkout is open', () => {
      store.beginSessionCreation();
      soldOutTierIds.set(['regular', 'supporter', 'members']);
      expect(store.nothingLeftReason()).toBeNull();
    });

    it('does not report nothing left when no tier is visible', () => {
      event.set(stubEvent({ticketTiers: []}));
      expect(store.nothingLeftReason()).toBeNull();
    });

    it('offers no vetted path once the event is sold out', () => {
      lockedTierIds.set(['members']);
      soldOutTierIds.set(['regular', 'supporter']);
      isSoldOut.set(true);
      expect(store.vettedOnlyReason()).toBeNull();
    });

    it('offers no vetted path for a resale purchase', () => {
      lockedTierIds.set(['members']);
      isSoldOut.set(true);
      resaleEnabled.set(true);
      resaleAvailable.set(1);
      expect(store.isResalePurchase()).toBe(true);
      expect(store.vettedOnlyReason()).toBeNull();
      expect(store.selectedTier()?.id).toBe('regular');
    });

    it('reports when the buyer can see no tier at all', () => {
      expect(store.noTiersVisible()).toBe(false);
      event.set(stubEvent({ticketTiers: []}));
      expect(store.noTiersVisible()).toBe(true);
      expect(store.selectedTier()).toBeNull();
      expect(store.vettedOnlyReason()).toBeNull();
    });

    it('never lets quantity or the amount act on a locked tier', () => {
      lockedTierIds.set(['members']);
      store.selectTier('supporter');
      store.updateCustomAmountFromInput('30');
      store.updateQuantity(1);
      expect(store.selectedTier()?.id).toBe('supporter');
      expect(store.totalAmount()).toBe(6000);
      expect(store.beginSessionCreation().commitment?.tier.id).toBe(
        'supporter',
      );
    });
  });
});
