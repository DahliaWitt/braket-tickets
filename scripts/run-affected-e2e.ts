import {execFileSync, execSync} from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import {fileURLToPath} from 'url';
import {fullSuiteReason} from './lib/ci-tier';
import {resolveValidationBaseRef} from './lib/validation-base';

// Configuration
const E2E_DIR = 'frontend/e2e';
const GLOBAL_TRIGGERS: string[] = [
  'backend/convex/', // Backend changes affect everything
  'backend/package.json',
  'frontend/src/', // Frontend source code (conservative approach: run all)
  'package.json',
  'pnpm-lock.yaml',
  'angular.json',
  'playwright.config.ts',
];
// The E2E suite's own config. A change here runs every spec in both tiers.
const E2E_SUITE_CONFIG = 'frontend/playwright.config.ts';
// Spec paths are passed to a shell by the CI `e2e` job, so anything outside
// this shape runs the whole suite instead.
const SAFE_SPEC_PATTERN = /^e2e\/[\w./-]+\.e2e-spec\.ts$/;
const IGNORE_PATTERNS: string[] = [
  '.md',
  'docs/',
  '.husky/',
  '.github/',
  '.vscode/',
  '.cursor/',
  'LICENSE',
  '.gitignore',
];
// Files within global-trigger directories that are test-only infrastructure.
// Changes to these don't affect production behavior and shouldn't trigger ALL tests.
// If only these files changed, run only the directly-modified E2E specs (if any).
const TEST_ONLY_FILES: string[] = [
  'backend/convex/testing/',
  'scripts/e2e.ts',
  'scripts/run-affected-e2e.ts',
];

interface PushEvent {
  ref?: string;
  before?: string;
  after?: string;
}

interface PullRequestEvent {
  pull_request?: {
    base?: {sha?: string};
    head?: {sha?: string};
  };
}

type GithubEvent = PushEvent & PullRequestEvent;

const SAFE_GIT_REF_PATTERN = /^(?!-)(?!.*\.\.)(?!.*[\s~^:?*[\]\\])[\w./-]+$/;

function hasControlCharacter(value: string): boolean {
  return Array.from(value).some((char) => {
    const code = char.charCodeAt(0);
    return code <= 31 || code === 127;
  });
}

function assertSafeGitRef(ref: string, label: string): string {
  const trimmed = ref.trim();
  if (
    trimmed !== ref ||
    hasControlCharacter(trimmed) ||
    !SAFE_GIT_REF_PATTERN.test(trimmed)
  ) {
    throw new Error(`Unsafe git ref for ${label}`);
  }
  return trimmed;
}

function gitOutput(args: string[]): string {
  return execFileSync('git', args, {encoding: 'utf8'});
}

function gitIgnore(args: string[]): void {
  execFileSync('git', args, {stdio: 'ignore'});
}

function splitGitLines(output: string): string[] {
  return output.trim().split('\n').filter(Boolean);
}

function resolvePushCompareRef(event: PushEvent): string | null {
  const explicitRef = process.env['E2E_PUSH_BASE_REF']?.trim();
  if (explicitRef) {
    return explicitRef;
  }

  const eventRef = event.ref ?? process.env['GITHUB_REF'] ?? '';
  if (eventRef === 'refs/heads/develop') {
    // develop->main is maintained as a long-lived PR; compare against main for PR-accurate impact.
    return 'origin/main';
  }

  return null;
}

/**
 * Get list of changed files
 */
