// @vitest-environment node

import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {checkIftttDiff, resolveDiffRange} from './check-ifttt-diff';

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {cwd, env: GIT_ENV, encoding: 'utf8'});
}

function commitAll(cwd: string, message: string): string {
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '--no-verify', '-m', message);
  return git(cwd, 'rev-parse', 'HEAD').trim();
}

const COUPLED_SOURCE = [
  '// LINT.IfChange',
  'export const CODE = 1;',
  '// LINT.ThenChange("b.ts")',
  '',
].join('\n');

describe('resolveDiffRange', () => {
  it('diffs uncommitted changes against HEAD when BASE_SHA is unset', () => {
    const runGit = vi.fn();
    expect(resolveDiffRange(undefined, runGit)).toEqual({
      args: ['diff', 'HEAD'],
    });
    expect(resolveDiffRange('', runGit)).toEqual({args: ['diff', 'HEAD']});
    expect(runGit).not.toHaveBeenCalled();
  });

  it('diffs from the merge-base with BASE_SHA', () => {
    const runGit = vi.fn(() => 'abc123\n');
    expect(resolveDiffRange('base', runGit)).toEqual({
      args: ['diff', 'abc123', 'HEAD'],
    });
    expect(runGit).toHaveBeenCalledWith(['merge-base', 'HEAD', 'base']);
  });

  it('falls back to HEAD~1 with a warning when the merge-base is missing', () => {
    const runGit = vi.fn(() => {
      throw new Error('fatal: Not a valid object name base');
    });
    const range = resolveDiffRange('base', runGit);
    expect(range.args).toEqual(['diff', 'HEAD~1', 'HEAD']);
    expect(range.warning).toContain('base');
  });
});

describe('checkIftttDiff', () => {
  let root: string;
  let origin: string;
  let baseSha: string;

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    root = mkdtempSync(join(tmpdir(), 'ifttt-diff-'));
    origin = join(root, 'origin');
    execFileSync('git', ['init', '-q', origin]);
    writeFileSync(join(origin, 'a.ts'), COUPLED_SOURCE);
    writeFileSync(join(origin, 'b.ts'), 'export const CODE = 1;\n');
    baseSha = commitAll(origin, 'base');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(root, {recursive: true, force: true});
  });

  it('fails when a coupled block changes without its target', () => {
    writeFileSync(join(origin, 'a.ts'), COUPLED_SOURCE.replace('1', '2'));
    commitAll(origin, 'change a only');
    expect(checkIftttDiff({baseSha, cwd: origin})).toBe(1);
  });

  it('passes when the coupled block and its target change together', () => {
    writeFileSync(join(origin, 'a.ts'), COUPLED_SOURCE.replace('1', '2'));
    writeFileSync(join(origin, 'b.ts'), 'export const CODE = 2;\n');
    commitAll(origin, 'change both');
    expect(checkIftttDiff({baseSha, cwd: origin})).toBe(0);
  });

  it('checks uncommitted changes when BASE_SHA is unset', () => {
    writeFileSync(join(origin, 'a.ts'), COUPLED_SOURCE.replace('1', '2'));
    expect(checkIftttDiff({baseSha: undefined, cwd: origin})).toBe(1);
  });

  // Guards patches/ifttt-lint@0.11.1.patch. Unpatched, a change in one block of a
  // file with several two-way pairs (like shared/constants.ts) triggered all of them.
  it('triggers only the changed pair when a file holds several two-way pairs', () => {
    writeFileSync(
      join(origin, 'versions.ts'),
      [
        '// LINT.IfChange',
        'export const TERMS = 1;',
        '// LINT.ThenChange("terms.html")',
        '// LINT.IfChange',
        'export const PRIVACY = 1;',
        '// LINT.ThenChange("privacy.html")',
        '',
      ].join('\n'),
    );
    for (const page of ['terms', 'privacy']) {
      writeFileSync(
        join(origin, `${page}.html`),
        `<!-- LINT.IfChange -->\n<p>v1</p>\n<!-- LINT.ThenChange("versions.ts") -->\n`,
      );
    }
    const pairsBase = commitAll(origin, 'add pairs');

    writeFileSync(
      join(origin, 'versions.ts'),
      readFileSync(join(origin, 'versions.ts'), 'utf8').replace(
        'PRIVACY = 1',
        'PRIVACY = 2',
      ),
    );
    writeFileSync(
      join(origin, 'privacy.html'),
      readFileSync(join(origin, 'privacy.html'), 'utf8').replace('v1', 'v2'),
    );
    commitAll(origin, 'bump privacy');
    expect(checkIftttDiff({baseSha: pairsBase, cwd: origin})).toBe(0);
  });

  it('fails instead of passing when a depth-1 clone cannot build the diff', () => {
    writeFileSync(join(origin, 'a.ts'), COUPLED_SOURCE.replace('1', '2'));
    writeFileSync(join(origin, 'b.ts'), 'export const CODE = 2;\n');
    commitAll(origin, 'change both');
    const shallow = join(root, 'shallow');
    execFileSync('git', [
      'clone',
      '-q',
      '--depth',
      '1',
      pathToFileURL(origin).href,
      shallow,
    ]);

    expect(checkIftttDiff({baseSha, cwd: shallow})).toBe(1);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('fetch-depth: 0'),
    );
  });
});
