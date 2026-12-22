import {describe, expect, it} from 'vitest';
import {
  calculatePlatformFee,
  calculateStripeFee,
  estimateOrganizerTakeCents,
} from './fees';

describe('calculateStripeFee', () => {
  it('returns zero for non-positive amounts', () => {
    expect(calculateStripeFee(0)).toBe(0);
    expect(calculateStripeFee(-100)).toBe(0);
  });

  it('applies 2.9% + 30c and rounds to the nearest cent', () => {
    // 1000c * 0.029 + 30 = 59
    expect(calculateStripeFee(1000)).toBe(59);
    // 1234c * 0.029 + 30 = 65.786 -> 66
    expect(calculateStripeFee(1234)).toBe(66);
  });
});

describe('calculatePlatformFee', () => {
  it('computes the percentage of the total amount', () => {
    expect(calculatePlatformFee(1000, 10)).toBe(100);
    expect(calculatePlatformFee(2500, 2.5)).toBe(63);
  });

  it('rejects out-of-range fee percentages', () => {
    expect(() => calculatePlatformFee(1000, -1)).toThrow(/out of bounds/i);
    expect(() => calculatePlatformFee(1000, 51)).toThrow(/out of bounds/i);
  });
});

describe('estimateOrganizerTakeCents', () => {
  it.each([
    // $5.00 - $0.45 Stripe - $0.10 platform
    [500, false, 445],
    // Platform-owned events pay Stripe only
    [10000, true, 9680],
    [0, false, 0],
  ])('%i cents, platform-owned %s', (cents, isPlatformOrganizer, take) => {
    expect(estimateOrganizerTakeCents(cents, {isPlatformOrganizer})).toBe(take);
  });
});
