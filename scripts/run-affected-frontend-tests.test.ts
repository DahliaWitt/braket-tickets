// @vitest-environment node

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';

import {
  assertSafeGitRef,
  commandsForPlan,
  EXTRA_RELATED_FILES_BY_ASSET,
  extractAngularAssetReferences,
  isGlobalFrontendTestTrigger,
  parseCliArgs,
  REPO_ROOT,
  resolveCiRunContext,
  resolveOwningComponentFiles,
  selectFrontendTestPlan,
  type CiRunContext,
} from './run-affected-frontend-tests';

const PR_DEVELOP_CONTEXT: CiRunContext = {
  eventName: 'pull_request',
  baseRef: 'develop',
  headRef: 'feat/some-ui-change',
  baseSha: 'abc1234567890',
};

const tempDirs: string[] = [];

function makeTempRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frontend-selector-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, {recursive: true, force: true});
    }
  }
});

describe('selectFrontendTestPlan', () => {
  describe('event, target branch, and merge queue rules', () => {
    it('runs full suite on push events', () => {
      const plan = selectFrontendTestPlan({
        context: {
          eventName: 'push',
          baseRef: undefined,
          headRef: undefined,
          baseSha: undefined,
        },
        getChangedFiles: () => ['docs/readme.md'],
      });

      expect(plan.mode).toBe('full');
    });

    it('runs full suite when event name is missing', () => {
      const plan = selectFrontendTestPlan({
        context: {
          eventName: undefined,
          baseRef: 'develop',
          headRef: 'feat/x',
          baseSha: 'abc1234',
        },
        getChangedFiles: () => ['docs/readme.md'],
      });

      expect(plan.mode).toBe('full');
    });

    it('runs full suite on pull requests targeting main or any non-develop base', () => {
      const mainPlan = selectFrontendTestPlan({
        context: {
          ...PR_DEVELOP_CONTEXT,
          baseRef: 'main',
        },
        getChangedFiles: () => ['frontend/src/app/utils/logger.ts'],
      });
      const unsetBasePlan = selectFrontendTestPlan({
        context: {
          ...PR_DEVELOP_CONTEXT,
          baseRef: undefined,
        },
        getChangedFiles: () => ['frontend/src/app/utils/logger.ts'],
      });

      expect(mainPlan.mode).toBe('full');
      expect(unsetBasePlan.mode).toBe('full');
    });

    it('runs full suite on Mergify merge-queue PRs', () => {
      const plan = selectFrontendTestPlan({
        context: {
          ...PR_DEVELOP_CONTEXT,
          headRef: 'mergify/merge-queue/develop/pr-420-deadbeef',
        },
        getChangedFiles: () => ['frontend/src/app/utils/logger.ts'],
      });

      expect(plan.mode).toBe('full');
    });

    it('fails closed to full suite when BASE_SHA is missing on a PR', () => {
      const plan = selectFrontendTestPlan({
        context: {
          ...PR_DEVELOP_CONTEXT,
          baseSha: undefined,
        },
        getChangedFiles: () => ['docs/readme.md'],
      });

      expect(plan.mode).toBe('full');
      expect(plan.reason).toContain('BASE_SHA');
    });

    it('fails closed to full suite when git diff throws', () => {
      const plan = selectFrontendTestPlan({
        context: PR_DEVELOP_CONTEXT,
        getChangedFiles: () => {
          throw new Error('fatal: bad revision');
        },
      });

      expect(plan.mode).toBe('full');
      expect(plan.reason).toContain('bad revision');
    });
  });

  describe('global high-blast-radius triggers', () => {
    it.each([
      '.nvmrc',
      '.github/actions/setup-node-pnpm/action.yml',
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
      'frontend/tsconfig.json',
      'frontend/tsconfig.app.json',
      'frontend/tsconfig.spec.json',
      'frontend/scripts/runtime-config.ts',
      'shared/constants.ts',
      'backend/convex/_generated/api.d.ts',
      '.github/workflows/ci.yml',
      'scripts/run-affected-frontend-tests.ts',
      'scripts/lib/ci-tier.ts',
      'scripts/with-env.ts',
    ])('forces full suite when %s changes', (triggerFile) => {
      expect(isGlobalFrontendTestTrigger(triggerFile)).toBe(true);

      const plan = selectFrontendTestPlan({
        context: PR_DEVELOP_CONTEXT,
        getChangedFiles: () => [
          'frontend/src/app/utils/logger.ts',
          triggerFile,
        ],
      });

      expect(plan.mode).toBe('full');
      expect(plan.reason).toContain(triggerFile);
    });
  });

  describe('skip mode', () => {
    it('skips when diff has no changed files', () => {
      const plan = selectFrontendTestPlan({
        context: PR_DEVELOP_CONTEXT,
        getChangedFiles: () => [],
      });

      expect(plan.mode).toBe('skip');
    });

    it('skips for docs-only and backend-only changes without _generated/', () => {
      const plan = selectFrontendTestPlan({
        context: PR_DEVELOP_CONTEXT,
        getChangedFiles: () => [
          'docs/runbooks/deployment-ci.md',
          'README.md',
          'backend/convex/events/management.ts',
          'backend/convex/events/management.test.ts',
          'ops/log-forwarder/index.ts',
        ],
      });

      expect(plan.mode).toBe('skip');
    });

    it('skips for non-unit-test frontend files (e2e, storybook config, mdx stories)', () => {
      const plan = selectFrontendTestPlan({
        context: PR_DEVELOP_CONTEXT,
        getChangedFiles: () => [
          'frontend/e2e/auth/registration-flow.e2e-spec.ts',
          'frontend/.storybook/main.ts',
          'frontend/src/stories/typography.mdx',
          'frontend/AGENTS.md',
        ],
      });

      expect(plan.mode).toBe('skip');
    });
  });

  describe('related mode and asset mapping', () => {
    it('selects changed .ts, .spec.ts, and .harness.ts files relative to frontend/', () => {
      const plan = selectFrontendTestPlan({
        context: PR_DEVELOP_CONTEXT,
        getChangedFiles: () => [
          'docs/runbooks/deployment-ci.md',
          'frontend/src/app/utils/logger.ts',
          'frontend/src/app/features/admin/pages/event-management/event-management.spec.ts',
          'frontend/src/app/features/admin/pages/event-management/event-management.harness.ts',
        ],
      });

      expect(plan).toEqual({
        mode: 'related',
        reason: 'Running related Vitest specs for 3 frontend files.',
        files: [
          'src/app/features/admin/pages/event-management/event-management.harness.ts',
          'src/app/features/admin/pages/event-management/event-management.spec.ts',
          'src/app/utils/logger.ts',
        ],
      });
    });

    it('maps external .html/.css/.scss files to owning component .ts and deduplicates', () => {
      const plan = selectFrontendTestPlan({
        context: PR_DEVELOP_CONTEXT,
        getChangedFiles: () => [
          'frontend/src/app/features/admin/pages/event-management/event-management.html',
          'frontend/src/app/features/admin/pages/event-management/event-management.css',
          'frontend/src/app/features/admin/pages/event-management/event-management.ts',
        ],
        resolveAssetOwners: () => [
          'src/app/features/admin/pages/event-management/event-management.ts',
        ],
      });

      expect(plan).toEqual({
        mode: 'related',
        reason: 'Running related Vitest specs for 1 frontend file.',
        files: [
          'src/app/features/admin/pages/event-management/event-management.ts',
        ],
      });
    });

    it('includes legal-version-sync.spec.ts when legal templates change', () => {
      const plan = selectFrontendTestPlan({
        context: PR_DEVELOP_CONTEXT,
        getChangedFiles: () => [
          'frontend/src/app/features/legal/pages/terms-of-service/terms-of-service.html',
        ],
        repoRoot: REPO_ROOT,
      });

      expect(plan.mode).toBe('related');
      if (plan.mode === 'related') {
        expect(plan.files).toEqual([
          'src/app/features/legal/legal-version-sync.spec.ts',
          'src/app/features/legal/pages/terms-of-service/terms-of-service.ts',
        ]);
      }
    });

    it('fails closed to full suite when an .html/.css/.scss file has no owning component .ts', () => {
      const plan = selectFrontendTestPlan({
        context: PR_DEVELOP_CONTEXT,
        getChangedFiles: () => ['frontend/src/styles.css'],
        resolveAssetOwners: () => [],
      });

      expect(plan.mode).toBe('full');
      expect(plan.reason).toContain('frontend/src/styles.css');
    });

    it('selects frontend/functions and non-spec frontend/e2e .ts files for related runs', () => {
      const plan = selectFrontendTestPlan({
        context: PR_DEVELOP_CONTEXT,
        getChangedFiles: () => [
          'frontend/e2e/audit/audit-checks.ts',
          'frontend/e2e/auth/registration-flow.e2e-spec.ts',
          'frontend/functions/asset-miss.ts',
          'frontend/functions/monitor/proxy.ts',
        ],
      });

      expect(plan).toEqual({
        mode: 'related',
        reason: 'Running related Vitest specs for 3 frontend files.',
        files: [
          'e2e/audit/audit-checks.ts',
          'functions/asset-miss.ts',
          'functions/monitor/proxy.ts',
        ],
      });
    });

    it('fails closed to full suite for unrecognized file extensions under frontend/src/', () => {
      const plan = selectFrontendTestPlan({
        context: PR_DEVELOP_CONTEXT,
        getChangedFiles: () => ['frontend/src/app/fixtures/sample.json'],
      });

      expect(plan.mode).toBe('full');
      expect(plan.reason).toContain('frontend/src/app/fixtures/sample.json');
    });
  });
});

