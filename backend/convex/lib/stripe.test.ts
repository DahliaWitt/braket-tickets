import {describe, expect, it} from 'vitest';
import {mapStripeDisputeStatus} from './stripe';

/**
 * Pure-function unit tests for `lib/stripe.ts`.
 *
 * Every export here is side-effect-free and runtime-agnostic, so the tests
 * exercise branches directly instead of going through `convexTest()` + a
 * seeded organizer. V2 integration coverage lives in
 * `stripe_connect_actions.test.ts` (mocked Stripe SDK + real Convex
 * fixture).
 */

describe('mapStripeDisputeStatus', () => {
  it('maps won and warning_closed to won', () => {
    expect(mapStripeDisputeStatus('won')).toBe('won');
    expect(mapStripeDisputeStatus('warning_closed')).toBe('won');
  });

  it('maps lost to lost', () => {
    expect(mapStripeDisputeStatus('lost')).toBe('lost');
  });

  it('maps every other status to withdrawn', () => {
    expect(mapStripeDisputeStatus('withdrawn')).toBe('withdrawn');
    expect(mapStripeDisputeStatus('charge_refunded')).toBe('withdrawn');
    expect(mapStripeDisputeStatus('needs_response')).toBe('withdrawn');
    expect(mapStripeDisputeStatus('')).toBe('withdrawn');
  });
});
