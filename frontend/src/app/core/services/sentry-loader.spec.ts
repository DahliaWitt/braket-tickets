import {Injector} from '@angular/core';
import {Router} from '@angular/router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const addIntegrationMock = vi.fn();
const browserTracingIntegrationMock = vi.fn(() => ({name: 'browserTracing'}));
const captureExceptionMock = vi.fn();
const captureMessageMock = vi.fn();
const createErrorHandlerMock = vi.fn();
const createFeedbackFormMock = vi.fn();
const handleErrorMock = vi.fn();
const initMock = vi.fn<(options: Record<string, unknown>) => void>();
const lazyLoadIntegrationMock = vi.fn();
const getFeedbackMock = vi.fn();
const traceServiceConstructorMock = vi.fn();
class TraceServiceMock {
  constructor(router: Router) {
    traceServiceConstructorMock(router);
  }
}
let runtimeConfig = {
  enableSentry: true,
  sentryDsn: 'https://examplePublicKey@o0.ingest.us.sentry.io/0',
  enableSentryReplay: true,
  sentryEnvironment: 'test',
  sentryReplaySessionSampleRate: 0.1,
  sentryReplayOnErrorSampleRate: 1,
};

vi.mock('@sentry/angular', () => ({
  addIntegration: addIntegrationMock,
  browserTracingIntegration: browserTracingIntegrationMock,
  captureException: captureExceptionMock,
  captureMessage: captureMessageMock,
  createErrorHandler: createErrorHandlerMock,
  getFeedback: getFeedbackMock,
  init: initMock,
  lazyLoadIntegration: lazyLoadIntegrationMock,
  TraceService: TraceServiceMock,
}));

