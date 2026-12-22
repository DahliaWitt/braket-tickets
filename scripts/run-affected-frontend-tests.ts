import {execFileSync, spawnSync} from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';

import {fullSuiteReason} from './lib/ci-tier';

export type FrontendTestPlan =
  | {
      readonly mode: 'full';
      readonly reason: string;
    }
  | {
      readonly mode: 'skip';
      readonly reason: string;
    }
  | {
      readonly mode: 'related';
      readonly reason: string;
      readonly files: readonly [string, ...string[]];
    };

export interface CiRunContext {
  readonly eventName: string | undefined;
  readonly baseRef: string | undefined;
  readonly headRef: string | undefined;
  readonly baseSha: string | undefined;
}

export interface SelectFrontendTestPlanOptions {
  readonly context: CiRunContext;
  readonly getChangedFiles: (baseSha: string) => readonly string[];
  readonly resolveAssetOwners?: (repoRelPath: string) => readonly string[];
  readonly repoRoot?: string;
}

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const FRONTEND_PREFIX = 'frontend/';
const FRONTEND_SRC_PREFIX = 'frontend/src/';

const SAFE_GIT_REF_PATTERN = /^(?!-)(?!.*\.\.)(?!.*[\s~^:?*[\]\\])[\w./-]+$/;
const FRONTEND_TSCONFIG_PATTERN = /^frontend\/tsconfig[^/]*\.json$/;
const COMPONENT_ASSET_PATTERN = /\.(?:html|css|scss)$/;

const GLOBAL_EXACT_TRIGGERS = new Set([
  '.nvmrc',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tsconfig.base.json',
  'frontend/package.json',
  'frontend/vitest.config.ts',
  'frontend/src/test-setup.ts',
  'frontend/src/testing/mock-auth-client.ts',
  'frontend/src/declarations.d.ts',
  'frontend/angular.json',
  'frontend/.postcssrc.json',
  '.github/workflows/ci.yml',
  'scripts/run-affected-frontend-tests.ts',
  'scripts/lib/ci-tier.ts',
  'scripts/with-env.ts',
]);

const GLOBAL_PREFIX_TRIGGERS = [
  '.github/actions/setup-node-pnpm/',
  'frontend/scripts/',
  'shared/',
  'backend/convex/_generated/',
] as const;

// Specs that read external template files via fs.readFileSync rather than TS imports.
export const EXTRA_RELATED_FILES_BY_ASSET: Readonly<
  Record<string, readonly string[]>
> = {
  'frontend/src/app/features/legal/pages/terms-of-service/terms-of-service.html':
    ['src/app/features/legal/legal-version-sync.spec.ts'],
  'frontend/src/app/features/legal/pages/privacy-policy/privacy-policy.html': [
    'src/app/features/legal/legal-version-sync.spec.ts',
  ],
};

function normalizeRepoPath(filePath: string): string {
  return filePath.trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

function hasControlCharacter(value: string): boolean {
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code <= 31 || code === 127) {
      return true;
    }
  }
  return false;
}

export function assertSafeGitRef(ref: string): string {
  const trimmed = ref.trim();
  if (
    trimmed === '' ||
    trimmed !== ref ||
    hasControlCharacter(trimmed) ||
    !SAFE_GIT_REF_PATTERN.test(trimmed)
  ) {
    throw new Error(`Invalid git ref: ${JSON.stringify(ref)}`);
  }
  return trimmed;
}

export function isGlobalFrontendTestTrigger(filePath: string): boolean {
  const normalized = normalizeRepoPath(filePath);
  if (normalized === '') return false;
  if (GLOBAL_EXACT_TRIGGERS.has(normalized)) return true;
  if (FRONTEND_TSCONFIG_PATTERN.test(normalized)) return true;
  return GLOBAL_PREFIX_TRIGGERS.some((prefix) => normalized.startsWith(prefix));
}

function stripCommentsPreservingStrings(source: string): string {
  return source.replace(
    /\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g,
    (match) => {
      if (match.startsWith('//') || match.startsWith('/*')) {
        return '';
      }
      return match;
    },
  );
}

/**
 * Extracts relative file references from Angular component metadata
 * (`templateUrl`, `styleUrl`, `styleUrls`) in a TypeScript file.
 */
