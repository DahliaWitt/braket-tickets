// @vitest-environment node

import {execFileSync} from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {beforeAll, describe, expect, it} from 'vitest';
import {
  BACKEND_TEST_TASK,
  BUILD_CI_TASK,
  CONVEX_GENERATED_TASK,
  E2E_TASK,
  FRONTEND_TEST_TASK,
  IFTTT_TASK,
  LINT_TASKS,
  LOGGING_TASK,
  REPO_ROOT,
  ROOT_TEST_TASKS,
  STORYBOOK_TASK,
  STRIPE_CONTRACTS_TASK,
  TYPECHECK_TASKS,
} from './ci-plan';

interface PackageJson {
  readonly name?: string;
  readonly scripts?: Record<string, string>;
}

interface TurboJson {
  readonly tasks?: Record<string, unknown>;
}

const WORKSPACE_PACKAGE_DIRS = [
  '.',
  'frontend',
  'backend',
  'shared',
  'scripts',
] as const;

function loadWorkspaceScripts(): Map<string, Set<string>> {
  const scriptsByPackage = new Map<string, Set<string>>();

  for (const dir of WORKSPACE_PACKAGE_DIRS) {
    const pkgPath = path.join(REPO_ROOT, dir, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as PackageJson;
    const key = dir === '.' ? '//' : (pkg.name ?? dir);
    scriptsByPackage.set(key, new Set(Object.keys(pkg.scripts ?? {})));
  }

  return scriptsByPackage;
}

function loadTurboTasks(): Set<string> {
  const turbo = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'turbo.json'), 'utf8'),
  ) as TurboJson;
  return new Set(Object.keys(turbo.tasks ?? {}));
}

function extractValidateShTasks(): string[] {
  const source = fs.readFileSync(
    path.join(REPO_ROOT, 'scripts', 'validate.sh'),
    'utf8',
  );
  const taskIds = new Set<string>();
  // Match explicit package#task tokens referenced in validate.sh task arrays and calls.
  for (const match of source.matchAll(
    /['"]((?:\/\/|@[a-z0-9-]+\/[a-z0-9-]+|[a-z0-9-]+)#[a-z0-9:_-]+)['"]/gi,
  )) {
    const taskId = match[1];
    if (taskId) taskIds.add(taskId);
  }
  return Array.from(taskIds).sort();
}

describe('Turborepo task wiring', () => {
  const scriptsByPackage = loadWorkspaceScripts();
  const turboTasks = loadTurboTasks();

  const ciPlanTasks: readonly string[] = [
    CONVEX_GENERATED_TASK,
    ...LINT_TASKS,
    IFTTT_TASK,
    ...TYPECHECK_TASKS,
    LOGGING_TASK,
    ...ROOT_TEST_TASKS,
    FRONTEND_TEST_TASK,
    BACKEND_TEST_TASK,
    STRIPE_CONTRACTS_TASK,
    BUILD_CI_TASK,
    STORYBOOK_TASK,
    E2E_TASK,
  ];

  const allCheckedTasks = Array.from(
    new Set([...ciPlanTasks, ...extractValidateShTasks()]),
  ).sort();

  it('has a real package.json script for every task referenced by ci-plan.ts and validate.sh', () => {
    const missing: string[] = [];

    for (const taskId of allCheckedTasks) {
      const hashIdx = taskId.indexOf('#');
      expect(hashIdx).toBeGreaterThan(0);
      const pkg = taskId.slice(0, hashIdx);
      const task = taskId.slice(hashIdx + 1);

      const pkgScripts = scriptsByPackage.get(pkg);
      if (!pkgScripts || !pkgScripts.has(task)) {
        missing.push(taskId);
      }
    }

    expect(missing).toEqual([]);
  });

  it('declares every referenced task in turbo.json (either package-scoped or generic)', () => {
    const undeclared: string[] = [];

    for (const taskId of allCheckedTasks) {
      const hashIdx = taskId.indexOf('#');
      const task = taskId.slice(hashIdx + 1);
      if (!turboTasks.has(taskId) && !turboTasks.has(task)) {
        undeclared.push(taskId);
      }
    }

    expect(undeclared).toEqual([]);
  });

  describe('resolved task input contracts', () => {
    let tasksById: Map<string, Record<string, string>>;

    beforeAll(() => {
      const turboBin = path.join(REPO_ROOT, 'node_modules', '.bin', 'turbo');
      const raw = execFileSync(
        turboBin,
        ['run', STRIPE_CONTRACTS_TASK, E2E_TASK, '--dry=json'],
        {cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024},
      );
      const parsed = JSON.parse(raw.slice(raw.indexOf('{'))) as {
        tasks: {taskId: string; inputs: Record<string, string>}[];
      };
      tasksById = new Map(parsed.tasks.map((t) => [t.taskId, t.inputs]));
    });

    it('hashes convex/stripe/sandbox_contract.test.ts in backend#test:stripe-contracts', () => {
      expect(tasksById.get(STRIPE_CONTRACTS_TASK)).toHaveProperty(
        'convex/stripe/sandbox_contract.test.ts',
      );
    });

    it('excludes audit specs and markdown while hashing standard specs in frontend#test:e2e:full', () => {
      const e2eInputs = tasksById.get(E2E_TASK);
      expect(e2eInputs).not.toHaveProperty('e2e/audit/audit.e2e-spec.ts');
      expect(e2eInputs).not.toHaveProperty('e2e/AGENTS.md');
      expect(e2eInputs).toHaveProperty(
        'e2e/payments/purchase-flow.e2e-spec.ts',
      );
    });
  });
});