describe('extractAngularAssetReferences', () => {
  it('extracts templateUrl, styleUrl, and multiline styleUrls while ignoring comments', () => {
    const source = `
      // templateUrl: './ignored-line.html'
      /* styleUrl: './ignored-block.css' */
      const docsUrl = 'https://example.com/path';
      @Component({
        selector: 'app-demo',
        templateUrl: './demo.component.html',
        styleUrl: "./demo.component.css",
        styleUrls: [
          './extra-one.scss',
          // './commented-out.css',
          \`./extra-two.css\`,
        ],
      })
      export class DemoComponent {}
    `;

    expect(extractAngularAssetReferences(source)).toEqual([
      './demo.component.html',
      './demo.component.css',
      './extra-one.scss',
      './extra-two.css',
    ]);
  });
});

describe('resolveOwningComponentFiles', () => {
  it('resolves real repository component templates and styles', () => {
    expect(
      resolveOwningComponentFiles(
        'frontend/src/app/features/admin/pages/event-management/event-management.html',
        REPO_ROOT,
      ),
    ).toEqual([
      'src/app/features/admin/pages/event-management/event-management.ts',
    ]);

    expect(
      resolveOwningComponentFiles(
        'frontend/src/app/features/admin/pages/event-management/event-management.css',
        REPO_ROOT,
      ),
    ).toEqual([
      'src/app/features/admin/pages/event-management/event-management.ts',
    ]);

    expect(
      resolveOwningComponentFiles(
        'frontend/src/app/features/auth/pages/login/login.component.html',
        REPO_ROOT,
      ),
    ).toEqual(['src/app/features/auth/pages/login/login.component.ts']);
  });

  it('returns empty for global or unreferenced assets in the real repo', () => {
    expect(
      resolveOwningComponentFiles('frontend/src/index.html', REPO_ROOT),
    ).toEqual([]);
    expect(
      resolveOwningComponentFiles('frontend/src/styles.css', REPO_ROOT),
    ).toEqual([]);
    expect(
      resolveOwningComponentFiles('frontend/src/app/app.html', REPO_ROOT),
    ).toEqual([]);
  });

  it('resolves non-matching basenames and shared stylesheets across multiple components', () => {
    const repo = makeTempRepo();
    const compDir = path.join(repo, 'frontend/src/app/widgets');
    fs.mkdirSync(compDir, {recursive: true});

    fs.writeFileSync(path.join(compDir, 'custom-view.html'), '<p>hi</p>');
    fs.writeFileSync(path.join(compDir, 'shared.scss'), '.x { color: red; }');
    fs.writeFileSync(
      path.join(compDir, 'widget-a.component.ts'),
      `@Component({ templateUrl: 'custom-view.html', styleUrls: ['./shared.scss'] }) export class A {}`,
    );
    fs.writeFileSync(
      path.join(compDir, 'widget-b.component.ts'),
      `@Component({ styleUrl: './shared.scss' }) export class B {}`,
    );
    fs.writeFileSync(
      path.join(compDir, 'widget-a.component.spec.ts'),
      `// templateUrl: './custom-view.html'`,
    );

    expect(
      resolveOwningComponentFiles(
        'frontend/src/app/widgets/custom-view.html',
        repo,
      ),
    ).toEqual(['src/app/widgets/widget-a.component.ts']);

    expect(
      resolveOwningComponentFiles('frontend/src/app/widgets/shared.scss', repo),
    ).toEqual([
      'src/app/widgets/widget-a.component.ts',
      'src/app/widgets/widget-b.component.ts',
    ]);
  });

  it('returns empty when the asset directory no longer exists', () => {
    const repo = makeTempRepo();
    expect(
      resolveOwningComponentFiles(
        'frontend/src/app/deleted-dir/foo.component.html',
        repo,
      ),
    ).toEqual([]);
  });
});