describe('sentry-loader', () => {
  beforeEach(() => {
    addIntegrationMock.mockReset();
    browserTracingIntegrationMock.mockClear();
    captureExceptionMock.mockReset();
    captureMessageMock.mockReset();
    createFeedbackFormMock.mockReset();
    createErrorHandlerMock.mockReset();
    createErrorHandlerMock.mockReturnValue({
      handleError: handleErrorMock,
    });
    handleErrorMock.mockReset();
    initMock.mockReset();
    lazyLoadIntegrationMock.mockReset();
    getFeedbackMock.mockReset();
    traceServiceConstructorMock.mockReset();
    runtimeConfig = {
      enableSentry: true,
      sentryDsn: 'https://examplePublicKey@o0.ingest.us.sentry.io/0',
      enableSentryReplay: true,
      sentryEnvironment: 'test',
      sentryReplaySessionSampleRate: 0.1,
      sentryReplayOnErrorSampleRate: 1,
    };
    (window as unknown as Record<string, unknown>).requestIdleCallback =
      undefined;
    delete (window as unknown as Record<string, unknown>).requestIdleCallback;
    vi.resetModules();
  });

  it('skips loading optional integrations when Sentry is disabled', async () => {
    runtimeConfig = {
      ...runtimeConfig,
      enableSentry: false,
      sentryDsn: '',
    };

    const {ensureSentryReplay} = await import('./sentry-loader');

    await expect(ensureSentryReplay(runtimeConfig)).resolves.toBeUndefined();
    expect(initMock).not.toHaveBeenCalled();
    expect(lazyLoadIntegrationMock).not.toHaveBeenCalled();
    expect(addIntegrationMock).not.toHaveBeenCalled();
  });

  it('initializes Sentry lazily when enabled', async () => {
    const {initializeSentry} = await import('./sentry-loader');

    await expect(initializeSentry(runtimeConfig)).resolves.toBeTruthy();

    expect(initMock).toHaveBeenCalledWith(
      expect.objectContaining({
        dsn: runtimeConfig.sentryDsn,
        environment: 'test',
        tunnel: '/monitor',
        tracesSampleRate: 0.1,
        dataCollection: {
          userInfo: false,
          cookies: false,
          httpHeaders: false,
          httpBodies: [],
          urlQueryParams: {
            deny: [
              'ott',
              'code',
              'state',
              'email',
              'forwarded',
              '-ip',
              'remote-',
              'via',
              '-user',
            ],
          },
          graphQL: {document: false, variables: false},
          genAI: {inputs: false, outputs: false},
          mcp: {inputs: false, outputs: false},
          databaseQueryData: false,
          queues: false,
        },
      }),
    );
    const firstInitCall = initMock.mock.calls[0];
    expect(firstInitCall?.[0]).not.toHaveProperty('sendDefaultPii');
    expect(browserTracingIntegrationMock).toHaveBeenCalledOnce();
  });

  it('propagates trace headers to Convex API hosts only', async () => {
    const {initializeSentry} = await import('./sentry-loader');
    await initializeSentry(runtimeConfig);

    const targets = initMock.mock.calls[0]?.[0]['tracePropagationTargets'];
    expect(Array.isArray(targets)).toBe(true);
    const propagates = (url: string): boolean =>
      (targets as RegExp[]).some((target) => target.test(url));

    expect(propagates('https://modest-impala-722.convex.cloud/api')).toBe(true);
    expect(propagates('https://data.community.braket.gay/api')).toBe(true);
    expect(propagates('https://data.dev.community.braket.gay/api')).toBe(true);
    expect(propagates('https://api.community.braket.gay/api/auth')).toBe(false);
    expect(propagates('https://api.dev.community.braket.gay/api/auth')).toBe(
      false,
    );
    expect(propagates('https://data.community.braket.gay.evil.com/')).toBe(
      false,
    );
    expect(propagates('https://datadcommunity.braket.gay/')).toBe(false);
  });

  it('passes the injected-script error list to Sentry.init', async () => {
    const {initializeSentry} = await import('./sentry-loader');
    const {INJECTED_SCRIPT_ERRORS} = await import('./sentry-ignore-errors');

    await initializeSentry(runtimeConfig);

    expect(initMock).toHaveBeenCalledWith(
      expect.objectContaining({ignoreErrors: [...INJECTED_SCRIPT_ERRORS]}),
    );
  });

  it('tags events with the deployed release when one is configured', async () => {
    const {initializeSentry} = await import('./sentry-loader');

    await initializeSentry({
      ...runtimeConfig,
      sentryRelease: '0123456789abcdef0123456789abcdef01234567',
    });

    expect(initMock).toHaveBeenCalledWith(
      expect.objectContaining({
        release: '0123456789abcdef0123456789abcdef01234567',
      }),
    );
  });

  it('leaves the release unset when none is configured', async () => {
    const {initializeSentry} = await import('./sentry-loader');

    await initializeSentry(runtimeConfig);

    expect(initMock.mock.calls[0]?.[0]?.['release']).toBeUndefined();
  });

  it('starts Angular route tracing through TraceService injection', async () => {
    const {initializeSentryAngularTracing} = await import('./sentry-loader');
    const router = {};
    const injector = Injector.create({
      providers: [{provide: Router, useValue: router}],
    });

    await expect(
      initializeSentryAngularTracing(runtimeConfig, injector),
    ).resolves.toBeUndefined();

    expect(initMock).toHaveBeenCalledOnce();
    expect(traceServiceConstructorMock).toHaveBeenCalledWith(router);
  });

  it('lazy-loads replay when requested', async () => {
    const replayIntegrationFactory = vi.fn(() => ({name: 'replay'}));
    lazyLoadIntegrationMock.mockResolvedValue(replayIntegrationFactory);

    const {ensureSentryReplay} = await import('./sentry-loader');

    await expect(ensureSentryReplay(runtimeConfig)).resolves.toBeUndefined();
    expect(initMock).toHaveBeenCalledOnce();
    expect(lazyLoadIntegrationMock).toHaveBeenCalledWith('replayIntegration');
    expect(replayIntegrationFactory).toHaveBeenCalledWith({
      maskAllText: true,
      maskAllInputs: true,
      blockAllMedia: true,
    });
    expect(addIntegrationMock).toHaveBeenCalledOnce();
  });

  it('lazy-loads Sentry feedback and opens the provided form', async () => {
    const removeFromDom = vi.fn();
    const appendToDom = vi.fn();
    const open = vi.fn();
    const feedback = {
      createForm: createFeedbackFormMock.mockResolvedValue({
        appendToDom,
        open,
        removeFromDom,
      }),
    };
    const feedbackIntegrationFactory = vi.fn(() => ({name: 'feedback'}));
    lazyLoadIntegrationMock.mockResolvedValue(feedbackIntegrationFactory);
    getFeedbackMock
      .mockReturnValueOnce(undefined)
      .mockReturnValueOnce(feedback);

    const {openSentryFeedback} = await import('./sentry-loader');

    await expect(openSentryFeedback(runtimeConfig)).resolves.toBe(true);

    expect(lazyLoadIntegrationMock).toHaveBeenCalledWith('feedbackIntegration');
    expect(feedbackIntegrationFactory).toHaveBeenCalledWith(
      expect.objectContaining({
        autoInject: false,
        showBranding: false,
        showName: false,
        showEmail: true,
        enableScreenshot: true,
        formTitle: 'Feedback',
      }),
    );
    expect(addIntegrationMock).toHaveBeenCalledWith({name: 'feedback'});
    expect(createFeedbackFormMock).toHaveBeenCalledWith(
      expect.objectContaining({
        tags: {
          source: 'footer_feedback',
        },
      }),
    );
    expect(appendToDom).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledOnce();
  });

  it('does not load Sentry feedback when Sentry is disabled', async () => {
    runtimeConfig = {
      ...runtimeConfig,
      enableSentry: false,
      sentryDsn: '',
    };

    const {openSentryFeedback} = await import('./sentry-loader');

    await expect(openSentryFeedback(runtimeConfig)).resolves.toBe(false);
    expect(initMock).not.toHaveBeenCalled();
    expect(lazyLoadIntegrationMock).not.toHaveBeenCalled();
    expect(createFeedbackFormMock).not.toHaveBeenCalled();
  });

  it('captures exceptions through Sentry Angular error handling', async () => {
    const error = new Error('boom');
    const {handleSentryError} = await import('./sentry-loader');

    await expect(handleSentryError(error, runtimeConfig)).resolves.toBe(true);

    expect(createErrorHandlerMock).toHaveBeenCalledWith({
      showDialog: false,
      logErrors: false,
    });
    expect(handleErrorMock).toHaveBeenCalledWith(error);
    expect(captureExceptionMock).not.toHaveBeenCalled();
  });

  it('reports when Sentry Angular error handling fails', async () => {
    const error = new Error('boom');
    createErrorHandlerMock.mockImplementation(() => {
      throw new Error('handler setup failed');
    });
    const {handleSentryError} = await import('./sentry-loader');

    await expect(handleSentryError(error, runtimeConfig)).resolves.toBe(false);
    expect(createErrorHandlerMock).toHaveBeenCalledOnce();
    expect(handleErrorMock).not.toHaveBeenCalled();
    expect(captureExceptionMock).not.toHaveBeenCalled();
  });

  it('captures handled-failure messages with level and tags', async () => {
    const {captureSentryMessage} = await import('./sentry-loader');
    const context = {level: 'warning' as const, tags: {defer_block: 'toast'}};

    await expect(
      captureSentryMessage(
        'Deferred chunk failed to load',
        context,
        runtimeConfig,
      ),
    ).resolves.toBe(true);

    expect(initMock).toHaveBeenCalledOnce();
    expect(captureMessageMock).toHaveBeenCalledWith(
      'Deferred chunk failed to load',
      context,
    );
  });

  it('does not load Sentry to capture a message when disabled', async () => {
    runtimeConfig = {...runtimeConfig, enableSentry: false, sentryDsn: ''};
    const {captureSentryMessage} = await import('./sentry-loader');

    await expect(
      captureSentryMessage(
        'Deferred chunk failed to load',
        {level: 'warning', tags: {}},
        runtimeConfig,
      ),
    ).resolves.toBe(false);

    expect(initMock).not.toHaveBeenCalled();
    expect(captureMessageMock).not.toHaveBeenCalled();
  });

  it('reports false instead of throwing when Sentry cannot capture a message', async () => {
    captureMessageMock.mockImplementation(() => {
      throw new Error('transport down');
    });
    const {captureSentryMessage} = await import('./sentry-loader');

    await expect(
      captureSentryMessage(
        'Deferred chunk failed to load',
        {level: 'warning', tags: {}},
        runtimeConfig,
      ),
    ).resolves.toBe(false);
  });

  it('does not construct a Sentry error handler when disabled', async () => {
    runtimeConfig = {
      ...runtimeConfig,
      enableSentry: false,
      sentryDsn: '',
    };
    const {handleSentryError} = await import('./sentry-loader');

    await expect(
      handleSentryError(new Error('boom'), runtimeConfig),
    ).resolves.toBe(false);

    expect(createErrorHandlerMock).not.toHaveBeenCalled();
    expect(handleErrorMock).not.toHaveBeenCalled();
    expect(initMock).not.toHaveBeenCalled();
  });

  it('skips Angular route tracing when Sentry is disabled', async () => {
    runtimeConfig = {
      ...runtimeConfig,
      enableSentry: false,
      sentryDsn: '',
    };
    const {initializeSentryAngularTracing} = await import('./sentry-loader');
    const injector = Injector.create({
      providers: [],
    });

    await expect(
      initializeSentryAngularTracing(runtimeConfig, injector),
    ).resolves.toBeUndefined();

    expect(initMock).not.toHaveBeenCalled();
    expect(traceServiceConstructorMock).not.toHaveBeenCalled();
  });

  it('schedules replay loading during browser idle time', async () => {
    const requestIdleCallback = vi.fn((callback: IdleRequestCallback) => {
      callback({
        didTimeout: false,
        timeRemaining: () => 42,
      });
      return 1;
    });

    Object.defineProperty(window, 'requestIdleCallback', {
      configurable: true,
      writable: true,
      value: requestIdleCallback,
    });
    lazyLoadIntegrationMock.mockResolvedValue(() => ({name: 'replay'}));

    const {scheduleSentryReplayLoad} = await import('./sentry-loader');

    scheduleSentryReplayLoad(runtimeConfig);

    expect(requestIdleCallback).toHaveBeenCalledOnce();
    await vi.waitFor(() =>
      expect(lazyLoadIntegrationMock).toHaveBeenCalledWith('replayIntegration'),
    );
  });

  it('does not surface scheduled replay loading failures as unhandled rejections', async () => {
    const requestIdleCallback = vi.fn((callback: IdleRequestCallback) => {
      callback({
        didTimeout: false,
        timeRemaining: () => 42,
      });
      return 1;
    });
    const unhandledRejectionSpy = vi.fn();

    Object.defineProperty(window, 'requestIdleCallback', {
      configurable: true,
      writable: true,
      value: requestIdleCallback,
    });
    window.addEventListener('unhandledrejection', unhandledRejectionSpy);
    lazyLoadIntegrationMock.mockRejectedValue(new Error('blocked replay'));

    const {scheduleSentryReplayLoad} = await import('./sentry-loader');

    scheduleSentryReplayLoad(runtimeConfig);

    await vi.waitFor(() =>
      expect(lazyLoadIntegrationMock).toHaveBeenCalledWith('replayIntegration'),
    );
    await Promise.resolve();

    expect(unhandledRejectionSpy).not.toHaveBeenCalled();
    window.removeEventListener('unhandledrejection', unhandledRejectionSpy);
  });
});
