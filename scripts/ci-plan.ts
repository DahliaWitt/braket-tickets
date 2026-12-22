import {execFileSync} from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {fullSuiteReason} from './lib/ci-tier';
import {resolveValidationBaseRef} from './lib/validation-base';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

export const LINT_TASKS = [
  '//#lint:frontend',
  '//#lint:convex',
  '//#lint:other',
  'backend#check:authz-boundaries',
  '//#check:event-time-drift',
  '//#build:docs-manifest',
] as const;

export const TYPECHECK_TASKS = [
  'frontend#typecheck',
  'backend#typecheck',
  'backend#typecheck:scripts',
  '@braket/shared#typecheck',
  '@braket/scripts#typecheck',
] as const;

export const ROOT_TEST_TASKS = [
  '//#test:root',
  '//#test:eslint-rules',
] as const;

export const IFTTT_TASK = '//#lint:ifttt';
export const CONVEX_GENERATED_TASK = '//#check:convex-generated';
export const LOGGING_TASK = 'backend#check:logging';
export const FRONTEND_TEST_TASK = 'frontend#test:coverage';
export const BACKEND_TEST_TASK = 'backend#test:coverage';
export const STRIPE_CONTRACTS_TASK = 'backend#test:stripe-contracts';
export const BUILD_CI_TASK = 'frontend#build:ci';
export const STORYBOOK_TASK = 'frontend#build-storybook';
export const E2E_TASK = 'frontend#test:e2e:full';

