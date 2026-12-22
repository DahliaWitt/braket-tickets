import {describe, expect, it} from 'vitest';
import {
  STATEMENT_DESCRIPTOR_MAX_LENGTH,
  sanitizeStatementDescriptor,
} from './constants';

describe('sanitizeStatementDescriptor', () => {
  it('strips characters Stripe does not allow', () => {
    expect(sanitizeStatementDescriptor("Summer'Party")).toBe('SummerParty');
    expect(sanitizeStatementDescriptor('<script>')).toBe('script');
  });

  it('preserves Stripe-allowed punctuation (. , ; # @ ! -)', () => {
    expect(sanitizeStatementDescriptor('A.B-C 1,2;3#4@5!')).toBe(
      'A.B-C 1,2;3#4@5!',
    );
  });

  it('trims surrounding whitespace', () => {
    expect(sanitizeStatementDescriptor('  concert  ')).toBe('concert');
  });

  it('truncates to STATEMENT_DESCRIPTOR_MAX_LENGTH', () => {
    const long = 'a'.repeat(STATEMENT_DESCRIPTOR_MAX_LENGTH + 10);
    const out = sanitizeStatementDescriptor(long);
    expect(out.length).toBe(STATEMENT_DESCRIPTOR_MAX_LENGTH);
  });

  it('returns an empty string when input has no usable characters', () => {
    expect(sanitizeStatementDescriptor("'*()")).toBe('');
    expect(sanitizeStatementDescriptor('')).toBe('');
  });
});
