import {describe, expect, it} from 'vitest';
import {
  calculateLostProcessingFeeCents,
  calculateOrderPerTicketRefundAmount,
  calculateRefundableAmountFromTicketCount,
  calculateRefundedTicketCount,
  calculateRetainedPlatformFeeCents,
  estimateRefundedAmountForTicketCount,
  generateStripeIdempotencyKey,
  getProcessorFeeCents,
} from './refunds';

describe('refund helpers', () => {
  it('keeps per-ticket amounts stable across order-based helpers', () => {
    expect(calculateOrderPerTicketRefundAmount(1000, 4)).toBe(250);
    expect(calculateOrderPerTicketRefundAmount(1000, 0)).toBe(0);
    expect(calculateRefundedTicketCount(1000, 4, 500)).toBe(2);
  });

  it('rounds cumulative refunds to cents and counts only fully refunded tickets', () => {
    const centsByCount = [0, 3_334, 6_667, 10_001];
    for (const [count, cents] of centsByCount.entries()) {
      expect(
        estimateRefundedAmountForTicketCount({
          totalAmount: 10_001,
          refundedTicketCount: count,
          totalTicketCount: 3,
        }),
      ).toBe(cents);
      expect(calculateRefundedTicketCount(10_001, 3, cents)).toBe(count);
    }
    expect(calculateRefundedTicketCount(10_001, 3, 10_000)).toBe(2);
  });

  it('calculates the refundable amount for the remaining tickets', () => {
    expect(
      calculateRefundableAmountFromTicketCount({
        totalAmount: 1000,
        refundableTicketCount: 3,
        totalTicketCount: 4,
      }),
    ).toBe(750);
  });

  it('uses the stored processor fee when calculating lost processing fees', () => {
    expect(
      calculateLostProcessingFeeCents({
        refundedAmount: 500,
        totalAmount: 1000,
        storedProcessorFeeCents: 71,
      }),
    ).toBe(36);
    expect(
      getProcessorFeeCents({amount: 1000, storedProcessorFeeCents: 71}),
    ).toBe(71);
  });

  it('uses the shared platform fee policy for retained gross amounts', () => {
    expect(calculateRetainedPlatformFeeCents(1000)).toBe(20);
    expect(calculateRetainedPlatformFeeCents(0)).toBe(0);
  });
});

describe('generateStripeIdempotencyKey', () => {
  it('keeps the full key format stable across deploys', () => {
    // Convex ids are about 32 characters, so real keys run past 80.
    const orderId = 'jd7fe4c28ccfb0844235a9d49aa1b2c3';
    const ticketId = 'kh9z8y7x6w5v4u3t2s1r0q9p8n7m6k5j';

    expect(generateStripeIdempotencyKey(orderId, 'refund')).toBe(
      `braket-refund-${orderId}`,
    );
    expect(
      generateStripeIdempotencyKey(orderId, 'refund-ticket', ticketId),
    ).toBe(`braket-refund-ticket-${orderId}-${ticketId}`);
  });
});
