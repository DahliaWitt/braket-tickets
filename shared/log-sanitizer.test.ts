import {describe, expect, it} from 'vitest';

import {
  CIRCULAR_VALUE,
  REDACTED_VALUE,
  UNSANITIZABLE_VALUE,
  sanitize,
  sanitizeString,
} from './log-sanitizer.mjs';

// A realistic bearer-style token (base64url charset, no digit run that would
// coincidentally trip the phone-number heuristic).
const TOKEN = 'eyJhbGciOiJ_kd93ABxyzQwerty';

describe('sanitizeString labeled-secret redaction', () => {
  describe('key=value / key:value with NO surrounding whitespace', () => {
    it('redacts a token in a URL query string (?token=<value>)', () => {
      const input = `Http failure response for https://x/api/unsubscribe-preferences?token=${TOKEN}: 0 Unknown Error`;
      const output = sanitizeString(input);
      expect(output).not.toContain(TOKEN);
      expect(output).toContain(`token=${REDACTED_VALUE}`);
    });

    it('redacts authorization:<value> with no space', () => {
      const output = sanitizeString(`authorization:${TOKEN}`);
      expect(output).toBe(`authorization:${REDACTED_VALUE}`);
    });

    it('redacts token=<value> with no space', () => {
      const output = sanitizeString(`token=${TOKEN}`);
      expect(output).toBe(`token=${REDACTED_VALUE}`);
    });

    it('redacts token:<value> with no space', () => {
      const output = sanitizeString(`token:${TOKEN}`);
      expect(output).toBe(`token:${REDACTED_VALUE}`);
    });

    it('redacts api_key=<value> embedded mid-query-string', () => {
      const output = sanitizeString(`?foo=1&api_key=${TOKEN}&bar=2`);
      expect(output).not.toContain(TOKEN);
      expect(output).toContain(`api_key=${REDACTED_VALUE}`);
      // Adjacent benign params are preserved.
      expect(output).toContain('foo=1');
      expect(output).toContain('bar=2');
    });
  });

  describe('whitespace-separated forms still redact (no regression)', () => {
    it('redacts "token: <value>"', () => {
      expect(sanitizeString(`token: ${TOKEN}`)).toBe(
        `token: ${REDACTED_VALUE}`,
      );
    });

    it('redacts "Bearer <value>"', () => {
      expect(sanitizeString(`Bearer ${TOKEN}`)).toBe(
        `Bearer ${REDACTED_VALUE}`,
      );
    });

    it('redacts "api_key = <value>"', () => {
      expect(sanitizeString(`api_key = ${TOKEN}`)).toBe(
        `api_key = ${REDACTED_VALUE}`,
      );
    });
  });

  describe('does not over-redact benign content', () => {
    it('leaves non-sensitive key=value pairs untouched', () => {
      expect(sanitizeString('a=b in normal prose')).toBe('a=b in normal prose');
      expect(sanitizeString('price=100 and count=5')).toBe(
        'price=100 and count=5',
      );
    });

    it('leaves short sensitive-key values untouched (below 8-char threshold)', () => {
      expect(sanitizeString('token=null')).toBe('token=null');
      expect(sanitizeString('secret=none')).toBe('secret=none');
    });

    it('does not match a sensitive label embedded in a larger word', () => {
      expect(sanitizeString(`mytokenvalue=${TOKEN}`)).toContain(TOKEN);
    });
  });
});

describe('sanitize on HttpErrorResponse-like records', () => {
  it('redacts a token leaked through a plain record url/message field', () => {
    // Angular HttpErrorResponse is not an Error subclass; sanitize() treats it
    // as a plain record and string-sanitizes its own enumerable fields.
    const errLike = {
      url: `https://x/api/unsubscribe-preferences?token=${TOKEN}`,
      message: `Http failure response for https://x/api/unsubscribe-preferences?token=${TOKEN}: 0 Unknown Error`,
      status: 0,
    };
    const sanitized = sanitize(errLike);
    expect(sanitized.url).not.toContain(TOKEN);
    expect(sanitized.message).not.toContain(TOKEN);
    expect(sanitized.url).toContain(`token=${REDACTED_VALUE}`);
    expect(sanitized.status).toBe(0);
  });
});

