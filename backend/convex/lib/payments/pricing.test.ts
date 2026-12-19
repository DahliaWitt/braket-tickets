import {describe, expect, it} from 'vitest';
import {
  MAX_ORDER_TOTAL_CENTS,
  MAX_TICKET_PRICE_CENTS,
  MIN_STRIPE_CHARGE_CENTS,
  type EventTicketTier,
} from '@shared/domain/ticket-tier';
import {
  assertPaidOrderMinAmount,
  canTierReachMinPaidOrder,
  isTierResalePayable,
  validateTierPricing,
} from './pricing';

const ticketTiers: EventTicketTier[] = [
  {id: 'general', name: 'General', pricing: {kind: 'fixed', priceCents: 2500}},
  {
    id: 'scale',
    name: 'Sliding Scale',
    pricing: {kind: 'range', minCents: 500, maxCents: 2000},
  },
  {id: 'patron', name: 'Patron', pricing: {kind: 'range', minCents: 4000}},
  {id: 'comp', name: 'Comp', pricing: {kind: 'fixed', priceCents: 0}},
];
const event = {ticketTiers};

describe('validateTierPricing', () => {
  it('returns the matched tier', () => {
    expect(
      validateTierPricing(event, {tier: 'general', totalAmount: 2500}),
    ).toBe(ticketTiers[0]);
  });

  it('requires price times quantity for a fixed tier', () => {
    expect(() =>
      validateTierPricing(event, {
        tier: 'general',
        totalAmount: 7500,
        quantity: 3,
      }),
    ).not.toThrow();
    expect(() =>
      validateTierPricing(event, {
        tier: 'general',
        totalAmount: 7400,
        quantity: 3,
      }),
    ).toThrow('Invalid amount for the General tier. Expected 7500, got 7400');
  });

  it('accepts a zero total for a free tier and rejects any charge', () => {
    expect(() =>
      validateTierPricing(event, {tier: 'comp', totalAmount: 0, quantity: 2}),
    ).not.toThrow();
    expect(() =>
      validateTierPricing(event, {tier: 'comp', totalAmount: 100}),
    ).toThrow('Invalid amount for the Comp tier');
  });

  it('checks the per-ticket amount against a bounded range', () => {
    for (const totalAmount of [1000, 4000]) {
      expect(() =>
        validateTierPricing(event, {tier: 'scale', totalAmount, quantity: 2}),
      ).not.toThrow();
    }
    expect(() =>
      validateTierPricing(event, {
        tier: 'scale',
        totalAmount: 998,
        quantity: 2,
      }),
    ).toThrow('Amount below the Sliding Scale tier minimum (500)');
    expect(() =>
      validateTierPricing(event, {
        tier: 'scale',
        totalAmount: 4002,
        quantity: 2,
      }),
    ).toThrow('Amount above the Sliding Scale tier maximum (2000)');
  });

  it('caps an open-ended range at the per-ticket maximum', () => {
    expect(() =>
      validateTierPricing(event, {
        tier: 'patron',
        totalAmount: MAX_TICKET_PRICE_CENTS,
      }),
    ).not.toThrow();
    expect(() =>
      validateTierPricing(event, {
        tier: 'patron',
        totalAmount: MAX_TICKET_PRICE_CENTS + 1,
      }),
    ).toThrow(
      `Amount above the Patron tier maximum (${MAX_TICKET_PRICE_CENTS})`,
    );
    expect(() =>
      validateTierPricing(event, {tier: 'patron', totalAmount: 3999}),
    ).toThrow('Amount below the Patron tier minimum (4000)');
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, 4000.5, -4000])(
    'rejects a total of %s even for an open-ended tier',
    (totalAmount) => {
      expect(() =>
        validateTierPricing(event, {tier: 'patron', totalAmount}),
      ).toThrow('Amount must be a whole number of cents');
    },
  );

  it('throws with the supplied payment error code', () => {
    let thrown: unknown;
    try {
      validateTierPricing(event, {
        tier: 'general',
        totalAmount: 1,
        errorCode: 'PRICE_MISMATCH',
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({data: {code: 'PRICE_MISMATCH'}});
  });

  it('rejects a total above one Stripe charge with ORDER_TOTAL_TOO_HIGH', () => {
    // 100 tickets at the per-ticket cap: every unit is valid, the total is not.
    const quantity = 100;
    expect(MAX_TICKET_PRICE_CENTS * quantity).toBeGreaterThan(
      MAX_ORDER_TOTAL_CENTS,
    );
    let thrown: unknown;
    try {
      validateTierPricing(event, {
        tier: 'patron',
        totalAmount: MAX_TICKET_PRICE_CENTS * quantity,
        quantity,
        errorCode: 'PRICE_MISMATCH',
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({data: {code: 'ORDER_TOTAL_TOO_HIGH'}});

    expect(() =>
      validateTierPricing(event, {
        tier: 'patron',
        totalAmount: MAX_TICKET_PRICE_CENTS * 99,
        quantity: 99,
      }),
    ).not.toThrow();
  });

  it('prices an event that still has only legacy pricing columns', () => {
    const legacyEvent = {
      price: 2000,
      slidingScaleEnabled: true,
      slidingScaleMin: 500,
      slidingScaleMax: 1500,
      supporterDefaultPrice: 3000,
    };
    expect(() =>
      validateTierPricing(legacyEvent, {tier: 'regular', totalAmount: 2000}),
    ).not.toThrow();
    expect(() =>
      validateTierPricing(legacyEvent, {tier: 'notaflof', totalAmount: 500}),
    ).not.toThrow();
    expect(() =>
      validateTierPricing(legacyEvent, {tier: 'notaflof', totalAmount: 1501}),
    ).toThrow('Amount above the Community tier maximum (1500)');
    expect(() =>
      validateTierPricing(legacyEvent, {tier: 'supporter', totalAmount: 2999}),
    ).toThrow('Amount below the Supporter tier minimum (3000)');
  });

  it('rejects a range total that does not divide into whole cents per ticket', () => {
    expect(() =>
      validateTierPricing(event, {
        tier: 'scale',
        totalAmount: 1001,
        quantity: 2,
      }),
    ).toThrow('Amount must be a whole number of cents per ticket');
  });
  it('preserves stored legacy regular prices above MAX_TICKET_PRICE_CENTS', () => {
    const highLegacyEvent = {price: MAX_TICKET_PRICE_CENTS + 5_000};
    expect(() =>
      validateTierPricing(highLegacyEvent, {
        tier: 'regular',
        totalAmount: MAX_TICKET_PRICE_CENTS + 5_000,
      }),
    ).not.toThrow();
    expect(() =>
      validateTierPricing(highLegacyEvent, {
        tier: 'regular',
        totalAmount: MAX_TICKET_PRICE_CENTS,
      }),
    ).toThrow(`Expected ${MAX_TICKET_PRICE_CENTS + 5_000}`);
  });
});

describe('assertPaidOrderMinAmount', () => {
  it('rejects non-positive and sub-$0.50 paid checkout amounts', () => {
    expect(() => assertPaidOrderMinAmount(0)).toThrow(
      'Free tickets must be claimed through the free-ticket flow',
    );
    expect(() => assertPaidOrderMinAmount(49)).toThrow(
      'Paid orders must be at least $0.50',
    );
    expect(() =>
      assertPaidOrderMinAmount(MIN_STRIPE_CHARGE_CENTS),
    ).not.toThrow();
  });
});

describe('paid order & resale minimum eligibility helpers', () => {
  it('checks whether a tier can reach the paid checkout minimum within maxQuantity', () => {
    expect(
      canTierReachMinPaidOrder({pricing: {kind: 'fixed', priceCents: 0}}, 0),
    ).toBe(false);
    expect(
      canTierReachMinPaidOrder({pricing: {kind: 'fixed', priceCents: 0}}, 1),
    ).toBe(true);
    expect(
      canTierReachMinPaidOrder({pricing: {kind: 'fixed', priceCents: 25}}, 1),
    ).toBe(false);
    expect(
      canTierReachMinPaidOrder({pricing: {kind: 'fixed', priceCents: 25}}, 2),
    ).toBe(true);
    expect(
      canTierReachMinPaidOrder(
        {pricing: {kind: 'range', minCents: 0, maxCents: 30}},
        1,
      ),
    ).toBe(true);
    expect(
      canTierReachMinPaidOrder(
        {pricing: {kind: 'range', minCents: 10, maxCents: 30}},
        1,
      ),
    ).toBe(false);
  });

  it('requires single-ticket resale tiers to reach the $0.50 minimum', () => {
    expect(isTierResalePayable({pricing: {kind: 'fixed', priceCents: 0}})).toBe(
      false,
    );
    expect(
      isTierResalePayable({pricing: {kind: 'fixed', priceCents: 25}}),
    ).toBe(false);
    expect(
      isTierResalePayable({pricing: {kind: 'fixed', priceCents: 50}}),
    ).toBe(true);
    expect(
      isTierResalePayable({
        pricing: {kind: 'range', minCents: 0, maxCents: 49},
      }),
    ).toBe(false);
    expect(
      isTierResalePayable({
        pricing: {kind: 'range', minCents: 0, maxCents: 50},
      }),
    ).toBe(true);
  });
});