function getChangedFiles(): string[] {
  try {
    const eventName = process.env['GITHUB_EVENT_NAME'];
    const eventPath = process.env['GITHUB_EVENT_PATH'];

    if (eventName && eventPath && fs.existsSync(eventPath)) {
      try {
        const event = JSON.parse(
          fs.readFileSync(eventPath, 'utf8'),
        ) as GithubEvent;

        if (eventName === 'push') {
          const before = event.before;
          const after = event.after ?? process.env['GITHUB_SHA'];
          const pushCompareRef = resolvePushCompareRef(event);

          if (pushCompareRef && after) {
            const safePushCompareRef = assertSafeGitRef(
              pushCompareRef,
              'push compare ref',
            );
            const safeAfter = assertSafeGitRef(after, 'push after sha');
            try {
              gitIgnore(['rev-parse', '--verify', safePushCompareRef]);
              console.log(
                `Detecting push changes against '${safePushCompareRef}...${safeAfter}'...`,
              );
              return splitGitLines(
                gitOutput([
                  'diff',
                  '--name-only',
                  `${safePushCompareRef}...${safeAfter}`,
                ]),
              );
            } catch {
              console.warn(
                `Push compare ref '${safePushCompareRef}' unavailable, falling back to '${before}..${safeAfter}'`,
              );
            }
          }

          if (before && after && !/^0+$/.test(before)) {
            const safeBefore = assertSafeGitRef(before, 'push before sha');
            const safeAfter = assertSafeGitRef(after, 'push after sha');
            console.log(
              `Detecting push changes against '${safeBefore}..${safeAfter}'...`,
            );
            return splitGitLines(
              gitOutput(['diff', '--name-only', safeBefore, safeAfter]),
            );
          }
        }

        if (eventName === 'pull_request') {
          const baseSha = event.pull_request?.base?.sha;
          const headSha =
            event.pull_request?.head?.sha ?? process.env['GITHUB_SHA'];

          if (baseSha && headSha) {
            const safeBaseSha = assertSafeGitRef(baseSha, 'PR base sha');
            const safeHeadSha = assertSafeGitRef(headSha, 'PR head sha');
            console.log(
              `Detecting PR changes against '${safeBaseSha}...${safeHeadSha}'...`,
            );
            return splitGitLines(
              gitOutput([
                'diff',
                '--name-only',
                `${safeBaseSha}...${safeHeadSha}`,
              ]),
            );
          }
        }
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        console.warn(`Failed to parse CI event payload: ${msg}`);
      }
    }

    const baseRef = assertSafeGitRef(
      resolveValidationBaseRef(),
      'validation base ref',
    );

    console.log(`Detecting changes against '${baseRef}'...`);

    // Check if baseRef exists
    try {
      gitIgnore(['rev-parse', '--verify', baseRef]);
    } catch {
      console.log(`Ref ${baseRef} not found, comparing against HEAD^`);
      return splitGitLines(gitOutput(['diff', '--name-only', 'HEAD^', 'HEAD']));
    }

    // 3-dot diff: changes in HEAD since divergence
    return splitGitLines(
      gitOutput(['diff', '--name-only', `${baseRef}...HEAD`]),
    );
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error('Failed to get changed files:', msg);
    if (process.env['CI']) {
      console.error(
        'Failing in CI - git errors must not silently skip E2E tests.',
      );
      process.exit(1);
    }
    return [];
  }
}

interface DetermineTestsResult {
  runAll: boolean;
  specs: string[];
  /** `pr` tier only: the app changed, so run the `@smoke` tests. */
  smoke: boolean;
}

/**
 * `full`: any change that can affect the app runs the whole suite. Merge-queue
 * PRs, PRs to `main`, branch pushes, and local runs use it.
 * `pr`: ordinary PRs to `develop` run the `@smoke` tests for an app change,
 * plus any specs the PR changed. The merge queue runs the whole suite before
 * anything merges.
 */
export type E2eTier = 'full' | 'pr';

export function resolveE2eTier(env: NodeJS.ProcessEnv = process.env): E2eTier {
  const reason = fullSuiteReason({
    eventName: env['GITHUB_EVENT_NAME']?.trim() || undefined,
    baseRef: env['GITHUB_BASE_REF']?.trim() || undefined,
    headRef: env['GITHUB_HEAD_REF']?.trim() || undefined,
  });
  return reason === null ? 'pr' : 'full';
}

/**
 * Determine which tests to run
 */
export function determineTests(
  changedFiles: string[],
  tier: E2eTier = 'full',
): DetermineTestsResult {
  const specsToRun = new Set<string>();
  let runAll = false;
  let smoke = false;

  console.log('Changed files:');
  changedFiles.forEach((f) => console.log(` - ${f}`));

  for (const file of changedFiles) {
    // 1. Ignored files
    if (
      IGNORE_PATTERNS.some(
        (p) => file.endsWith(p) || file.startsWith(p) || file.includes('/' + p),
      )
    ) {
      continue;
    }

    // 2. Test-only infrastructure files (skip - they don't affect production behavior)
    if (
      TEST_ONLY_FILES.some((t) =>
        t.endsWith('/') ? file.startsWith(t) : file === t,
      )
    ) {
      console.log(`Test-only file: ${file} -> Skipping (no production impact)`);
      continue;
    }

    // 3. E2E suite config
    if (file === E2E_SUITE_CONFIG) {
      console.log(`E2E config changed: ${file} -> Running ALL tests`);
      runAll = true;
      break;
    }

    // 4. App changes on an ordinary PR run the smoke tests. The merge queue
    // runs the whole suite.
    if (tier === 'pr' && !file.startsWith(E2E_DIR)) {
      console.log(`Not an E2E suite file: ${file} -> Running smoke tests`);
      smoke = true;
      continue;
    }

    // 5. Global triggers
    if (GLOBAL_TRIGGERS.some((t) => file.startsWith(t) || file === t)) {
      console.log(`Global trigger found: ${file} -> Running ALL tests`);
      runAll = true;
      break;
    }

    // 6. E2E specs changed directly
    if (file.startsWith(E2E_DIR) && file.endsWith('.e2e-spec.ts')) {
      // Standardize path relative to project root
      // The e2e.ts passes files to playwright.
      // Playwright config testDir is './e2e' (relative to frontend).
      // However, we run playwright via e2e.ts which runs `pnpm --filter frontend exec playwright test ...`
      // If we pass paths, they should be relative to where playwright runs (frontend root)?
      // e2e.ts args are passed as passthroughArgs.
      // `pnpm --filter frontend exec playwright test [args]`.
      // If I pass `frontend/e2e/foo.spec.ts` (root relative), playwright inside frontend dir might get confused or handle it?
      // Usually `playwright test e2e/foo.spec.ts` works if inside frontend dir.
      // So I should strip 'frontend/' prefix.
      const relativeSpec = path.relative('frontend', file);
      if (!SAFE_SPEC_PATTERN.test(relativeSpec)) {
        console.log(`Unusual spec path: ${file} -> Running ALL tests`);
        runAll = true;
        break;
      }
      specsToRun.add(relativeSpec);
      console.log(`Spec modified: ${file} -> Running ${relativeSpec}`);
      continue;
    }

    // 7. Other files in E2E dir (helpers, etc)
    if (file.startsWith(E2E_DIR)) {
      console.log(`E2E utility changed: ${file} -> Running ALL tests`);
      runAll = true;
      break;
    }

    // 8. Unknown file
    console.log(`Unknown file impact: ${file} -> Running ALL tests`);
    runAll = true;
    break;
  }

  return {runAll, specs: Array.from(specsToRun), smoke};
}

