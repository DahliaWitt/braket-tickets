import {beforeEach, describe, expect, it, vi} from 'vitest';

const captureSentryMessage = vi.fn().mockResolvedValue(true);
vi.mock('../services/sentry-loader', () => ({captureSentryMessage}));
vi.mock('@/utils/logger', () => ({logger: {warn: vi.fn()}}));

describe('reportDeferLoadFailure', () => {
  beforeEach(() => {
    captureSentryMessage.mockClear();
    vi.resetModules();
  });

  it('reports each block once per page load', async () => {
    const {reportDeferLoadFailure} = await import('./defer-load-failure');

    reportDeferLoadFailure('toast');
    reportDeferLoadFailure('toast');
    reportDeferLoadFailure('dev-overlay');

    expect(captureSentryMessage).toHaveBeenCalledTimes(2);
  });
});
