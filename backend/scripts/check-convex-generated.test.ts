// @vitest-environment node

import {describe, expect, it, vi} from 'vitest';

import {
  TRACKED_CONVEX_GENERATED_FILES,
  checkConvexGeneratedFreshness,
} from './check-convex-generated';

describe('checkConvexGeneratedFreshness', () => {
  it('runs Convex codegen and reports a clean generated tree', () => {
    const run = vi
      .fn<(command: string, args: string[]) => string>()
      .mockReturnValue('');
    const readFile = vi
      .fn<(path: string) => string>()
      .mockImplementation(() => 'same-content');

    const result = checkConvexGeneratedFreshness(run, readFile);

    expect(result).toEqual({ok: true, changedFiles: []});
    expect(run).toHaveBeenNthCalledWith(1, 'pnpm', [
      'convex',
      'codegen',
      '--typecheck',
      'disable',
    ]);
    expect(readFile).toHaveBeenCalledTimes(
      TRACKED_CONVEX_GENERATED_FILES.length * 2,
    );
  });

  it('reports generated files that drifted from source', () => {
    const run = vi
      .fn<(command: string, args: string[]) => string>()
      .mockReturnValue('');
    let readPhase = 'before';
    const readFile = vi
      .fn<(path: string) => string>()
      .mockImplementation((path) => {
        if (readPhase === 'before') {
          if (path === 'convex/_generated/api.d.ts') return 'before-api';
          if (path === 'convex/_generated/server.js') return 'before-server-js';
          return 'stable';
        }
        if (path === 'convex/_generated/api.d.ts') return 'after-api';
        if (path === 'convex/_generated/server.js') return 'after-server-js';
        return 'stable';
      });
    run.mockImplementation(() => {
      readPhase = 'after';
      return '';
    });

    const result = checkConvexGeneratedFreshness(run, readFile);

    expect(result).toEqual({
      ok: false,
      changedFiles: [
        'convex/_generated/api.d.ts',
        'convex/_generated/server.js',
      ],
    });
  });
});
