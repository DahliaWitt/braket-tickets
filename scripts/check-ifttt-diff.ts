/**
 * Runs ifttt-lint over the current change set and fails if the diff can't be built.
 *
 * The old inline `git diff ... | ifttt-lint -` pipe took its exit code from
 * ifttt-lint alone. When `git diff` failed (for example in a depth-1 CI clone),
 * ifttt-lint read an empty diff and passed, so the gate checked nothing.
 *
 * Diff range:
 * - BASE_SHA set: merge-base(HEAD, BASE_SHA)..HEAD. If the merge-base can't be
 *   found (force push, all-zero `before` SHA), falls back to HEAD~1..HEAD with a
 *   warning.
 * - BASE_SHA unset (local runs): uncommitted changes against HEAD.
 */
import {execFileSync, spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';
import {pathToFileURL} from 'node:url';

// Lockfile diffs on dependency bumps run to several MB; the 1 MiB default would fail them.
const MAX_DIFF_BYTES = 256 * 1024 * 1024;

export type GitRunner = (args: string[]) => string;

export interface DiffRange {
  args: string[];
  warning?: string;
}

export function resolveDiffRange(
  baseSha: string | undefined,
  git: GitRunner,
): DiffRange {
  if (!baseSha) {
    return {args: ['diff', 'HEAD']};
  }
  try {
    const mergeBase = git(['merge-base', 'HEAD', baseSha]).trim();
    return {args: ['diff', mergeBase, 'HEAD']};
  } catch {
    return {
      args: ['diff', 'HEAD~1', 'HEAD'],
      warning: `merge-base(HEAD, ${baseSha}) not found; checking HEAD~1..HEAD only.`,
    };
  }
}

export function iftttLintBin(): string {
  const require = createRequire(import.meta.url);
  const pkgPath = require.resolve('ifttt-lint/package.json');
  const pkg = require(pkgPath) as {bin: Record<string, string>};
  return join(dirname(pkgPath), pkg.bin['ifttt-lint']);
}

export function checkIftttDiff(options: {
  baseSha: string | undefined;
  cwd: string;
}): number {
  const git: GitRunner = (args) =>
    execFileSync('git', args, {
      cwd: options.cwd,
      encoding: 'utf8',
      maxBuffer: MAX_DIFF_BYTES,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

  const range = resolveDiffRange(options.baseSha, git);
  if (range.warning) {
    console.error(`[ifttt-diff] warning: ${range.warning}`);
  }

  let diff: string;
  try {
    diff = git(range.args);
  } catch (error) {
    const stderr =
      error instanceof Error && 'stderr' in error
        ? String((error as {stderr: unknown}).stderr).trim()
        : String(error);
    console.error(
      `[ifttt-diff] \`git ${range.args.join(' ')}\` failed, so the coupling check cannot run.\n` +
        `${stderr}\n` +
        'In CI, check that the job checks out enough history (fetch-depth: 0).',
    );
    return 1;
  }

  const result = spawnSync(process.execPath, [iftttLintBin(), '-'], {
    cwd: options.cwd,
    input: diff,
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  if (result.error) {
    console.error(
      `[ifttt-diff] could not run ifttt-lint: ${result.error.message}`,
    );
    return 1;
  }
  return result.status ?? 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exit(
    checkIftttDiff({baseSha: process.env.BASE_SHA, cwd: process.cwd()}),
  );
}
