// @vitest-environment node

import {createPrivateKey, createSign, createVerify} from 'crypto';

import {zipSync} from 'fflate';
import {describe, expect, it} from 'vitest';

import {
  ADMIN_KEY,
  assertDockerContainerName,
  buildEnv,
  CONVEX_LOCAL_BACKEND_INSTANCE_NAME,
  CONVEX_LOCAL_BACKEND_INSTANCE_SECRET,
  DEFAULT_CONVEX_LOCAL_BACKEND_RELEASE,
  extractBackendBinary,
  isSupportedLocalNodeVersion,
} from './shared';

describe('extractBackendBinary', () => {
  it('extracts only the expected executable', () => {
    const binary = Uint8Array.of(1, 2, 3);
    const archive = zipSync({
      'convex-local-backend': binary,
      README: Uint8Array.of(4),
    });
    expect(extractBackendBinary(archive)).toEqual(binary);
  });

  it('rejects an archive without the executable', () => {
    expect(() => extractBackendBinary(zipSync({}))).toThrow(
      'Missing convex-local-backend',
    );
  });
});

describe('local Convex backend release', () => {
  it('pins the E2E backend binary instead of following latest', () => {
    expect(DEFAULT_CONVEX_LOCAL_BACKEND_RELEASE).toMatch(
      /^precompiled-\d{4}-\d{2}-\d{2}-[0-9a-f]+$/,
    );
  });

  it('provides a deterministic local instance secret for pinned backend startup', () => {
    expect(CONVEX_LOCAL_BACKEND_INSTANCE_NAME).toBe('carnitas');
    expect(CONVEX_LOCAL_BACKEND_INSTANCE_SECRET).toMatch(/^[a-f0-9]{64}$/);
    expect(ADMIN_KEY).toMatch(
      new RegExp(`^${CONVEX_LOCAL_BACKEND_INSTANCE_NAME}\\|[a-f0-9]+$`),
    );
  });
});

describe('assertDockerContainerName', () => {
  it('accepts the default hostname-based container name', () => {
    expect(() =>
      assertDockerContainerName('convex-local-backend-3210-runner.ci_01'),
    ).not.toThrow();
  });

  it.each([
    'name; rm -rf /',
    'name && id',
    '$(id)',
    '`id`',
    'name with space',
    '-v',
    '--privileged',
    'a',
    '',
  ])('rejects %j', (name) => {
    expect(() => assertDockerContainerName(name)).toThrow(
      /Invalid Docker container name/,
    );
  });
});

describe('buildEnv', () => {
  it('generates stable paired E2E JWT key material for the current process', () => {
    const ports = {convex: 3210, convexSite: 3211, app: 4201};

    const first = buildEnv('e2e', ports);
    const second = buildEnv('e2e', ports);

    expect(first.JWT_PRIVATE_KEY).toBe(second.JWT_PRIVATE_KEY);
    expect(first.JWKS).toBe(second.JWKS);
    expect(first.TOKEN_DIGEST_SECRET).toBe(
      'test-token-digest-secret-for-local-e2e-only-not-secure',
    );
    expect(createPrivateKey(first.JWT_PRIVATE_KEY).asymmetricKeyType).toBe(
      'rsa',
    );

    const jwks = JSON.parse(first.JWKS) as {
      keys: [{kty: 'RSA'; n: string; e: string}];
    };
    const publicKey = {
      kty: jwks.keys[0].kty,
      n: jwks.keys[0].n,
      e: jwks.keys[0].e,
    };

    const signer = createSign('RSA-SHA256');
    signer.update('e2e-jwt-key-material');
    signer.end();
    const signature = signer.sign(first.JWT_PRIVATE_KEY);

    const verifier = createVerify('RSA-SHA256');
    verifier.update('e2e-jwt-key-material');
    verifier.end();

    expect(verifier.verify({key: publicKey, format: 'jwk'}, signature)).toBe(
      true,
    );
  });
});

describe('isSupportedLocalNodeVersion', () => {
  it('accepts supported LTS Node majors including 26 and rejects unsupported majors', () => {
    expect(isSupportedLocalNodeVersion('v22.22.3')).toBe(true);
    expect(isSupportedLocalNodeVersion('v24.22.3')).toBe(true);
    expect(isSupportedLocalNodeVersion('v26.15.0')).toBe(true);
    expect(isSupportedLocalNodeVersion('v20.19.5')).toBe(false);
    expect(isSupportedLocalNodeVersion('v25.0.0')).toBe(false);
    expect(isSupportedLocalNodeVersion('invalid')).toBe(false);
  });
});