describe('assertSafeGitRef', () => {
  it('accepts commit SHAs and branch refs', () => {
    expect(assertSafeGitRef('48bf725d')).toBe('48bf725d');
    expect(assertSafeGitRef('origin/develop')).toBe('origin/develop');
  });

  it('rejects option flags, range operators, whitespace, and control chars', () => {
    expect(() => assertSafeGitRef('--exec=sh')).toThrow();
    expect(() => assertSafeGitRef('a..b')).toThrow();
    expect(() => assertSafeGitRef('abc def')).toThrow();
    expect(() => assertSafeGitRef('abc\ndef')).toThrow();
    expect(() => assertSafeGitRef('')).toThrow();
  });
});

describe('resolveCiRunContext', () => {
  it('prefers explicit baseSha, then BASE_SHA env, then GITHUB_EVENT_PATH', () => {
    const dir = makeTempRepo();
    const eventPath = path.join(dir, 'event.json');
    fs.writeFileSync(
      eventPath,
      JSON.stringify({pull_request: {base: {sha: 'from-event-json'}}}),
    );

    expect(
      resolveCiRunContext(
        {
          GITHUB_EVENT_NAME: 'pull_request',
          GITHUB_BASE_REF: 'develop',
          GITHUB_HEAD_REF: 'feat/test',
          BASE_SHA: 'from-env',
          GITHUB_EVENT_PATH: eventPath,
        },
        'from-cli',
      ),
    ).toEqual({
      eventName: 'pull_request',
      baseRef: 'develop',
      headRef: 'feat/test',
      baseSha: 'from-cli',
    });

    expect(
      resolveCiRunContext({
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_BASE_REF: 'develop',
        GITHUB_HEAD_REF: 'feat/test',
        BASE_SHA: 'from-env',
        GITHUB_EVENT_PATH: eventPath,
      }).baseSha,
    ).toBe('from-env');

    expect(
      resolveCiRunContext({
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_BASE_REF: 'develop',
        GITHUB_HEAD_REF: 'feat/test',
        GITHUB_EVENT_PATH: eventPath,
      }).baseSha,
    ).toBe('from-event-json');
  });
});

