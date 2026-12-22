// @vitest-environment node

import {describe, expect, it} from 'vitest';

import {determineTests, prTierGrep, resolveE2eTier} from './run-affected-e2e';

const SPEC = 'frontend/e2e/payments/purchase-flow.e2e-spec.ts';

describe('resolveE2eTier', () => {
  it('uses the pr tier only for ordinary pull requests to develop', () => {
    expect(
      resolveE2eTier({
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_BASE_REF: 'develop',
        GITHUB_HEAD_REF: 'feat/some-change',
      }),
    ).toBe('pr');
  });

  it.each([
    ['a merge-queue PR', 'pull_request', 'develop', 'mergify/merge-queue/abc'],
    ['a PR to main', 'pull_request', 'main', 'develop'],
    ['a branch push', 'push', '', ''],
    ['a local run', '', '', ''],
  ])('uses the full tier for %s', (_label, eventName, baseRef, headRef) => {
    expect(
      resolveE2eTier({
        GITHUB_EVENT_NAME: eventName,
        GITHUB_BASE_REF: baseRef,
        GITHUB_HEAD_REF: headRef,
      }),
    ).toBe('full');
  });
});

describe('determineTests', () => {
  it.each([
    'frontend/src/app/app.ts',
    'backend/convex/events/management.ts',
    'pnpm-lock.yaml',
    'scripts/lib/ci-tier.ts',
  ])('full tier runs everything when %s changes', (file) => {
    expect(determineTests([file, SPEC], 'full').runAll).toBe(true);
  });

  it('pr tier runs the smoke tests for app changes', () => {
    expect(
      determineTests(
        [
          'frontend/src/app/app.ts',
          'backend/convex/events/management.ts',
          'pnpm-lock.yaml',
          'scripts/lib/ci-tier.ts',
        ],
        'pr',
      ),
    ).toEqual({runAll: false, specs: [], smoke: true});
  });

  it('pr tier adds the specs the PR changed', () => {
    expect(determineTests(['frontend/src/app/app.ts', SPEC], 'pr')).toEqual({
      runAll: false,
      specs: ['e2e/payments/purchase-flow.e2e-spec.ts'],
      smoke: true,
    });
    expect(determineTests([SPEC], 'pr').smoke).toBe(false);
  });

  it.each([
    'frontend/e2e/page-objects/login.page.ts',
    'frontend/playwright.config.ts',
    'frontend/e2e/odd name;rm.e2e-spec.ts',
  ])('pr tier runs everything when %s changes', (file) => {
    expect(determineTests([SPEC, file], 'pr').runAll).toBe(true);
  });

  it.each(['full', 'pr'] as const)(
    '%s tier skips docs and workflow changes',
    (tier) => {
      expect(
        determineTests(
          ['docs/runbooks/deployment-ci.md', '.github/workflows/ci.yml'],
          tier,
        ),
      ).toEqual({runAll: false, specs: [], smoke: false});
    },
  );
});

describe('prTierGrep', () => {
  it('matches smoke tests and the changed specs by path', () => {
    expect(prTierGrep(['e2e/payments/purchase-flow.e2e-spec.ts'], true)).toBe(
      '@smoke|payments/purchase-flow\\.e2e-spec\\.ts',
    );
    expect(prTierGrep([], true)).toBe('@smoke');
    expect(prTierGrep(['e2e/tickets.e2e-spec.ts'], false)).toBe(
      'tickets\\.e2e-spec\\.ts',
    );
    expect(prTierGrep([], false)).toBe('');
  });
});