describe('sanitize on cyclic and hostile values', () => {
  it('replaces a self-reference with the circular marker', () => {
    const node: Record<string, unknown> = {name: 'root'};
    node['self'] = node;

    const sanitized = sanitize(node);

    expect(sanitized).toEqual({name: 'root', self: CIRCULAR_VALUE});
    expect(() => JSON.stringify(sanitized)).not.toThrow();
  });

  it('handles an Error carrying a parent-linked tree (Angular UrlTree shape)', () => {
    // Angular's UrlSegmentGroup sets child.parent = this, so any error that
    // holds a segment group is cyclic. Angular 22.0's router throws NoMatch
    // errors holding one; logging them overflowed the stack (COMMUNITY-72).
    class SegmentGroup {
      parent: SegmentGroup | null = null;
      constructor(
        readonly segments: string[],
        readonly children: Record<string, SegmentGroup>,
      ) {
        for (const child of Object.values(children)) child.parent = this;
      }
    }
    const root = new SegmentGroup([], {
      primary: new SegmentGroup(['events'], {}),
    });
    const error = Object.assign(new Error('NavigationCancelingError'), {
      url: {root, queryParams: {community: 'bodyheat'}},
    });

    const sanitized = sanitize(error);
    const primary = sanitized.url.root.children['primary'];

    expect(sanitized).toBeInstanceOf(Error);
    expect(sanitized.message).toBe('NavigationCancelingError');
    expect(primary?.segments).toEqual(['events']);
    // The copy holds the marker string where the original held the parent.
    expect(primary?.parent).toBe(CIRCULAR_VALUE);
    expect(sanitized.url.queryParams).toEqual({community: 'bodyheat'});
  });

  it('breaks cycles through arrays, maps, and sets', () => {
    const list: unknown[] = ['a'];
    list.push(list);
    const map = new Map<string, unknown>();
    map.set('self', map);
    const set = new Set<unknown>();
    set.add(set);

    expect(sanitize(list)).toEqual(['a', CIRCULAR_VALUE]);
    expect(sanitize(map).get('self')).toBe(CIRCULAR_VALUE);
    expect([...sanitize(set)]).toEqual([CIRCULAR_VALUE]);
  });

  it('copies a shared, non-cyclic reference instead of marking it circular', () => {
    const shared = {email: 'person@example.com', role: 'admin'};

    const sanitized = sanitize({first: shared, second: shared});

    expect(sanitized.first).toEqual({email: REDACTED_VALUE, role: 'admin'});
    expect(sanitized.second).toEqual({email: REDACTED_VALUE, role: 'admin'});
  });

  it('still redacts sensitive fields inside a cyclic graph', () => {
    const user: Record<string, unknown> = {
      password: 'hunter2hunter2',
      note: 'reach me at person@example.com',
    };
    user['back'] = {user};

    expect(sanitize(user)).toEqual({
      password: REDACTED_VALUE,
      note: `reach me at ${REDACTED_VALUE}`,
      back: {user: CIRCULAR_VALUE},
    });
  });

  it('marks a field whose getter throws and keeps the rest', () => {
    const value = {
      ok: 'kept',
      get broken(): never {
        throw new Error('getter exploded');
      },
    };

    expect(sanitize(value)).toEqual({ok: 'kept', broken: UNSANITIZABLE_VALUE});
  });

  it('returns a marker instead of throwing for a revoked proxy', () => {
    const {proxy, revoke} = Proxy.revocable({}, {});
    revoke();

    expect(() => sanitize(proxy)).not.toThrow();
    expect(sanitize(proxy)).toBe(UNSANITIZABLE_VALUE);
  });

  it('marks only the bad element of an array, Map, or Set', () => {
    const {proxy, revoke} = Proxy.revocable({}, {});
    revoke();

    expect(sanitize(['kept', proxy])).toEqual(['kept', UNSANITIZABLE_VALUE]);
    expect(sanitize(new Map([['k', proxy]]))).toEqual(
      new Map([['k', UNSANITIZABLE_VALUE]]),
    );
    expect(sanitize(new Set(['kept', proxy]))).toEqual(
      new Set(['kept', UNSANITIZABLE_VALUE]),
    );
  });

  it('keeps an Error whose message is not a string', () => {
    const error = Object.assign(new Error(), {
      message: {detail: 'mail me at someone@example.com'},
      code: 42,
    });

    const sanitized = sanitize(error);

    expect(sanitized).toBeInstanceOf(Error);
    expect(sanitized.message).toEqual({detail: `mail me at ${REDACTED_VALUE}`});
    expect(sanitized).toMatchObject({code: 42});
  });

  it('does not mutate the original cyclic value', () => {
    const node: Record<string, unknown> = {token: 'abcdefgh12345678'};
    node['self'] = node;

    sanitize(node);

    expect(node['self']).toBe(node);
    expect(node['token']).toBe('abcdefgh12345678');
  });
});
