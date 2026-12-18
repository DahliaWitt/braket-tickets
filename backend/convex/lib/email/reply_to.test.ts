import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {restoreEnv, snapshotEnv} from '../../setup.testing';
import {
  communityReplyTo,
  platformReplyToAddress,
  resolveReplyTo,
  sanitizeReplyToAddress,
} from './reply_to';

const ENV_KEYS = ['EMAIL_REPLY_TO', 'SMTP_REPLY_TO'] as const;
const PLATFORM = 'contact@braket.example';

let env: Partial<Record<(typeof ENV_KEYS)[number], string>>;

beforeEach(() => {
  env = snapshotEnv(ENV_KEYS);
  delete process.env['EMAIL_REPLY_TO'];
  delete process.env['SMTP_REPLY_TO'];
});

afterEach(() => {
  restoreEnv(ENV_KEYS, env);
});

describe('sanitizeReplyToAddress', () => {
  it.each([
    'org@example.com',
    'first.last@example.co.uk',
    'door+tickets@sub.example.org',
    'under_score-dash+plus@example.io',
    'ORG@EXAMPLE.COM',
    'a@b.cd',
    'org@xn--bcher-kva.example',
    'org@club.museum',
  ])('accepts the bare mailbox %s', (address) => {
    expect(sanitizeReplyToAddress(address)).toBe(address);
  });

  it('trims surrounding whitespace', () => {
    expect(sanitizeReplyToAddress('  org@example.com \t')).toBe(
      'org@example.com',
    );
  });

  it.each([
    ['CRLF header injection', 'org@example.com\r\nBcc: victim@evil.example'],
    ['bare LF header injection', 'org@example.com\nBcc: victim@evil.example'],
    ['bare CR', 'org@example.com\rX-Injected: 1'],
    ['encoded CRLF left literal', 'org@example.com%0d%0aBcc:x@evil.example'],
    ['comma-separated list', 'org@example.com,victim@evil.example'],
    ['comma in local part', 'org,victim@evil.example'],
    ['semicolon list', 'org@example.com;victim@evil.example'],
    ['display name with brackets', 'Org <org@example.com>'],
    ['angle brackets only', '<org@example.com>'],
    ['quoted local part', '"org"@example.com'],
    ['RFC 5322 group syntax', 'group:org@example.com;'],
    ['comment', 'org@example.com (Org)'],
    ['inner whitespace', 'org @example.com'],
    ['tab inside', 'org@exa\tmple.com'],
    ['NUL byte', 'org@example.com\u0000'],
    ['two at-signs', 'org@victim@example.com'],
    ['no at-sign', 'contact at example dot com'],
    ['no domain dot', 'org@localhost'],
    ['IP literal domain', 'org@[127.0.0.1]'],
    ['numeric TLD', 'org@example.123'],
    // A typo the settings form accepts; an unroutable Reply-To could fail a
    // whole Resend batch.
    ['one-letter TLD', 'hello@club.c'],
    ['TLD with a digit', 'hello@club.c1'],
    ['TLD with a hyphen', 'hello@club.a-b'],
    ['punycode TLD', 'hello@club.xn--p1ai'],
    // Valid RFC 5322 characters the settings form accepts but Resend may not.
    ['apostrophe in local part', "o'brien@club.example"],
    ['ampersand in local part', 'door&crew@club.example'],
    ['percent in local part', 'pct%sign@club.example'],
    ['slash in local part', 'a/b@club.example'],
    ['other atext in local part', 'a!#$*=?^`{|}~z@club.example'],
    ['leading dot in local part', '.org@example.com'],
    ['trailing dot in local part', 'org.@example.com'],
    ['consecutive dots in local part', 'o..rg@example.com'],
    ['label starting with hyphen', 'org@-example.com'],
    ['empty label', 'org@example..com'],
    ['non-ASCII local part', 'ørg@example.com'],
    ['non-ASCII domain', 'org@exämple.com'],
    ['backslash', 'org\\@example.com'],
  ])('rejects %s', (_label, address) => {
    expect(sanitizeReplyToAddress(address)).toBeUndefined();
  });

  it('rejects empty, whitespace-only and missing values', () => {
    expect(sanitizeReplyToAddress('')).toBeUndefined();
    expect(sanitizeReplyToAddress('   ')).toBeUndefined();
    expect(sanitizeReplyToAddress(undefined)).toBeUndefined();
    expect(sanitizeReplyToAddress(null)).toBeUndefined();
  });

  it('rejects a local part over 64 characters', () => {
    expect(sanitizeReplyToAddress(`${'a'.repeat(64)}@example.com`)).toBe(
      `${'a'.repeat(64)}@example.com`,
    );
    expect(
      sanitizeReplyToAddress(`${'a'.repeat(65)}@example.com`),
    ).toBeUndefined();
  });

  it('accepts 254 characters and rejects 255', () => {
    // 'org@' + three 63-char labels and their dots + an n-char label + '.com'
    // = 200 + n characters.
    const addressOfLength = (length: number) =>
      `org@${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(length - 200)}.com`;
    expect(addressOfLength(254)).toHaveLength(254);
    expect(sanitizeReplyToAddress(addressOfLength(254))).toBe(
      addressOfLength(254),
    );
    expect(sanitizeReplyToAddress(addressOfLength(255))).toBeUndefined();
  });
});

