import {spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {setImmediate as yieldToEventLoop} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

import {afterEach, beforeEach, describe, expect, it} from 'vitest';

import {mirrorDirectory, writeFileIfChanged} from './mirror-directory';

const helperPath = fileURLToPath(
  new URL('./mirror-directory.ts', import.meta.url),
);
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

let tmp: string;
let src: string;
let dest: string;

function write(file: string, contents: string): void {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, contents);
}

function listFiles(dir: string): string[] {
  return (fs.readdirSync(dir, {recursive: true}) as string[])
    .filter((rel) => fs.statSync(path.join(dir, rel)).isFile())
    .sort();
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirror-directory-'));
  src = path.join(tmp, 'src');
  dest = path.join(tmp, 'dest');
});

afterEach(() => {
  fs.rmSync(tmp, {recursive: true, force: true});
});

describe('mirrorDirectory', () => {
  it('copies included files, dot directories and transformed contents', () => {
    write(path.join(src, 'a.txt'), 'a');
    write(path.join(src, '.well-known', 'security.txt'), 'contact');
    write(path.join(src, 'docs', 'skip.md'), 'skipped');
    write(path.join(src, 'notes', 'n.md'), 'see ./assets/x.png');

    mirrorDirectory(src, dest, {
      include: (rel) => rel !== 'docs',
      transform: (rel, contents) =>
        rel.endsWith('.md')
          ? Buffer.from(contents.toString().toUpperCase())
          : contents,
    });

    expect(listFiles(dest)).toEqual([
      path.join('.well-known', 'security.txt'),
      'a.txt',
      path.join('notes', 'n.md'),
    ]);
    expect(fs.readFileSync(path.join(dest, 'notes', 'n.md'), 'utf-8')).toBe(
      'SEE ./ASSETS/X.PNG',
    );
  });

  it('removes stale entries but keeps other writers in-flight temp files', () => {
    write(path.join(src, 'keep.txt'), 'keep');
    write(path.join(dest, 'keep.txt'), 'old');
    write(path.join(dest, 'stale.txt'), 'stale');
    write(path.join(dest, 'gone', 'deep.txt'), 'stale');
    const inFlight = path.join(dest, '.keep.txt.123-abc.mirror-tmp');
    write(inFlight, 'another process is writing this');

    mirrorDirectory(src, dest);

    expect(fs.readFileSync(path.join(dest, 'keep.txt'), 'utf-8')).toBe('keep');
    expect(fs.existsSync(path.join(dest, 'stale.txt'))).toBe(false);
    expect(fs.existsSync(path.join(dest, 'gone'))).toBe(false);
    expect(fs.existsSync(inFlight)).toBe(true);
  });

  it('writes nothing when the destination is already current', () => {
    write(path.join(src, 'a.txt'), 'a');
    mirrorDirectory(src, dest);
    const before = fs.statSync(path.join(dest, 'a.txt'));

    mirrorDirectory(src, dest);

    const after = fs.statSync(path.join(dest, 'a.txt'));
    expect(after.ino).toBe(before.ino);
    expect(after.mtimeMs).toBe(before.mtimeMs);
  });

  // Regression test for the race where every typecheck, build and test run
  // deleted and recopied frontend/.generated-public: concurrent mirrors must
  // never leave a reader looking at a missing or partial file.
  it('keeps every file readable while several processes mirror at once', async () => {
    const expected = new Map<string, string>();
    for (let i = 0; i < 150; i += 1) {
      const rel = path.join(`dir${i % 10}`, `file${i}.txt`);
      const contents = `file ${i} `.repeat(200);
      expected.set(rel, contents);
      write(path.join(src, rel), contents);
    }
    mirrorDirectory(src, dest);
    // Changed and stale files force real writes and deletes during the run.
    write(path.join(dest, 'dir0', 'file0.txt'), 'outdated');
    write(path.join(dest, 'stale', 'old.txt'), 'stale');

    const childScript = path.join(tmp, 'child.ts');
    fs.writeFileSync(
      childScript,
      `import {mirrorDirectory} from ${JSON.stringify(helperPath)};
for (let i = 0; i < 25; i += 1) {
  mirrorDirectory(${JSON.stringify(src)}, ${JSON.stringify(dest)});
}
`,
    );
    const children = Array.from({length: 4}, () => {
      const child = spawn(process.execPath, ['--import', 'tsx', childScript], {
        cwd: repoRoot,
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      let stderr = '';
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      return new Promise<{code: number | null; stderr: string}>((resolve) => {
        child.on('close', (code) => resolve({code, stderr}));
      });
    });

    let running = true;
    const done = Promise.all(children).finally(() => {
      running = false;
    });
    const problems = new Set<string>();
    let passes = 0;
    while (running) {
      for (const [rel, contents] of expected) {
        // dir0/file0.txt starts outdated on purpose; any other mismatch is
        // a reader seeing a missing or half-written file.
        if (rel === path.join('dir0', 'file0.txt')) continue;
        try {
          if (fs.readFileSync(path.join(dest, rel), 'utf-8') !== contents) {
            problems.add(`partial: ${rel}`);
          }
        } catch {
          problems.add(`missing: ${rel}`);
        }
      }
      passes += 1;
      await yieldToEventLoop();
    }

    const results = await done;
    expect(results).toEqual(results.map(() => ({code: 0, stderr: ''})));
    expect(passes).toBeGreaterThan(1);
    expect([...problems]).toEqual([]);
    expect(listFiles(dest)).toEqual([...expected.keys()].sort());
    for (const [rel, contents] of expected) {
      expect(fs.readFileSync(path.join(dest, rel), 'utf-8')).toBe(contents);
    }
  }, 30_000);
});

describe('writeFileIfChanged', () => {
  it('reports whether it wrote and leaves no temp files behind', () => {
    const file = path.join(tmp, 'nested', 'out.json');

    expect(writeFileIfChanged(file, '{}')).toBe(true);
    expect(writeFileIfChanged(file, '{}')).toBe(false);
    expect(writeFileIfChanged(file, '{"a":1}')).toBe(true);

    expect(fs.readFileSync(file, 'utf-8')).toBe('{"a":1}');
    expect(fs.readdirSync(path.dirname(file))).toEqual(['out.json']);
  });
});
