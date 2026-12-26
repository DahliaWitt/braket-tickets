import {afterEach, describe, expect, it, vi} from 'vitest';
// Vite `?raw` import pins the first-line `'use node';` directive at build time,
// mirroring `stripe/_impl/webhook_runtime_boundary.test.ts`.
import passwordCryptoSource from './password_crypto.ts?raw';
import {internal} from '../_generated/api';
import {convexTest} from '../setup.testing';

/**
 * Fixed golden hash produced by `@better-auth/utils@0.5.2`'s pure-JS
 * `@noble/hashes/scrypt` build (`N=16384, r=16, p=1, dkLen=64`, NFKC) for
 * `'café-2026!'`. Pinning a static vector catches upstream scrypt parameter or
 * encoding changes that would lock out existing production accounts (which a
 * dynamic round-trip against the same installed package would miss).
 */
const PURE_JS_GOLDEN_PASSWORD = 'caf\u00e9-2026!';
const PURE_JS_GOLDEN_DECOMPOSED = 'cafe\u0301-2026!';
const PURE_JS_GOLDEN_HASH =
  '37b130214dbc6a6fed8e95311a4d18fb:2d34f543666b37a4937bf54184c2f01871c8f93260ac8799ce74e3319dc8049cb05ca819f71fc906496305036e4206aa30354634ddc1c8f7205740a2547340c0';

describe('password_crypto Node-runtime boundary', () => {
  it('auth/password_crypto.ts declares "use node" on its first line', () => {
    // Without `'use node';`, `better-auth/crypto` still bundles for V8 via its
    // pure-JS fallback and silently regresses to blocking V8 scrypt.
    const firstLine = passwordCryptoSource.split(/\r?\n/)[0]?.trim();
    expect(firstLine).toBe(`'use node';`);
  });
});

describe('password_crypto scrypt compatibility', () => {
  it('verifies a fixed pure-JS production hash (including NFKC parity) and rejects wrong passwords', async () => {
    const t = convexTest();

    await expect(
      t.action(internal.auth.password_crypto.verifyPassword, {
        hash: PURE_JS_GOLDEN_HASH,
        password: PURE_JS_GOLDEN_PASSWORD,
      }),
    ).resolves.toBe(true);
    await expect(
      t.action(internal.auth.password_crypto.verifyPassword, {
        hash: PURE_JS_GOLDEN_HASH,
        password: PURE_JS_GOLDEN_DECOMPOSED,
      }),
    ).resolves.toBe(true);
    await expect(
      t.action(internal.auth.password_crypto.verifyPassword, {
        hash: PURE_JS_GOLDEN_HASH,
        password: 'wrong-password-2026!',
      }),
    ).resolves.toBe(false);
  });

  it('produces a <salt>:<key> hash via hashPassword that verifyPassword accepts', async () => {
    const t = convexTest();
    const password = 'node-generated-password-987!';

    const nodeHash = await t.action(
      internal.auth.password_crypto.hashPassword,
      {
        password,
      },
    );

    expect(nodeHash).toMatch(/^[0-9a-f]{32}:[0-9a-f]{128}$/);
    await expect(
      t.action(internal.auth.password_crypto.verifyPassword, {
        hash: nodeHash,
        password,
      }),
    ).resolves.toBe(true);
    await expect(
      t.action(internal.auth.password_crypto.verifyPassword, {
        hash: nodeHash,
        password: 'different-password-987!',
      }),
    ).resolves.toBe(false);
  });
});

describe('createAuth emailAndPassword.password dispatch', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('dispatches hash and verify via ctx.runAction and fails closed without an action context', async () => {
    vi.stubEnv('AUTH_BASE_URL', 'http://127.0.0.1:3210');
    const {createAuth} =
      await vi.importActual<typeof import('../lib/better_auth')>(
        '../lib/better_auth',
      );
    // Convex cannot serialize a lone surrogate as an action argument.
    const rawPassword = 'secret-\ud800-passphrase';
    const serializablePassword = 'secret-\ufffd-passphrase';
    const runAction = vi
      .fn()
      .mockResolvedValueOnce('salt-hex:derived-key-hex')
      .mockResolvedValueOnce(true);

    const actionAuth = createAuth({runAction} as never);
    const actionPassword = actionAuth.options.emailAndPassword?.password;

    await expect(actionPassword?.hash?.(rawPassword)).resolves.toBe(
      'salt-hex:derived-key-hex',
    );
    expect(runAction).toHaveBeenNthCalledWith(
      1,
      internal.auth.password_crypto.hashPassword,
      {password: serializablePassword},
    );

    await expect(
      actionPassword?.verify?.({
        hash: 'salt-hex:derived-key-hex',
        password: rawPassword,
      }),
    ).resolves.toBe(true);
    expect(runAction).toHaveBeenNthCalledWith(
      2,
      internal.auth.password_crypto.verifyPassword,
      {hash: 'salt-hex:derived-key-hex', password: serializablePassword},
    );

    const nonActionAuth = createAuth({} as never);
    const nonActionPassword = nonActionAuth.options.emailAndPassword?.password;
    await expect(
      nonActionPassword?.hash?.('secret-passphrase'),
    ).rejects.toThrow('Action context required for password hashing');
    await expect(
      nonActionPassword?.verify?.({
        hash: PURE_JS_GOLDEN_HASH,
        password: PURE_JS_GOLDEN_PASSWORD,
      }),
    ).rejects.toThrow('Action context required for password verification');
  });
});