/**
 * Playwright `--grep` pattern for a `pr` tier run: the `@smoke` tests and every
 * test in the changed specs. Playwright matches it against the spec path too.
 * Returns '' when there is nothing to narrow to.
 */
export function prTierGrep(specs: string[], smoke: boolean): string {
  const specPatterns = specs.map((spec) =>
    spec.replace(/^e2e\//, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
  );
  return [...(smoke ? ['@smoke'] : []), ...specPatterns].join('|');
}

function shellQuote(value: string): string {
  if (value === '') return "''";
  if (/^[A-Za-z0-9_./:-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Get uncommitted (staged + unstaged) changed files.
 * Ensures locally-modified E2E specs are detected even without a commit.
 */
function getUncommittedFiles(): string[] {
  try {
    const staged = gitOutput(['diff', '--cached', '--name-only']).trim();
    const unstaged = gitOutput(['diff', '--name-only']).trim();
    const untracked = gitOutput([
      'ls-files',
      '--others',
      '--exclude-standard',
    ]).trim();
    const combined = new Set<string>([
      ...staged.split('\n').filter(Boolean),
      ...unstaged.split('\n').filter(Boolean),
      ...untracked.split('\n').filter(Boolean),
    ]);
    return Array.from(combined);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    console.warn(`Failed to get uncommitted files: ${msg}`);
    return [];
  }
}

// Execution
function main(): void {
  const committedChanges = getChangedFiles();
  const uncommittedChanges = getUncommittedFiles();
  const changedFiles = Array.from(
    new Set([...committedChanges, ...uncommittedChanges]),
  );

  if (changedFiles.length === 0) {
    console.log('No relevant changes detected. Skipping E2E tests.');
    process.exit(0);
  }

  const tier = resolveE2eTier();
  console.log(`E2E tier: ${tier}`);
  const selection = determineTests(changedFiles, tier);
  const runAll = selection.runAll;
  // A deleted spec is still in the diff. Passing it to Playwright fails the run.
  const specs = selection.specs.filter((spec) =>
    fs.existsSync(path.join('frontend', spec)),
  );

  // --check-only: output whether E2E should run, then exit (no test execution)
  if (process.argv.includes('--check-only')) {
    // `grep` is empty when the whole suite must run. Only the `pr` tier
    // narrows a CI run.
    const grep =
      tier === 'pr' && !runAll ? prTierGrep(specs, selection.smoke) : '';
    const shouldRun = runAll || specs.length > 0 || selection.smoke;
    const outputFile = process.env['GITHUB_OUTPUT'];
    if (outputFile) {
      fs.appendFileSync(
        outputFile,
        `should_run=${String(shouldRun)}\ngrep=${grep}\n`,
      );
    }
    console.log(
      `E2E check: should_run=${String(shouldRun)} runAll=${String(runAll)} grep=${grep}`,
    );
    process.exit(0);
  }

  if (!runAll && specs.length === 0) {
    console.log('Only ignored files changed (docs, etc). Skipping E2E tests.');
    process.exit(0);
  }

  // Construct command
  let finalCmd = 'npx tsx scripts/e2e.ts --build';
  const executionLabel = runAll
    ? 'Running ALL E2E tests'
    : `Running AFFECTED E2E tests: ${specs.join(', ')}`;

  if (!runAll) {
    finalCmd += ` ${specs.map(shellQuote).join(' ')}`;
  }

  try {
    // Use stdio inherit to show output
    if (process.argv.includes('--dry-run')) {
      console.log(`[DRY RUN] Would execute: ${finalCmd}`);
    } else {
      console.log(executionLabel);
      execSync(finalCmd, {stdio: 'inherit'});
    }
  } catch (e: unknown) {
    // Exit with the error code from the test run
    if (!process.argv.includes('--dry-run')) {
      const exitCode =
        e !== null &&
        typeof e === 'object' &&
        'status' in e &&
        typeof (e as {status: unknown}).status === 'number'
          ? (e as {status: number}).status
          : 1;
      process.exit(exitCode);
    }
  }
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main();
}