describe('parseCliArgs', () => {
  it('does not swallow another flag as the value of --base', () => {
    expect(parseCliArgs(['--base', '--json', '--dry-run'])).toEqual({
      dryRun: true,
      json: true,
      baseSha: undefined,
    });

    expect(parseCliArgs(['--base', 'origin/develop', '--json'])).toEqual({
      dryRun: false,
      json: true,
      baseSha: 'origin/develop',
    });
  });
});

function collectFilesRecursively(
  dir: string,
  predicate: (filePath: string) => boolean,
): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursively(fullPath, predicate));
    } else if (entry.isFile() && predicate(fullPath)) {
      results.push(fullPath);
    }
  }
  return results;
}

describe('commandsForPlan', () => {
  const repoRoot = '/repo';

  it('runs nothing in skip mode', () => {
    expect(
      commandsForPlan({mode: 'skip', reason: 'docs only'}, repoRoot),
    ).toEqual([]);
  });

  it('runs the cached coverage task in full mode', () => {
    expect(
      commandsForPlan({mode: 'full', reason: 'merge queue'}, repoRoot),
    ).toEqual([
      {
        command: path.join(repoRoot, 'scripts', 'validate.sh'),
        args: ['run', 'frontend#test:coverage'],
        cwd: repoRoot,
      },
    ]);
  });

  it('runs pretest and then vitest related in related mode', () => {
    const frontendDir = path.join(repoRoot, 'frontend');
    expect(
      commandsForPlan(
        {
          mode: 'related',
          reason: 'scoped change',
          files: ['src/app/a.ts', 'src/app/b.ts'],
        },
        repoRoot,
      ),
    ).toEqual([
      {command: 'pnpm', args: ['run', 'pretest'], cwd: frontendDir},
      {
        command: 'pnpm',
        args: [
          'exec',
          'vitest',
          'related',
          'src/app/a.ts',
          'src/app/b.ts',
          '--run',
          '--passWithNoTests',
        ],
        cwd: frontendDir,
      },
    ]);
  });
});