describe('platformReplyToAddress', () => {
  it('reads EMAIL_REPLY_TO', () => {
    process.env['EMAIL_REPLY_TO'] = PLATFORM;
    expect(platformReplyToAddress()).toBe(PLATFORM);
  });

  it('falls back to SMTP_REPLY_TO when EMAIL_REPLY_TO is unset, empty or blank', () => {
    process.env['SMTP_REPLY_TO'] = 'smtp-reply@braket.example';
    expect(platformReplyToAddress()).toBe('smtp-reply@braket.example');
    process.env['EMAIL_REPLY_TO'] = '';
    expect(platformReplyToAddress()).toBe('smtp-reply@braket.example');
    process.env['EMAIL_REPLY_TO'] = '   ';
    expect(platformReplyToAddress()).toBe('smtp-reply@braket.example');
  });

  it('returns undefined, never an empty string, when nothing is configured', () => {
    expect(platformReplyToAddress()).toBeUndefined();
    process.env['EMAIL_REPLY_TO'] = '   ';
    expect(platformReplyToAddress()).toBeUndefined();
  });

  it('keeps an operator-configured display-name form as is', () => {
    process.env['EMAIL_REPLY_TO'] = 'Braket <contact@braket.example>';
    expect(platformReplyToAddress()).toBe('Braket <contact@braket.example>');
  });
});

describe('resolveReplyTo', () => {
  beforeEach(() => {
    process.env['EMAIL_REPLY_TO'] = PLATFORM;
  });

  it('uses the sender address when it is a valid bare mailbox', () => {
    expect(resolveReplyTo('org@example.com')).toBe('org@example.com');
  });

  it('uses the platform address when the sender passes nothing', () => {
    expect(resolveReplyTo(undefined)).toBe(PLATFORM);
  });

  it('uses the platform address instead of an unsafe sender address', () => {
    expect(resolveReplyTo('org@example.com\r\nBcc: victim@evil.example')).toBe(
      PLATFORM,
    );
    expect(resolveReplyTo('org@example.com, victim@evil.example')).toBe(
      PLATFORM,
    );
    expect(resolveReplyTo('')).toBe(PLATFORM);
  });

  it('returns undefined when the sender address is unusable and no platform address is set', () => {
    delete process.env['EMAIL_REPLY_TO'];
    expect(resolveReplyTo('not an address')).toBeUndefined();
    expect(resolveReplyTo(undefined)).toBeUndefined();
  });
});

describe('communityReplyTo', () => {
  it('returns the community contact email when it is usable', () => {
    expect(communityReplyTo({email: ' org@example.com '})).toBe(
      'org@example.com',
    );
  });

  it('returns undefined for a missing community, missing email or unusable email', () => {
    expect(communityReplyTo(null)).toBeUndefined();
    expect(communityReplyTo(undefined)).toBeUndefined();
    expect(communityReplyTo({})).toBeUndefined();
    expect(communityReplyTo({email: 'DM us on Instagram'})).toBeUndefined();
    expect(
      communityReplyTo({email: 'org@example.com\nBcc: victim@evil.example'}),
    ).toBeUndefined();
  });
});
