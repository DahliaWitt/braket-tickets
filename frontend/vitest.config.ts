import {configDefaults, defineConfig} from 'vitest/config';
import angular from '@analogjs/vite-plugin-angular';
import {codecovVitePlugin} from '@codecov/vite-plugin';
import path from 'path';
import {createVitestDefine} from './scripts/runtime-config';

const isCi = process.env.CI !== undefined;
const wantsVerboseReporter = process.env.VITEST_VERBOSE === '1';
const wantsJsonReporter = isCi || process.env.VITEST_JSON === '1';

const reporters = isCi
  ? ['default', 'json', 'github-actions']
  : [
      wantsVerboseReporter ? 'verbose' : 'agent',
      ...(wantsJsonReporter ? ['json'] : []),
    ];

// Specs named *.node.spec.ts run in the `node` project: plain Node, no jsdom,
// no src/test-setup.ts, no TestBed. Booting jsdom and that setup file is about
// half of the suite's cumulative time, so pure-logic specs should use this suffix.
// A spec there that touches the DOM or Angular DI fails loudly (ReferenceError
// on `document`/`window`, or Angular's JIT/TestBed init error).
const NODE_SPEC_GLOB = 'src/**/*.node.spec.ts';

const define = createVitestDefine('development', process.env);
const resolve = {
  alias: {
    '@convex': path.resolve(__dirname, '../backend/convex'),
    '@shared': path.resolve(__dirname, '../shared'),
    '@ui': path.resolve(__dirname, './src/app/ui'),
    '@shared-schema': path.resolve(__dirname, '../shared'),
    '@': path.resolve(__dirname, './src/app'),
    convex: path.resolve(__dirname, './node_modules/convex'),
  },
};
const testTimeout = 10_000;
const retry = process.env.CI ? 2 : 0;
// Keep worker teardown reliable while repo validation runs frontend tests,
// Angular typecheck, and backend tests in parallel. Projects that share a
// sequence.groupOrder must share maxWorkers.
const maxWorkers = 4;

export default defineConfig({
  cacheDir: './node_modules/.vite/vitest-frontend',
  define,
  plugins: [
    angular(),
    codecovVitePlugin({
      enableBundleAnalysis: process.env.CODECOV_TOKEN !== undefined,
      bundleName: 'braket-tickets-frontend',
      telemetry: false,
      uploadToken: process.env.CODECOV_TOKEN,
    }),
  ],
  resolve,
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: [path.resolve(__dirname, 'src/test-setup.ts')],
    testTimeout,
    // Use forks pool for process isolation so Angular TestBed state cannot leak between files.
    pool: 'forks',
    maxWorkers,
    reporters,
    retry,
    outputFile: wantsJsonReporter
      ? {
          json: './reports/test-results.json',
        }
      : undefined,
    projects: [
      {
        // Inherits everything above: jsdom, Angular plugin, test-setup.ts.
        extends: true,
        test: {
          name: 'dom',
          exclude: [...configDefaults.exclude, NODE_SPEC_GLOB],
        },
      },
      {
        // extends defaults to true; inheriting would pull in jsdom and the setup
        // file and erase the speedup. The Angular plugin stays: both projects
        // must transform shared source files identically, or v8 coverage merges
        // them as duplicate functions and statements.
        extends: false,
        cacheDir: './node_modules/.vite/vitest-frontend-node',
        plugins: [
          angular({
            tsconfig: path.resolve(__dirname, 'tsconfig.spec.node.json'),
          }),
        ],
        define,
        resolve,
        test: {
          name: 'node',
          include: [NODE_SPEC_GLOB],
          environment: 'node',
          globals: true,
          testTimeout,
          retry,
          pool: 'forks',
          maxWorkers,
        },
      },
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      reportsDirectory: './coverage',
      exclude: [
        'node_modules/',
        'src/test-setup.ts',
        '**/*.spec.ts',
        '**/*.config.ts',
        '**/index.ts',
        '**/*.harness.ts',
        '**/*.stories.ts',
        '**/mock-types.ts',
      ],
      thresholds: {
        lines: 60,
        functions: 50,
        branches: 40,
        statements: 60,
      },
    },
  },
});