describe('repository drift guards', () => {
  it('tracks every frontend spec that reads files from disk via fs', () => {
    const frontendSrcRoot = path.join(REPO_ROOT, 'frontend', 'src');
    const frontendRoot = path.join(REPO_ROOT, 'frontend');
    const mappedSpecs = new Set(
      Object.values(EXTRA_RELATED_FILES_BY_ASSET).flat(),
    );
    const fsPattern =
      /\b(?:node:fs|readFileSync|readdirSync)\b|from\s+['"]fs['"]/;

    const specs = collectFilesRecursively(frontendSrcRoot, (file) =>
      file.endsWith('.spec.ts'),
    );
    const unmappedFsSpecs: string[] = [];

    for (const specAbsPath of specs) {
      const content = fs.readFileSync(specAbsPath, 'utf8');
      if (!fsPattern.test(content)) continue;
      const relSpec = path
        .relative(frontendRoot, specAbsPath)
        .replace(/\\/g, '/');
      if (!mappedSpecs.has(relSpec)) {
        unmappedFsSpecs.push(relSpec);
      }
    }

    expect(unmappedFsSpecs).toEqual([]);
  });

  it('covers every out-of-src and @convex import used by frontend/src files', () => {
    const frontendSrcRoot = path.join(REPO_ROOT, 'frontend', 'src');
    const tsFiles = collectFilesRecursively(frontendSrcRoot, (file) =>
      file.endsWith('.ts'),
    );
    const importPattern = /(?:from\s+|import\s*\(\s*)(['"])([^'"]+)\1/g;

    const uncoveredTargets: string[] = [];

    for (const tsAbsPath of tsFiles) {
      const content = fs.readFileSync(tsAbsPath, 'utf8');
      for (const match of content.matchAll(importPattern)) {
        const specifier = match[2];
        if (!specifier) continue;

        if (
          specifier.startsWith('@convex/') &&
          !specifier.startsWith('@convex/_generated/')
        ) {
          uncoveredTargets.push(
            `${path.relative(REPO_ROOT, tsAbsPath)} -> ${specifier}`,
          );
          continue;
        }

        if (!specifier.startsWith('.')) continue;

        const resolvedBase = path.resolve(path.dirname(tsAbsPath), specifier);
        const candidates = [
          resolvedBase,
          `${resolvedBase}.ts`,
          path.join(resolvedBase, 'index.ts'),
        ];
        const existingTarget = candidates.find(
          (candidate) =>
            fs.existsSync(candidate) && fs.statSync(candidate).isFile(),
        );
        if (!existingTarget) continue;

        const relTarget = path
          .relative(REPO_ROOT, existingTarget)
          .replace(/\\/g, '/');
        if (relTarget.startsWith('frontend/src/')) continue;

        const plan = selectFrontendTestPlan({
          context: PR_DEVELOP_CONTEXT,
          getChangedFiles: () => [relTarget],
          repoRoot: REPO_ROOT,
        });
        if (plan.mode === 'skip') {
          uncoveredTargets.push(
            `${path.relative(REPO_ROOT, tsAbsPath)} -> ${relTarget}`,
          );
        }
      }
    }

    expect(uncoveredTargets).toEqual([]);
  });
});