export function extractAngularAssetReferences(tsSource: string): string[] {
  const stripped = stripCommentsPreservingStrings(tsSource);
  const refs = new Set<string>();

  const singleUrlPattern =
    /(?<![\w$])(?:templateUrl|styleUrl)\s*:\s*(['"`])([^'"`${}]+)\1/g;
  for (const match of stripped.matchAll(singleUrlPattern)) {
    const ref = match[2]?.trim();
    if (ref) refs.add(ref);
  }

  const styleUrlsPattern = /(?<![\w$])styleUrls\s*:\s*\[([^\]]*)\]/g;
  const arrayStringPattern = /(['"`])([^'"`${}]+)\1/g;
  for (const match of stripped.matchAll(styleUrlsPattern)) {
    const body = match[1] ?? '';
    for (const item of body.matchAll(arrayStringPattern)) {
      const ref = item[2]?.trim();
      if (ref) refs.add(ref);
    }
  }

  return Array.from(refs);
}

function isCandidateComponentTs(filename: string): boolean {
  return (
    filename.endsWith('.ts') &&
    !filename.endsWith('.spec.ts') &&
    !filename.endsWith('.harness.ts') &&
    !filename.endsWith('.stories.ts') &&
    !filename.endsWith('.d.ts')
  );
}

/**
 * Resolves a changed `.html`, `.css`, or `.scss` file under `frontend/src/`
 * to the `frontend/`-relative `.ts` component file(s) in the same directory
 * that reference it via `templateUrl`, `styleUrl`, or `styleUrls`.
 */
export function resolveOwningComponentFiles(
  repoRelAssetPath: string,
  repoRoot: string = REPO_ROOT,
): string[] {
  const normalized = normalizeRepoPath(repoRelAssetPath);
  const targetAbsPath = path.resolve(repoRoot, normalized);
  const dirAbsPath = path.dirname(targetAbsPath);
  const frontendAbsRoot = path.resolve(repoRoot, 'frontend');

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirAbsPath, {withFileTypes: true});
  } catch {
    return [];
  }

  const candidateNames = entries
    .filter((entry) => entry.isFile() && isCandidateComponentTs(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const owners: string[] = [];
  for (const name of candidateNames) {
    const tsAbsPath = path.join(dirAbsPath, name);
    let source: string;
    try {
      source = fs.readFileSync(tsAbsPath, 'utf8');
    } catch {
      continue;
    }

    const refs = extractAngularAssetReferences(source);
    const matchesTarget = refs.some(
      (ref) => path.resolve(dirAbsPath, ref) === targetAbsPath,
    );
    if (matchesTarget) {
      owners.push(
        path.relative(frontendAbsRoot, tsAbsPath).replace(/\\/g, '/'),
      );
    }
  }

  return owners;
}

export function getChangedFilesBetween(
  baseSha: string,
  repoRoot: string = REPO_ROOT,
): string[] {
  const safeBase = assertSafeGitRef(baseSha);
  const raw = execFileSync(
    'git',
    ['diff', '--name-only', '--no-renames', '-z', `${safeBase}...HEAD`],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
    },
  );
  return raw
    .split('\0')
    .map(normalizeRepoPath)
    .filter((entry) => entry !== '');
}

export function selectFrontendTestPlan(
  options: SelectFrontendTestPlanOptions,
): FrontendTestPlan {
  const {context, getChangedFiles} = options;
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const resolveAssetOwners =
    options.resolveAssetOwners ??
    ((assetPath: string) => resolveOwningComponentFiles(assetPath, repoRoot));

  const fullReason = fullSuiteReason(context);
  if (fullReason !== null) {
    return {mode: 'full', reason: fullReason};
  }

  const baseSha = context.baseSha?.trim();
  if (!baseSha) {
    return {
      mode: 'full',
      reason:
        'Missing BASE_SHA for pull_request diff; failing closed to full suite.',
    };
  }

  let changedFiles: string[];
  try {
    changedFiles = getChangedFiles(baseSha)
      .map(normalizeRepoPath)
      .filter((entry) => entry !== '');
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      mode: 'full',
      reason: `Git diff failed (${message}); failing closed to full suite.`,
    };
  }

  if (changedFiles.length === 0) {
    return {
      mode: 'skip',
      reason: 'No changed files detected in diff.',
    };
  }

  for (const file of changedFiles) {
    if (isGlobalFrontendTestTrigger(file)) {
      return {
        mode: 'full',
        reason: `Global trigger changed: ${file}`,
      };
    }
  }

  const relatedFiles = new Set<string>();

  for (const file of changedFiles) {
    if (
      (file.startsWith('frontend/functions/') ||
        file.startsWith('frontend/e2e/')) &&
      file.endsWith('.ts') &&
      !file.endsWith('.e2e-spec.ts')
    ) {
      relatedFiles.add(file.slice(FRONTEND_PREFIX.length));
      continue;
    }

    if (!file.startsWith(FRONTEND_SRC_PREFIX)) {
      continue;
    }

    if (file.endsWith('.ts')) {
      relatedFiles.add(file.slice(FRONTEND_PREFIX.length));
      continue;
    }

    if (COMPONENT_ASSET_PATTERN.test(file)) {
      const owners = resolveAssetOwners(file);
      if (owners.length === 0) {
        return {
          mode: 'full',
          reason: `No owning component .ts found for ${file}; failing closed to full suite.`,
        };
      }
      for (const owner of owners) {
        relatedFiles.add(owner);
      }
      const extraSpecs = EXTRA_RELATED_FILES_BY_ASSET[file];
      if (extraSpecs) {
        for (const extra of extraSpecs) {
          relatedFiles.add(extra);
        }
      }
      continue;
    }

    if (file.startsWith('frontend/src/stories/') && file.endsWith('.mdx')) {
      continue;
    }

    return {
      mode: 'full',
      reason: `Unrecognized frontend/src file changed (${file}); failing closed to full suite.`,
    };
  }

  const sortedFiles = Array.from(relatedFiles).sort((a, b) =>
    a.localeCompare(b),
  );
  const [first, ...rest] = sortedFiles;
  if (first === undefined) {
    return {
      mode: 'skip',
      reason: 'No frontend unit-test-relevant files changed.',
    };
  }

  return {
    mode: 'related',
    reason: `Running related Vitest specs for ${String(sortedFiles.length)} frontend file${sortedFiles.length === 1 ? '' : 's'}.`,
    files: [first, ...rest],
  };
}

function readBaseShaFromEventPath(
  eventPath: string | undefined,
): string | undefined {
  if (!eventPath) return undefined;
  try {
    const raw = fs.readFileSync(eventPath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed !== null &&
      typeof parsed === 'object' &&
      'pull_request' in parsed &&
      parsed.pull_request !== null &&
      typeof parsed.pull_request === 'object' &&
      'base' in parsed.pull_request &&
      parsed.pull_request.base !== null &&
      typeof parsed.pull_request.base === 'object' &&
      'sha' in parsed.pull_request.base &&
      typeof parsed.pull_request.base.sha === 'string'
    ) {
      return parsed.pull_request.base.sha;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function resolveCiRunContext(
  env: NodeJS.ProcessEnv = process.env,
  explicitBaseSha?: string,
): CiRunContext {
  const baseSha =
    explicitBaseSha ??
    (env['BASE_SHA']?.trim() || undefined) ??
    readBaseShaFromEventPath(env['GITHUB_EVENT_PATH']);

  return {
    eventName: env['GITHUB_EVENT_NAME']?.trim() || undefined,
    baseRef: env['GITHUB_BASE_REF']?.trim() || undefined,
    headRef: env['GITHUB_HEAD_REF']?.trim() || undefined,
    baseSha,
  };
}

function writeGithubOutput(mode: FrontendTestPlan['mode']): void {
  const outputPath = process.env['GITHUB_OUTPUT'];
  if (!outputPath) return;
  fs.appendFileSync(outputPath, `mode=${mode}\n`);
}

export interface PlanCommand {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
}

/**
 * The commands a plan runs, in order. `full` runs the cached
 * `frontend#test:coverage` Turborepo task, so a run whose inputs already
 * passed (for example a `develop` push after its merge-queue run) replays it
 * and restores `frontend/coverage/coverage-final.json`.
 */
export function commandsForPlan(
  plan: FrontendTestPlan,
  repoRoot: string,
): PlanCommand[] {
  const frontendDir = path.join(repoRoot, 'frontend');

  switch (plan.mode) {
    case 'skip':
      return [];
    case 'full':
      return [
        {
          command: path.join(repoRoot, 'scripts', 'validate.sh'),
          args: ['run', 'frontend#test:coverage'],
          cwd: repoRoot,
        },
      ];
    case 'related':
      return [
        {command: 'pnpm', args: ['run', 'pretest'], cwd: frontendDir},
        {
          command: 'pnpm',
          args: [
            'exec',
            'vitest',
            'related',
            ...plan.files,
            '--run',
            '--passWithNoTests',
          ],
          cwd: frontendDir,
        },
      ];
    default: {
      const _exhaustive: never = plan;
      return _exhaustive;
    }
  }
}

function runCommand({command, args, cwd}: PlanCommand): number {
  const result = spawnSync(command, args, {
    cwd,
    stdio: 'inherit',
    env: process.env,
  });
  if (result.error) {
    process.stderr.write(
      `[frontend-tests] Failed to run ${command} ${args.join(' ')}: ${result.error.message}\n`,
    );
    return 1;
  }
  return result.status ?? 1;
}

function executePlan(plan: FrontendTestPlan, repoRoot: string): number {
  for (const command of commandsForPlan(plan, repoRoot)) {
    const status = runCommand(command);
    if (status !== 0) {
      return status;
    }
  }
  return 0;
}

export function parseCliArgs(argv: readonly string[]): {
  readonly dryRun: boolean;
  readonly json: boolean;
  readonly baseSha: string | undefined;
} {
  let dryRun = false;
  let json = false;
  let baseSha: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run' || arg === '--plan-only') {
      dryRun = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--base') {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        baseSha = next;
        i++;
      }
    }
  }

  return {dryRun, json, baseSha};
}

function main(): void {
  const {dryRun, json, baseSha} = parseCliArgs(process.argv.slice(2));
  const context = resolveCiRunContext(process.env, baseSha);
  const plan = selectFrontendTestPlan({
    context,
    getChangedFiles: (sha) => getChangedFilesBetween(sha, REPO_ROOT),
    repoRoot: REPO_ROOT,
  });

  writeGithubOutput(plan.mode);

  if (json) {
    process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
  } else {
    process.stdout.write(
      `[frontend-tests] mode=${plan.mode}: ${plan.reason}\n`,
    );
    if (plan.mode === 'related') {
      for (const file of plan.files) {
        process.stdout.write(`  - ${file}\n`);
      }
    }
  }

  if (dryRun) {
    process.exit(0);
  }

  const exitCode = executePlan(plan, REPO_ROOT);
  process.exit(exitCode);
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main();
}
