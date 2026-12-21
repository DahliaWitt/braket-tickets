import {describe, expect, it} from 'vitest';

import {e2eTierPlaywrightArgs} from './ci-tier';

describe('e2eTierPlaywrightArgs', () => {
  it('runs the whole suite when no pattern is set', () => {
    expect(e2eTierPlaywrightArgs(undefined, true)).toEqual([]);
    expect(e2eTierPlaywrightArgs('', true)).toEqual([]);
    expect(e2eTierPlaywrightArgs('', true, '')).toEqual([]);
  });

  it.each(['1/2', '2/2'])(
    'runs full-suite shard %s across projects',
    (shard) => {
      expect(e2eTierPlaywrightArgs('', true, shard)).toEqual([
        `--shard=${shard}`,
      ]);
    },
  );

  it('rejects a shard that would split a filtered run', () => {
    expect(() => e2eTierPlaywrightArgs('@smoke', true, '1/2')).toThrow(
      /E2E_GREP/,
    );
  });

  it('narrows a CI PR-tier run to Chromium and Mobile Chrome', () => {
    expect(
      e2eTierPlaywrightArgs(
        '@smoke|payments/purchase-flow\\.e2e-spec\\.ts',
        true,
      ),
    ).toEqual([
      '--project=chromium',
      '--project=Mobile Chrome',
      '--grep',
      '@smoke|payments/purchase-flow\\.e2e-spec\\.ts',
    ]);
  });

  it('leaves out Mobile Chrome when the local config only defines Chromium', () => {
    expect(e2eTierPlaywrightArgs('@smoke', false)).toEqual([
      '--project=chromium',
      '--grep',
      '@smoke',
    ]);
  });
});