const E2E_DIR_PREFIX = 'frontend/e2e/';
const E2E_AUDIT_PREFIX = 'frontend/e2e/audit/';
const E2E_SUITE_CONFIG = 'frontend/playwright.config.ts';
const SAFE_SPEC_PATTERN = /^e2e\/[\w./-]+\.e2e-spec\.ts$/;
const SAFE_GIT_REF_PATTERN =
  /^(?!-)(?!.*\.\.)(?!.*[\s~^:?*[\]\\"'{}()])[\w./-]+$/;
const SAFE_SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[\w.]+)?$/;

// CI orchestration files intentionally stay outside turbo.json inputs so
// workflow edits do not bust local `pnpm validate` caches, yet changing them
// in CI must exercise every job.
const CI_FORCE_ALL_FILES = new Set([
  '.github/workflows/ci.yml',
  'scripts/ci-plan.ts',
  'scripts/lib/ci-tier.ts',
  'scripts/lib/validation-base.ts',
  'scripts/validate.sh',
]);

// Non-spec files included in frontend#test:e2e:full inputs outside frontend/e2e/.
// Used only when a PR touches both an .e2e-spec.ts file and an app/harness file
// so we know whether to include `@smoke` alongside the edited spec.
const E2E_HARNESS_EXACT_FILES = new Set([
  'scripts/e2e.ts',
  'scripts/with-env.ts',
  'convex.json',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'turbo.json',
  'tsconfig.base.json',
  '.nvmrc',
  'backend/package.json',
  'frontend/package.json',
  'frontend/angular.json',
]);

const E2E_HARNESS_PREFIXES = [
  'scripts/lib/',
  '.github/actions/run-e2e/',
  '.github/actions/setup-node-pnpm/',
  'shared/',
] as const;

export type CiTier = 'pr' | 'full';

export interface CiPlan {
  readonly tier: CiTier;
  readonly runAll: boolean;
  readonly reason: string;
  readonly lint: boolean;
  readonly convexGenerated: boolean;
  readonly lintTasks: readonly string[];
  readonly typecheckTasks: readonly string[];
  readonly logging: boolean;
  readonly test: boolean;
  readonly rootTestTasks: readonly string[];
  readonly frontendTests: boolean;
  readonly backendTests: boolean;
  readonly stripe: boolean;
  readonly build: boolean;
  readonly storybook: boolean;
  readonly e2e: boolean;
  readonly e2eGrep: string;
  readonly e2eSpecs: readonly string[];
}

export interface BuildCiPlanInput {
  readonly tier: CiTier;
  readonly runAll: boolean;
  readonly reason: string;
  readonly affectedTasks: ReadonlyMap<string, string>;
  readonly changedFiles: readonly string[];
  readonly specExists: (frontendRelativeSpec: string) => boolean;
}

interface GithubEvent {
  readonly ref?: string;
  readonly before?: string;
  readonly after?: string;
  readonly pull_request?: {
    readonly base?: {readonly sha?: string};
    readonly head?: {readonly sha?: string};
  };
}

export type DiffRange =
  | {
      readonly kind: 'range';
      readonly base: string;
      readonly head: string | undefined;
      readonly reason: string;
    }
  | {
      readonly kind: 'run-all';
      readonly reason: string;
    };

function hasControlCharacter(value: string): boolean {
  return Array.from(value).some((char) => {
    const code = char.charCodeAt(0);
    return code <= 31 || code === 127;
  });
}

export function assertSafeGitRef(ref: string, label: string): string {
  const trimmed = ref.trim();
  if (
    trimmed === '' ||
    trimmed !== ref ||
    hasControlCharacter(trimmed) ||
    !SAFE_GIT_REF_PATTERN.test(trimmed)
  ) {
    throw new Error(`Unsafe git ref for ${label}: ${JSON.stringify(ref)}`);
  }
  return trimmed;
}

function normalizeRepoPath(filePath: string): string {
  return filePath.trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

export function resolveCiTier(env: NodeJS.ProcessEnv = process.env): CiTier {
  const reason = fullSuiteReason({
    eventName: env['GITHUB_EVENT_NAME']?.trim() || undefined,
    baseRef: env['GITHUB_BASE_REF']?.trim() || undefined,
    headRef: env['GITHUB_HEAD_REF']?.trim() || undefined,
  });
  return reason === null ? 'pr' : 'full';
}

/**
 * Playwright `--grep` pattern for a `pr` tier run: `@smoke` plus every edited
 * spec path. Empty string means run the full sharded suite.
 */
export function prTierGrep(specs: readonly string[], smoke: boolean): string {
  const specPatterns = specs.map((spec) =>
    spec.replace(/^e2e\//, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
  );
  return [...(smoke ? ['@smoke'] : []), ...specPatterns].join('|');
}

function isHarnessOrGlobalFile(file: string): boolean {
  if (E2E_HARNESS_EXACT_FILES.has(file)) return true;
  return E2E_HARNESS_PREFIXES.some((prefix) => file.startsWith(prefix));
}

export function buildCiPlan(input: BuildCiPlanInput): CiPlan {
  const normalizedFiles = input.changedFiles
    .map(normalizeRepoPath)
    .filter((f) => f !== '');

  const forceAllTrigger = normalizedFiles.find((f) =>
    CI_FORCE_ALL_FILES.has(f),
  );
  const runAll = input.runAll || forceAllTrigger !== undefined;
  const reason =
    forceAllTrigger !== undefined
      ? `CI orchestration file changed (${forceAllTrigger}); running all jobs.`
      : input.reason;

  const hasTask = (task: string): boolean =>
    runAll || input.affectedTasks.has(task);

  const affectedLintTasks = LINT_TASKS.filter((t) => hasTask(t));
  const typecheckTasks = TYPECHECK_TASKS.filter((t) => hasTask(t));
  const convexGenerated = hasTask(CONVEX_GENERATED_TASK);
  const logging = hasTask(LOGGING_TASK);
  // ifttt-lint checks file coupling across all file types (including docs/yaml),
  // so run it whenever any file changed or we are failing closed.
  const lint =
    runAll ||
    normalizedFiles.length > 0 ||
    affectedLintTasks.length > 0 ||
    typecheckTasks.length > 0 ||
    convexGenerated ||
    logging;
  const lintTasks = lint ? [...affectedLintTasks, IFTTT_TASK] : [];

  const rootTestTasks = ROOT_TEST_TASKS.filter((t) => hasTask(t));
  const frontendTests = hasTask(FRONTEND_TEST_TASK);
  const backendTests = hasTask(BACKEND_TEST_TASK);
  const test = rootTestTasks.length > 0 || frontendTests || backendTests;

  const stripe = hasTask(STRIPE_CONTRACTS_TASK);
  const build = hasTask(BUILD_CI_TASK);
  const storybook = hasTask(STORYBOOK_TASK);

  const {e2e, e2eGrep, e2eSpecs} = planE2e({
    tier: input.tier,
    runAll,
    affectedTasks: input.affectedTasks,
    changedFiles: normalizedFiles,
    specExists: input.specExists,
  });

  return {
    tier: input.tier,
    runAll,
    reason,
    lint,
    convexGenerated,
    lintTasks,
    typecheckTasks,
    logging,
    test,
    rootTestTasks,
    frontendTests,
    backendTests,
    stripe,
    build,
    storybook,
    e2e,
    e2eGrep,
    e2eSpecs,
  };
}

function planE2e(input: {
  readonly tier: CiTier;
  readonly runAll: boolean;
  readonly affectedTasks: ReadonlyMap<string, string>;
  readonly changedFiles: readonly string[];
  readonly specExists: (frontendRelativeSpec: string) => boolean;
}): {e2e: boolean; e2eGrep: string; e2eSpecs: string[]} {
  const {tier, runAll, affectedTasks, changedFiles, specExists} = input;

  if (!runAll && !affectedTasks.has(E2E_TASK)) {
    return {e2e: false, e2eGrep: '', e2eSpecs: []};
  }

  if (runAll || tier === 'full') {
    return {e2e: true, e2eGrep: '', e2eSpecs: []};
  }

  // `pr` tier (ordinary PR to develop) with frontend#test:e2e:full affected.
  let forceFullSuite = false;
  const changedSpecCandidates: string[] = [];

  for (const file of changedFiles) {
    if (file === E2E_SUITE_CONFIG) {
      forceFullSuite = true;
      break;
    }
    if (file.startsWith(E2E_DIR_PREFIX)) {
      if (file.startsWith(E2E_AUDIT_PREFIX) || file.endsWith('.md')) {
        // Audit specs are ignored by playwright.config.ts; markdown docs do not affect E2E.
        continue;
      }
      if (!file.endsWith('.e2e-spec.ts')) {
        // E2E helper, fixture, page object, or global setup changed.
        forceFullSuite = true;
        break;
      }
      const relativeSpec = file.slice('frontend/'.length);
      if (!SAFE_SPEC_PATTERN.test(relativeSpec)) {
        forceFullSuite = true;
        break;
      }
      changedSpecCandidates.push(relativeSpec);
    }
  }

  if (forceFullSuite) {
    return {e2e: true, e2eGrep: '', e2eSpecs: []};
  }

  const existingSpecs = changedSpecCandidates.filter((spec) =>
    specExists(spec),
  );
  const e2eReason = affectedTasks.get(E2E_TASK);
  const appOrHarnessChanged =
    changedSpecCandidates.length === 0 ||
    e2eReason !== 'TaskFileChanged' ||
    affectedTasks.has(BUILD_CI_TASK) ||
    affectedTasks.has(BACKEND_TEST_TASK) ||
    affectedTasks.has(CONVEX_GENERATED_TASK) ||
    changedFiles.some(
      (file) => !file.startsWith(E2E_DIR_PREFIX) && isHarnessOrGlobalFile(file),
    );

  if (!appOrHarnessChanged && existingSpecs.length === 0) {
    // Only deleted spec file(s) changed; nothing left to execute.
    return {e2e: false, e2eGrep: '', e2eSpecs: []};
  }

  const grep = prTierGrep(existingSpecs, appOrHarnessChanged);
  return {
    e2e: grep !== '',
    e2eGrep: grep,
    e2eSpecs: existingSpecs,
  };
}

export function parseTurboQueryOutput(stdout: string): Map<string, string> {
  const start = stdout.indexOf('{');
  if (start === -1) {
    throw new Error('turbo query produced no JSON output');
  }
  const parsed: unknown = JSON.parse(stdout.slice(start));
  if (
    parsed === null ||
    typeof parsed !== 'object' ||
    !('data' in parsed) ||
    parsed.data === null ||
    typeof parsed.data !== 'object' ||
    !('affectedTasks' in parsed.data) ||
    parsed.data.affectedTasks === null ||
    typeof parsed.data.affectedTasks !== 'object' ||
    !('items' in parsed.data.affectedTasks) ||
    !Array.isArray(parsed.data.affectedTasks.items)
  ) {
    throw new Error('Unexpected turbo query JSON structure');
  }

  const tasks = new Map<string, string>();
  for (const item of parsed.data.affectedTasks.items as unknown[]) {
    if (
      item !== null &&
      typeof item === 'object' &&
      'fullName' in item &&
      typeof item.fullName === 'string'
    ) {
      let reasonType = 'Unknown';
      if (
        'reason' in item &&
        item.reason !== null &&
        typeof item.reason === 'object' &&
        '__typename' in item.reason &&
        typeof item.reason.__typename === 'string'
      ) {
        reasonType = item.reason.__typename;
      }
      tasks.set(item.fullName, reasonType);
    }
  }
  return tasks;
}

export function formatGithubOutputs(plan: CiPlan): string {
  const entries: [string, string][] = [
    ['tier', plan.tier],
    ['run_all', String(plan.runAll)],
    ['lint', String(plan.lint)],
    ['convex_generated', String(plan.convexGenerated)],
    ['lint_tasks', plan.lintTasks.join(' ')],
    ['typecheck_tasks', plan.typecheckTasks.join(' ')],
    ['logging', String(plan.logging)],
    ['test', String(plan.test)],
    ['root_test_tasks', plan.rootTestTasks.join(' ')],
    ['frontend_tests', String(plan.frontendTests)],
    ['backend_tests', String(plan.backendTests)],
    ['stripe', String(plan.stripe)],
    ['build', String(plan.build)],
    ['storybook', String(plan.storybook)],
    ['e2e', String(plan.e2e)],
    ['e2e_grep', plan.e2eGrep],
  ];
  return entries.map(([key, value]) => `${key}=${value}\n`).join('');
}

function gitCommitExists(ref: string, repoRoot: string): boolean {
  try {
    execFileSync('git', ['cat-file', '-e', `${ref}^{commit}`], {
      cwd: repoRoot,
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

function gitRevParse(ref: string, repoRoot: string): string | undefined {
  try {
    const out = execFileSync('git', ['rev-parse', '--verify', '--quiet', ref], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return out || undefined;
  } catch {
    return undefined;
  }
}

export function resolveDiffRange(options: {
  readonly env: NodeJS.ProcessEnv;
  readonly explicitBase?: string;
  readonly explicitHead?: string;
  readonly repoRoot?: string;
  readonly readEvent?: (eventPath: string) => GithubEvent | undefined;
  readonly commitExists?: (ref: string) => boolean;
  readonly revParse?: (ref: string) => string | undefined;
}): DiffRange {
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const commitExists =
    options.commitExists ?? ((ref: string) => gitCommitExists(ref, repoRoot));
  const revParse =
    options.revParse ?? ((ref: string) => gitRevParse(ref, repoRoot));

  if (options.explicitBase) {
    const base = assertSafeGitRef(options.explicitBase, 'explicit --base');
    const head = options.explicitHead
      ? assertSafeGitRef(options.explicitHead, 'explicit --head')
      : undefined;
    if (!commitExists(base)) {
      return {
        kind: 'run-all',
        reason: `Base ref '${base}' is not present locally; failing closed to all jobs.`,
      };
    }
    return {
      kind: 'range',
      base,
      head,
      reason: `Comparing ${base}..${head ?? 'working-tree'}.`,
    };
  }

  const eventName = options.env['GITHUB_EVENT_NAME']?.trim();
  const eventPath = options.env['GITHUB_EVENT_PATH']?.trim();
  const readEvent =
    options.readEvent ??
    ((p: string): GithubEvent | undefined => {
      if (!fs.existsSync(p)) return undefined;
      return JSON.parse(fs.readFileSync(p, 'utf8')) as GithubEvent;
    });

  let event: GithubEvent | undefined;
  if (eventPath) {
    try {
      event = readEvent(eventPath);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        kind: 'run-all',
        reason: `Failed to parse GITHUB_EVENT_PATH (${msg}); failing closed to all jobs.`,
      };
    }
  }

  if (eventName === 'pull_request') {
    const rawPrHead = event?.pull_request?.head?.sha?.trim();
    const headParent1 = revParse('HEAD^1');
    const headParent2 = revParse('HEAD^2');
    // GitHub Actions checks out `refs/pull/N/merge`, where HEAD^1 is the live
    // target branch tip and HEAD^2 is the PR head. Diffing HEAD^1...HEAD avoids
    // pulling in commits merged to develop after a stale event.pull_request.base.sha.
    if (
      headParent1 &&
      headParent2 &&
      (!rawPrHead || headParent2 === rawPrHead)
    ) {
      const safeBase = assertSafeGitRef(headParent1, 'PR merge parent 1');
      return {
        kind: 'range',
        base: safeBase,
        head: 'HEAD',
        reason: `PR merge-commit diff against ${safeBase}...HEAD.`,
      };
    }

    const rawBase =
      event?.pull_request?.base?.sha ?? options.env['BASE_SHA']?.trim();
    if (!rawBase) {
      return {
        kind: 'run-all',
        reason: 'Missing PR base SHA; failing closed to all jobs.',
      };
    }
    const base = assertSafeGitRef(rawBase, 'PR base sha');
    const head = rawPrHead
      ? assertSafeGitRef(rawPrHead, 'PR head sha')
      : 'HEAD';
    if (!commitExists(base) || !commitExists(head)) {
      return {
        kind: 'run-all',
        reason: `PR ref range '${base}...${head}' missing from git history; failing closed to all jobs.`,
      };
    }
    return {
      kind: 'range',
      base,
      head,
      reason: `PR diff against ${base}...${head}.`,
    };
  }

  if (eventName === 'push') {
    // Always run all jobs on branch pushes (develop/main): diffing only
    // before..after would let a docs-only push conclude green on top of a
    // failed or cancelled commit and trigger deploy.yml for the full tree.
    // Tasks that already passed in the merge queue replay from the remote cache.
    return {
      kind: 'run-all',
      reason:
        'Branch push runs all jobs so prior failed or cancelled commits cannot deploy unchecked; unchanged tasks replay from the remote cache.',
    };
  }

  if (eventName) {
    return {
      kind: 'run-all',
      reason: `Event '${eventName}' runs all jobs.`,
    };
  }

  // Local invocation: compare against upstream / origin/develop including working tree.
  const localBase = assertSafeGitRef(
    resolveValidationBaseRef(),
    'validation base ref',
  );
  if (!commitExists(localBase)) {
    return {
      kind: 'run-all',
      reason: `Local base ref '${localBase}' not found; running all jobs.`,
    };
  }
  return {
    kind: 'range',
    base: localBase,
    head: undefined,
    reason: `Local diff against ${localBase}.`,
  };
}

function getChangedFiles(
  base: string,
  head: string | undefined,
  repoRoot: string,
): string[] {
  const results = new Set<string>();
  // When `head` is omitted (local working-tree diff), use `--merge-base` so
  // commits landed on `base` since branching are excluded from the diff.
  const diffArgs = head
    ? ['diff', '--name-only', '--no-renames', '-z', `${base}...${head}`]
    : ['diff', '--merge-base', '--name-only', '--no-renames', '-z', base];
  const committed = execFileSync('git', diffArgs, {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });
  for (const entry of committed.split('\0')) {
    const normalized = normalizeRepoPath(entry);
    if (normalized) results.add(normalized);
  }

  if (!head) {
    // Include untracked non-ignored files for local working-tree runs.
    const untracked = execFileSync(
      'git',
      ['ls-files', '--others', '--exclude-standard', '-z'],
      {cwd: repoRoot, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024},
    );
    for (const entry of untracked.split('\0')) {
      const normalized = normalizeRepoPath(entry);
      if (normalized) results.add(normalized);
    }
  }

  return Array.from(results).sort((a, b) => a.localeCompare(b));
}

function resolveTurboCommand(repoRoot: string): {
  readonly command: string;
  readonly prefixArgs: readonly string[];
} {
  const localBin = path.join(repoRoot, 'node_modules', '.bin', 'turbo');
  if (fs.existsSync(localBin)) {
    return {command: localBin, prefixArgs: []};
  }

  const rootPkg = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'),
  ) as {devDependencies?: Record<string, string>};
  const turboVersion = rootPkg.devDependencies?.['turbo']?.trim();
  if (!turboVersion || !SAFE_SEMVER_PATTERN.test(turboVersion)) {
    throw new Error(
      `Expected exact devDependencies.turbo semver in package.json, got ${JSON.stringify(turboVersion)}`,
    );
  }
  return {
    command: 'npx',
    prefixArgs: ['--yes', `turbo@${turboVersion}`],
  };
}

function queryTurboAffectedTasks(
  base: string,
  head: string | undefined,
  repoRoot: string,
): Map<string, string> {
  const safeBase = assertSafeGitRef(base, 'turbo base ref');
  const args = head
    ? `base: "${safeBase}", head: "${assertSafeGitRef(head, 'turbo head ref')}"`
    : `base: "${safeBase}"`;
  const query = `query { affectedTasks(${args}) { items { fullName reason { __typename } } } }`;

  const {command, prefixArgs} = resolveTurboCommand(repoRoot);
  const stdout = execFileSync(command, [...prefixArgs, 'query', query], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return parseTurboQueryOutput(stdout);
}

export function parseCliArgs(argv: readonly string[]): {
  readonly githubOutput: boolean;
  readonly json: boolean;
  readonly base: string | undefined;
  readonly head: string | undefined;
  readonly tier: CiTier | undefined;
} {
  let githubOutput = false;
  let json = false;
  let base: string | undefined;
  let head: string | undefined;
  let tier: CiTier | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--github-output') {
      githubOutput = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--base') {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        base = next;
        i++;
      }
    } else if (arg === '--head') {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        head = next;
        i++;
      }
    } else if (arg === '--tier') {
      const next = argv[i + 1];
      if (next === 'pr' || next === 'full') {
        tier = next;
        i++;
      }
    }
  }

  return {githubOutput, json, base, head, tier};
}

function computeLivePlan(
  options: {
    readonly base?: string;
    readonly head?: string;
    readonly tier?: CiTier;
  },
  repoRoot: string = REPO_ROOT,
): CiPlan {
  const tier = options.tier ?? resolveCiTier(process.env);
  const range = resolveDiffRange({
    env: process.env,
    explicitBase: options.base,
    explicitHead: options.head,
    repoRoot,
  });

  const specExists = (frontendRelativeSpec: string): boolean =>
    fs.existsSync(path.join(repoRoot, 'frontend', frontendRelativeSpec));

  if (range.kind === 'run-all') {
    return buildCiPlan({
      tier,
      runAll: true,
      reason: range.reason,
      affectedTasks: new Map(),
      changedFiles: [],
      specExists,
    });
  }

  let changedFiles: string[];
  let affectedTasks: Map<string, string>;
  try {
    changedFiles = getChangedFiles(range.base, range.head, repoRoot);
    affectedTasks = queryTurboAffectedTasks(range.base, range.head, repoRoot);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(
      `::warning::[ci-plan] Affected query failed (${msg}); failing closed to all jobs.\n`,
    );
    return buildCiPlan({
      tier,
      runAll: true,
      reason: `Affected query failed (${msg}); failing closed to all jobs.`,
      affectedTasks: new Map(),
      changedFiles: [],
      specExists,
    });
  }

  return buildCiPlan({
    tier,
    runAll: false,
    reason: range.reason,
    affectedTasks,
    changedFiles,
    specExists,
  });
}

function main(): void {
  const args = parseCliArgs(process.argv.slice(2));
  const plan = computeLivePlan(
    {base: args.base, head: args.head, tier: args.tier},
    REPO_ROOT,
  );

  if (args.githubOutput) {
    const outputFile = process.env['GITHUB_OUTPUT']?.trim();
    if (!outputFile) {
      throw new Error(
        '--github-output was requested, but GITHUB_OUTPUT is unset.',
      );
    }
    fs.appendFileSync(outputFile, formatGithubOutputs(plan));
  }

  if (args.json) {
    process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
    return;
  }

  process.stdout.write(
    `[ci-plan] tier=${plan.tier} run_all=${String(plan.runAll)}\n`,
  );
  process.stdout.write(`[ci-plan] reason: ${plan.reason}\n`);
  process.stdout.write(
    `[ci-plan] jobs: lint=${String(plan.lint)} test=${String(plan.test)} stripe=${String(plan.stripe)} build=${String(plan.build)} storybook=${String(plan.storybook)} e2e=${String(plan.e2e)}${plan.e2e ? ` (grep=${plan.e2eGrep || '<full>'})` : ''}\n`,
  );
  if (plan.lintTasks.length > 0) {
    process.stdout.write(`[ci-plan] lint_tasks: ${plan.lintTasks.join(' ')}\n`);
  }
  if (plan.typecheckTasks.length > 0) {
    process.stdout.write(
      `[ci-plan] typecheck_tasks: ${plan.typecheckTasks.join(' ')}\n`,
    );
  }
  if (plan.test) {
    process.stdout.write(
      `[ci-plan] test_details: root=[${plan.rootTestTasks.join(' ')}] frontend=${String(plan.frontendTests)} backend=${String(plan.backendTests)}\n`,
    );
  }
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main();
}
