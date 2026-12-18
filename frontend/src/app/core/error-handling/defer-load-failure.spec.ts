import {beforeEach, describe, expect, it, vi} from 'vitest';

const captureSentryMessage = vi.fn().mockResolvedValue(true);
vi.mock('../services/sentry-loader', () => ({captureSentryMessage}));
vi.mock('@/utils/logger', () => ({logger: {warn: vi.fn()}}));

describe('reportDeferLoadFailure', () => {
  beforeEach(() => {
    captureSentryMessage.mockClear();
    vi.resetModules();
  });

  it('sends a warning tagged with the block name', async () => {
    const {reportDeferLoadFailure, DEFER_LOAD_FAILURE_MESSAGE} =
      await import('./defer-load-failure');

    reportDeferLoadFailure('sales-chart');

    expect(captureSentryMessage).toHaveBeenCalledWith(
      DEFER_LOAD_FAILURE_MESSAGE,
      {level: 'warning', tags: {defer_block: 'sales-chart'}},
      expect.anything(),
    );
  });

  it('reports each block once per page load', async () => {
    const {reportDeferLoadFailure} = await import('./defer-load-failure');

    reportDeferLoadFailure('toast');
    reportDeferLoadFailure('toast');
    reportDeferLoadFailure('dev-overlay');

    expect(captureSentryMessage).toHaveBeenCalledTimes(2);
  });
});
