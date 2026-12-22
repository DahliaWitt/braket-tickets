// @vitest-environment node

import {describe, expect, it} from 'vitest';
import {
  assertSafeGitRef,
  BACKEND_TEST_TASK,
  BUILD_CI_TASK,
  buildCiPlan,
  CONVEX_GENERATED_TASK,
  E2E_TASK,
  FRONTEND_TEST_TASK,
  IFTTT_TASK,
  LINT_TASKS,
  parseTurboQueryOutput,
  prTierGrep,
  resolveCiTier,
  resolveDiffRange,
  ROOT_TEST_TASKS,
  STORYBOOK_TASK,
  STRIPE_CONTRACTS_TASK,
  TYPECHECK_TASKS,
} from './ci-plan';

const SPEC = 'frontend/e2e/payments/purchase-flow.e2e-spec.ts';
const ALL_SPECS_EXIST = () => true;

function affected(entries: [string, string][]): Map<string, string> {
  return new Map(entries);
}

describe('resolveCiTier', () => {
  it('uses pr tier only for ordinary pull requests to develop', () => {
    expect(
      resolveCiTier({
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_BASE_REF: 'develop',
        GITHUB_HEAD_REF: 'feat/some-change',
      }),
    ).toBe('pr');
  });

  it.each([
    ['merge-queue PR', 'pull_request', 'develop', 'mergify/merge-queue/abc'],
    ['PR to main', 'pull_request', 'main', 'develop'],
    ['branch push', 'push', '', ''],
    ['local run', '', '', ''],
  ])('uses full tier for %s', (_label, eventName, baseRef, headRef) => {
    expect(
      resolveCiTier({
        GITHUB_EVENT_NAME: eventName,
        GITHUB_BASE_REF: baseRef,
        GITHUB_HEAD_REF: headRef,
      }),
    ).toBe('full');
  });
});

describe('buildCiPlan', () => {
  it('runs @smoke E2E on pr tier for app changes and full E2E on full tier', () => {
    const tasks = affected([
      [BUILD_CI_TASK, 'TaskFileChanged'],
      [FRONTEND_TEST_TASK, 'TaskFileChanged'],
      [E2E_TASK, 'TaskFileChanged'],
    ]);

    const prPlan = buildCiPlan({
      tier: 'pr',
      runAll: false,
      reason: 'PR diff',
      affectedTasks: tasks,
      changedFiles: ['frontend/src/app/app.ts'],
      specExists: ALL_SPECS_EXIST,
    });
    expect(prPlan).toMatchObject({e2e: true, e2eGrep: '@smoke'});

    const fullPlan = buildCiPlan({
      tier: 'full',
      runAll: false,
      reason: 'Queue diff',
      affectedTasks: tasks,
      changedFiles: ['frontend/src/app/app.ts'],
      specExists: ALL_SPECS_EXIST,
    });
    expect(fullPlan).toMatchObject({e2e: true, e2eGrep: ''});
  });

  it('narrows pr-tier E2E to the edited spec when only specs and docs changed', () => {
    const plan = buildCiPlan({
      tier: 'pr',
      runAll: false,
      reason: 'PR diff',
      affectedTasks: affected([[E2E_TASK, 'TaskFileChanged']]),
      changedFiles: [
        SPEC,
        'frontend/e2e/AGENTS.md',
        'docs/cujs.md',
        '.coderabbit.yaml',
      ],
      specExists: ALL_SPECS_EXIST,
    });

    expect(plan).toMatchObject({
      e2e: true,
      e2eGrep: 'payments/purchase-flow\\.e2e-spec\\.ts',
      e2eSpecs: ['e2e/payments/purchase-flow.e2e-spec.ts'],
    });
  });

  it('combines @smoke and edited specs when both app/backend code and a spec changed on pr tier', () => {
    const plan = buildCiPlan({
      tier: 'pr',
      runAll: false,
      reason: 'PR diff',
      affectedTasks: affected([
        [BACKEND_TEST_TASK, 'TaskFileChanged'],
        [CONVEX_GENERATED_TASK, 'TaskFileChanged'],
        [STRIPE_CONTRACTS_TASK, 'TaskFileChanged'],
        [STORYBOOK_TASK, 'TaskDependencyTaskChanged'],
        [E2E_TASK, 'TaskFileChanged'],
      ]),
      changedFiles: ['backend/convex/events/check_in.ts', SPEC],
      specExists: ALL_SPECS_EXIST,
    });

    expect(plan.e2e).toBe(true);
    expect(plan.e2eGrep).toBe('@smoke|payments/purchase-flow\\.e2e-spec\\.ts');
  });

  it.each([
    'frontend/playwright.config.ts',
    'frontend/e2e/helpers/test-setup.ts',
    'frontend/e2e/odd name;rm.e2e-spec.ts',
  ])('runs full sharded E2E on pr tier when %s changes', (file) => {
    const plan = buildCiPlan({
      tier: 'pr',
      runAll: false,
      reason: 'PR diff',
      affectedTasks: affected([[E2E_TASK, 'TaskFileChanged']]),
      changedFiles: [SPEC, file],
      specExists: ALL_SPECS_EXIST,
    });

    expect(plan.e2e).toBe(true);
    expect(plan.e2eGrep).toBe('');
  });

  it('ignores frontend/e2e/audit files so Playwright never receives ignored audit specs', () => {
    const plan = buildCiPlan({
      tier: 'pr',
      runAll: false,
      reason: 'PR diff',
      affectedTasks: affected([
        [BUILD_CI_TASK, 'TaskFileChanged'],
        [E2E_TASK, 'TaskFileChanged'],
      ]),
      changedFiles: [
        'frontend/src/app/app.ts',
        'frontend/e2e/audit/audit.e2e-spec.ts',
        'frontend/e2e/audit/audit-checks.ts',
      ],
      specExists: ALL_SPECS_EXIST,
    });

    expect(plan.e2e).toBe(true);
    expect(plan.e2eGrep).toBe('@smoke');
    expect(plan.e2eSpecs).toEqual([]);
  });

  it('skips E2E when only a deleted spec file changed on pr tier', () => {
    const plan = buildCiPlan({
      tier: 'pr',
      runAll: false,
      reason: 'PR diff',
      affectedTasks: affected([[E2E_TASK, 'TaskFileChanged']]),
      changedFiles: [SPEC],
      specExists: () => false,
    });

    expect(plan.e2e).toBe(false);
    expect(plan.e2eGrep).toBe('');
  });

  it.each([
    '.github/workflows/ci.yml',
    'scripts/ci-plan.ts',
    'scripts/lib/ci-tier.ts',
    'scripts/lib/validation-base.ts',
    'scripts/validate.sh',
  ])('forces every job to run when %s changes', (ciFile) => {
    const plan = buildCiPlan({
      tier: 'pr',
      runAll: false,
      reason: 'PR diff',
      affectedTasks: new Map(),
      changedFiles: [ciFile],
      specExists: ALL_SPECS_EXIST,
    });

    expect(plan).toMatchObject({
      runAll: true,
      lint: true,
      convexGenerated: true,
      lintTasks: [...LINT_TASKS, IFTTT_TASK],
      typecheckTasks: [...TYPECHECK_TASKS],
      logging: true,
      test: true,
      rootTestTasks: [...ROOT_TEST_TASKS],
      frontendTests: true,
      backendTests: true,
      stripe: true,
      build: true,
      storybook: true,
      e2e: true,
      e2eGrep: '',
    });
  });
});

