import {TestBed} from '@angular/core/testing';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {AppErrorHandler} from './app-error-handler';
import {GlobalErrorHandler} from './global-error-handler';
import {logger} from '@/utils/logger';
import type * as LoggerModule from '@/utils/logger';

const sentryLoaderMocks = vi.hoisted(() => ({
  handleSentryError: vi.fn(),
  isSentryEnabled: vi.fn(),
}));

vi.mock('../services/sentry-loader', () => sentryLoaderMocks);

vi.mock('@/utils/logger', () => ({
  logger: {
    error: vi.fn(),
  },
}));

describe('AppErrorHandler', () => {
  const globalErrorHandler = {
    handleError: vi.fn(),
  };

  beforeEach(() => {
    sentryLoaderMocks.handleSentryError.mockReset();
    sentryLoaderMocks.isSentryEnabled.mockReset();
    globalErrorHandler.handleError.mockReset();
    TestBed.configureTestingModule({
      providers: [
        AppErrorHandler,
        {provide: GlobalErrorHandler, useValue: globalErrorHandler},
      ],
    });
  });

  it('delegates to the global handler when Sentry is disabled', () => {
    const error = new Error('boom');
    sentryLoaderMocks.isSentryEnabled.mockReturnValue(false);

    TestBed.inject(AppErrorHandler).handleError(error);

    expect(globalErrorHandler.handleError).toHaveBeenCalledWith(error);
    expect(sentryLoaderMocks.handleSentryError).not.toHaveBeenCalled();
  });

  it('does not show the global fallback when Sentry handles the error', async () => {
    const error = new Error('boom');
    sentryLoaderMocks.isSentryEnabled.mockReturnValue(true);
    sentryLoaderMocks.handleSentryError.mockResolvedValue(true);

    TestBed.inject(AppErrorHandler).handleError(error);

    await vi.waitFor(() =>
      expect(sentryLoaderMocks.handleSentryError).toHaveBeenCalledWith(
        error,
        expect.any(Object),
      ),
    );
    expect(globalErrorHandler.handleError).not.toHaveBeenCalled();
  });

  it('falls back to the global handler when lazy Sentry handling fails', async () => {
    const error = new Error('boom');
    sentryLoaderMocks.isSentryEnabled.mockReturnValue(true);
    sentryLoaderMocks.handleSentryError.mockResolvedValue(false);

    TestBed.inject(AppErrorHandler).handleError(error);

    await vi.waitFor(() =>
      expect(globalErrorHandler.handleError).toHaveBeenCalledWith(error),
    );
  });

  it('still reports a cyclic error to Sentry when the real logger handles it', async () => {
    // COMMUNITY-72: logging a cyclic error overflowed the stack inside the
    // sanitizer, so handleSentryError never ran for the original error.
    const actual = await vi.importActual<typeof LoggerModule>('@/utils/logger');
    vi.mocked(logger.error).mockImplementationOnce(actual.logger.error);
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const root: {children: Record<string, unknown>} = {children: {}};
    root.children['primary'] = {segments: ['events'], parent: root};
    const error = Object.assign(new Error('navigation failed'), {
      url: {root},
    });
    sentryLoaderMocks.isSentryEnabled.mockReturnValue(true);
    sentryLoaderMocks.handleSentryError.mockResolvedValue(true);

    expect(() =>
      TestBed.inject(AppErrorHandler).handleError(error),
    ).not.toThrow();

    await vi.waitFor(() =>
      expect(sentryLoaderMocks.handleSentryError).toHaveBeenCalledWith(
        error,
        expect.any(Object),
      ),
    );
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
