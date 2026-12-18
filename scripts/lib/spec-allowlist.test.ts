// @vitest-environment node

import {describe, expect, it} from 'vitest';

import {partitionSelectedSpecs} from './spec-allowlist';

const INVENTORY = [
  'frontend/e2e/admin/check-in.e2e-spec.ts',
  'frontend/e2e/payments/purchase-flow.e2e-spec.ts',
];

describe('partitionSelectedSpecs', () => {
  it('keeps inventory paths in selection order', () => {
    expect(
      partitionSelectedSpecs([INVENTORY[1], INVENTORY[0]], INVENTORY),
    ).toEqual({valid: [INVENTORY[1], INVENTORY[0]], rejected: []});
  });

  it.each([
    ['a parent-directory escape', '../../etc/passwd'],
    [
      'a traversal that lands back on a spec',
      'frontend/e2e/../e2e/admin/check-in.e2e-spec.ts',
    ],
    ['an absolute path', '/etc/passwd'],
    ['a directory', 'frontend/e2e/'],
    ['a dot-prefixed spec path', './frontend/e2e/admin/check-in.e2e-spec.ts'],
    ['a Playwright flag', '--config=/tmp/evil.config.ts'],
  ])('rejects %s', (_label, path) => {
    expect(partitionSelectedSpecs([path, INVENTORY[0]], INVENTORY)).toEqual({
      valid: [INVENTORY[0]],
      rejected: [path],
    });
  });
});