describe('resolveDiffRange', () => {
  it('uses HEAD^1...HEAD when GitHub Actions checked out a PR merge commit', () => {
    const range = resolveDiffRange({
      env: {
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_EVENT_PATH: '/fake/event.json',
      },
      readEvent: () => ({
        pull_request: {base: {sha: 'stale000'}, head: {sha: 'prhead11'}},
      }),
      commitExists: () => true,
      revParse: (ref) =>
        ref === 'HEAD^1'
          ? 'livebase99'
          : ref === 'HEAD^2'
            ? 'prhead11'
            : undefined,
    });

    expect(range).toMatchObject({
      kind: 'range',
      base: 'livebase99',
      head: 'HEAD',
    });
  });

  it('falls back to PR base...head when HEAD is not a merge commit', () => {
    const range = resolveDiffRange({
      env: {
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_EVENT_PATH: '/fake/event.json',
      },
      readEvent: () => ({
        pull_request: {base: {sha: 'abc1234'}, head: {sha: 'def5678'}},
      }),
      commitExists: () => true,
      revParse: () => undefined,
    });

    expect(range).toMatchObject({
      kind: 'range',
      base: 'abc1234',
      head: 'def5678',
    });
  });

  it('always runs all jobs on branch push events so prior failed or cancelled commits cannot deploy unchecked', () => {
    const range = resolveDiffRange({
      env: {
        GITHUB_EVENT_NAME: 'push',
        GITHUB_EVENT_PATH: '/fake/event.json',
      },
      readEvent: () => ({
        before: 'abc1234',
        after: 'def5678',
      }),
      commitExists: () => true,
    });

    expect(range.kind).toBe('run-all');
  });

  it('fails closed to run-all when PR base commit is missing', () => {
    const range = resolveDiffRange({
      env: {
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_EVENT_PATH: '/fake/event.json',
      },
      readEvent: () => ({
        pull_request: {base: {sha: 'deadbeef'}, head: {sha: 'cafe1234'}},
      }),
      commitExists: (ref) => ref !== 'deadbeef',
      revParse: () => undefined,
    });

    expect(range.kind).toBe('run-all');
  });
});

describe('parseTurboQueryOutput', () => {
  it('skips leading warning lines before the JSON document', () => {
    const tasks = parseTurboQueryOutput(
      '[WARN] deprecated setting\n{"data":{"affectedTasks":{"items":[{"fullName":"frontend#build:ci","reason":{"__typename":"TaskFileChanged"}}]}}}',
    );
    expect(tasks.get('frontend#build:ci')).toBe('TaskFileChanged');
  });
});

describe('assertSafeGitRef and prTierGrep', () => {
  it('rejects refs with shell or GraphQL metacharacters', () => {
    expect(() => assertSafeGitRef('main" } {', 'test')).toThrow();
    expect(() => assertSafeGitRef('--flag', 'test')).toThrow();
    expect(assertSafeGitRef('origin/develop', 'test')).toBe('origin/develop');
  });

  it('escapes regex metacharacters in spec paths', () => {
    expect(prTierGrep(['e2e/tickets.e2e-spec.ts'], false)).toBe(
      'tickets\\.e2e-spec\\.ts',
    );
  });
});
