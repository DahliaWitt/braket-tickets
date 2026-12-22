import {describe, expect, it} from 'vitest';
import {formatEmailUsdCents} from './format_usd';

describe('formatEmailUsdCents', () => {
  it.each([
    [2395, '$23.95'],
    [2500, '$25.00'],
    [5, '$0.05'],
    [0, '$0.00'],
  ])('formats %i cents as %s', (cents, expected) => {
    expect(formatEmailUsdCents(cents)).toBe(expected);
  });
});
