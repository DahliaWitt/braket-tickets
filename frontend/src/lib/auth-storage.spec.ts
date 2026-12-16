import {describe, expect, it} from 'vitest';
import {getCookie, getSetCookie} from '@convex-dev/better-auth/client/plugins';
import {
  BETTER_AUTH_STORAGE_PREFIX,
  hasSessionTokenCookie,
  narrowCachedSession,
  type CachedBetterAuthSession,
} from './auth-storage';

describe('BETTER_AUTH_STORAGE_PREFIX', () => {
  it('matches the crossDomain plugin storage prefix', () => {
    // Lockstep with auth.client.ts crossDomainClient({ storagePrefix }).
    expect(BETTER_AUTH_STORAGE_PREFIX).toBe('braket-tickets');
  });
});

describe('narrowCachedSession', () => {
  it('returns null for a null snapshot (plugin getSessionData → null)', () => {
    expect(narrowCachedSession(null)).toBeNull();
  });

  it('narrows a snapshot with a string user.email', () => {
    const data = {
      user: {email: 'buyer@example.com', name: 'Buyer'},
      session: {id: 'sess_1'},
    };
    const result = narrowCachedSession(data);
    expect(result).toEqual<CachedBetterAuthSession>({
      user: {email: 'buyer@example.com', name: 'Buyer'},
      session: {id: 'sess_1'},
    });
  });

  it('rejects a snapshot missing the user object', () => {
    expect(narrowCachedSession({session: {id: 'sess_1'}})).toBeNull();
  });

  it('rejects a snapshot whose user has no string email', () => {
    expect(narrowCachedSession({user: {name: 'No Email'}})).toBeNull();
  });

  it('rejects a snapshot whose user.email is not a string', () => {
    expect(narrowCachedSession({user: {email: 42}})).toBeNull();
  });

  it('rejects an empty-object snapshot', () => {
    expect(narrowCachedSession({})).toBeNull();
  });
});

describe('hasSessionTokenCookie', () => {
  it('returns false for empty headers or non-session cookies preserved by crossDomainClient 0.13', () => {
    expect(hasSessionTokenCookie('')).toBe(false);
    expect(hasSessionTokenCookie('__Secure-better-auth.dont_remember=')).toBe(
      false,
    );
    expect(
      hasSessionTokenCookie(
        '__Secure-better-auth.session_token=; __Secure-better-auth.convex_jwt=; __Secure-better-auth.dont_remember=',
      ),
    ).toBe(false);
    expect(hasSessionTokenCookie('better-auth.two_factor=challenge')).toBe(
      false,
    );
  });

  it('returns false for real Better Auth 1.7 / crossDomainClient 0.13 sign-out Set-Cookie output', () => {
    const signOutSetCookie = [
      '__Secure-better-auth.session_token=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=None',
      '__Secure-better-auth.session_data=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=None',
      '__Secure-better-auth.dont_remember=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=None',
      '__Secure-better-auth.convex_jwt=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=None',
    ].join(', ');
    const stored = getSetCookie(signOutSetCookie);
    const serialized = getCookie(stored);
    // Regression guard: crossDomainClient 0.13 serializes Max-Age=0 cookies
    // with empty values as non-empty strings; hasSessionTokenCookie must still
    // report logged-out.
    expect(serialized).not.toBe('');
    expect(hasSessionTokenCookie(serialized)).toBe(false);
  });

  it('returns true for non-empty session_token cookies (plain and __Secure-)', () => {
    expect(hasSessionTokenCookie('better-auth.session_token=tok_123')).toBe(
      true,
    );
    expect(
      hasSessionTokenCookie(
        '__Secure-better-auth.dont_remember=; __Secure-better-auth.session_token=tok_456.sig',
      ),
    ).toBe(true);
  });
});
