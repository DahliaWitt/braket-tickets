import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {
  buildCheckInEnvelope,
  buildRuntimeConfig,
  createStreamHealth,
  normalizeEvent,
  resolveHeartbeatTarget,
  sendCheckIn,
  sendNormalizedEvent,
  startHeartbeat,
} from './convex-log-forwarder.mjs';

describe('convex-log-forwarder runtime config', () => {
  it('defaults to no-op forwarding when CONVEX_LOG_SINK is unset', () => {
    const config = buildRuntimeConfig({
      CONVEX_LOG_TARGET: 'prod',
    });

    expect(config.sink).toBe('none');
    expect((config as Record<string, unknown>)['sentryDsn']).toBeUndefined();
  });

  it('accepts sink=none without provider credentials', () => {
    const config = buildRuntimeConfig({
      CONVEX_LOG_SINK: 'none',
    });

    expect(config.sink).toBe('none');
    expect((config as Record<string, unknown>)['sentryDsn']).toBeUndefined();
  });

  it('throws when sink is sentry but SENTRY_DSN is missing', () => {
    expect(() =>
      buildRuntimeConfig({
        CONVEX_LOG_SINK: 'sentry',
      }),
    ).toThrowError(/SENTRY_DSN is required when sink is sentry/i);

    expect(() =>
      buildRuntimeConfig({
        CONVEX_LOG_SINK: 'sentry',
        SENTRY_DSN: '   ',
      }),
    ).toThrowError(/SENTRY_DSN is required when sink is sentry/i);
  });

  it('rejects unknown sink values', () => {
    expect(() =>
      buildRuntimeConfig({
        CONVEX_LOG_SINK: 'legacy',
      }),
    ).toThrowError(/Unsupported CONVEX_LOG_SINK: legacy/i);
  });
});

describe('convex-log-forwarder normalization', () => {
  it('normalizes structured Convex JSONL as error-level with function and request id', () => {
    const rawLine =
      '{"kind":"FunctionExecution","function":"tickets.createTicket","requestId":"req-json","executionId":"ex-json","success":false,"error":null}';
    const event = normalizeEvent(JSON.parse(rawLine), rawLine);

    expect(event).toEqual(
      expect.objectContaining({
        functionName: 'tickets.createTicket',
        requestId: 'req-json',
        level: 'error',
        isErrorLike: true,
      }),
    );
  });

  it('normalizes structured Convex console errors from explicit level fields', () => {
    const rawLine = JSON.stringify({
      kind: 'console',
      level: 'ERROR',
      message: 'checkout failed',
      function: 'stripe.checkout',
    });
    const event = normalizeEvent(JSON.parse(rawLine), rawLine);

    expect(event).toEqual(
      expect.objectContaining({
        functionName: 'stripe.checkout',
        level: 'error',
        isErrorLike: true,
        message: 'checkout failed',
      }),
    );
  });

  it('normalizes structured Convex log errors from logLevel fields', () => {
    const rawLine = JSON.stringify({
      kind: 'log',
      logLevel: 'ERROR',
      logLine: 'webhook failed',
      udfPath: 'stripe.webhooks',
    });
    const event = normalizeEvent(JSON.parse(rawLine), rawLine);

    expect(event).toEqual(
      expect.objectContaining({
        functionName: 'stripe.webhooks',
        level: 'error',
        isErrorLike: true,
        message: 'webhook failed',
      }),
    );
  });

  it('normalizes nested Convex Progress logLines as errors', () => {
    const rawLine = JSON.stringify({
      kind: 'Progress',
      udfType: 'Action',
      identifier: 'stripe/actions:verifyAndProcessWebhook',
      requestId: 'req-progress',
      logLines: [
        {
          messages: ['[ERROR][stripe] webhook failed', '{ eventId: "evt_1" }'],
          level: 'ERROR',
        },
      ],
    });
    const event = normalizeEvent(JSON.parse(rawLine), rawLine);

    expect(event).toEqual(
      expect.objectContaining({
        functionName: 'stripe/actions:verifyAndProcessWebhook',
        requestId: 'req-progress',
        level: 'error',
        isErrorLike: true,
        message: '[ERROR][stripe] webhook failed { eventId: "evt_1" }',
      }),
    );
  });

  it('treats structured warning logLines with failure words as error-like', () => {
    const rawLine = JSON.stringify({
      kind: 'Progress',
      udfType: 'Action',
      identifier: 'stripe/actions:verifyAndProcessWebhook',
      logLines: [
        {
          messages: [
            '[WARN][stripe] payment_intent.payment_failed missing orderId',
          ],
          level: 'WARN',
        },
      ],
    });
    const event = normalizeEvent(JSON.parse(rawLine), rawLine);

    expect(event).toEqual(
      expect.objectContaining({
        level: 'warning',
        isErrorLike: true,
      }),
    );
  });

  it('normalizes HTTP action 5xx completion statuses as error-like', () => {
    const rawLine = JSON.stringify({
      kind: 'Completion',
      udfType: 'HttpAction',
      identifier: 'POST /stripe/webhook',
      requestId: 'req-http-500',
      success: {status: '500'},
      error: null,
    });
    const event = normalizeEvent(JSON.parse(rawLine), rawLine);

    expect(event).toEqual(
      expect.objectContaining({
        functionName: 'POST /stripe/webhook',
        requestId: 'req-http-500',
        level: 'error',
        isErrorLike: true,
      }),
    );
  });

  it('normalizes HTTP action 4xx completion statuses as warning-level', () => {
    const rawLine = JSON.stringify({
      kind: 'Completion',
      udfType: 'HttpAction',
      identifier: 'GET /api/auth/*',
      requestId: 'req-http-404',
      success: {status: '404'},
      error: null,
    });
    const event = normalizeEvent(JSON.parse(rawLine), rawLine);

    expect(event).toEqual(
      expect.objectContaining({
        functionName: 'GET /api/auth/*',
        requestId: 'req-http-404',
        level: 'warning',
        isErrorLike: false,
      }),
    );
  });
});

describe('convex-log-forwarder sender routing', () => {
  it('routes sink=none without network calls', async () => {
    const config = buildRuntimeConfig({
      CONVEX_LOG_SINK: 'none',
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await sendNormalizedEvent(
      {
        functionName: 'tickets.createTicket',
        isErrorLike: true,
        level: 'error',
        message: 'noop',
        rawLine: 'no-op',
        requestId: 'abc',
        sentryTraceId: '',
        structured: null,
      },
      config,
    );

    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('preserves Sentry envelope format for sink=sentry', async () => {
    const config = buildRuntimeConfig({
      CONVEX_LOG_SINK: 'sentry',
      SENTRY_DSN: 'https://public:private@o0.ingest.sentry.io/123',
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      text: () => Promise.resolve(''),
    } as Response);

    const event = {
      functionName: 'tickets.createTicket',
      isErrorLike: true,
      level: 'error',
      message: 'forwarded',
      rawLine: '[trace:trace-1] [req:req-1] failure',
      requestId: 'req-1',
      sentryTraceId: 'trace-1',
      structured: null,
    };

    await sendNormalizedEvent(event, config);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];

    expect(url).toBe(
      (config as {sentryEnvelopeEndpoint: string}).sentryEnvelopeEndpoint,
    );
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('Content-Type')).toBe(
      'application/x-sentry-envelope',
    );

    const body = init?.body;
    if (typeof body !== 'string') {
      throw new Error('Expected envelope body as string');
    }

    const [rawHeader, rawItemHeader, rawPayload] = body.split('\n');
    const envelopeHeader = JSON.parse(rawHeader);
    const itemHeader = JSON.parse(rawItemHeader);
    const sentryPayload = JSON.parse(rawPayload);

    expect(itemHeader.type).toBe('event');
    expect(envelopeHeader.dsn).toBe(
      'https://public:private@o0.ingest.sentry.io/123',
    );
    expect(envelopeHeader.event_id).toBe(sentryPayload.event_id);
    expect(sentryPayload.level).toBe('error');
    expect(sentryPayload.platform).toBe('node');
    expect(sentryPayload.message).toBe('forwarded');
    expect(sentryPayload.tags).toMatchObject({
      convex_target: 'prod',
      convex_function: 'tickets.createTicket',
      convex_request_id: 'req-1',
      sentry_trace_id: 'trace-1',
    });
    expect(sentryPayload.extra.convex_raw_line).toBe(
      '[trace:trace-1] [req:req-1] failure',
    );
    expect(sentryPayload.contexts?.trace?.trace_id).toBe('trace-1');
    expect(sentryPayload.contexts?.trace?.span_id).toBe('req-1');
    fetchSpy.mockRestore();
  });

  it('sends sanitized Sentry payloads for raw Convex logs', async () => {
    const config = buildRuntimeConfig({
      CONVEX_LOG_SINK: 'sentry',
      SENTRY_DSN: 'https://public:private@o0.ingest.sentry.io/123',
    });
    const rawLine = JSON.stringify({
      kind: 'FunctionExecution',
      function: 'auth.resetPassword',
      requestId: 'req-pii',
      success: false,
      error:
        'failed for alice@example.com with token sk_live_secret and card 4242 4242 4242 4242',
      metadata: {
        email: 'alice@example.com',
        sessionToken: 'session-secret',
      },
    });
    const event = normalizeEvent(JSON.parse(rawLine), rawLine);
    if (!event) {
      throw new Error('Expected normalized event');
    }

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      text: () => Promise.resolve(''),
    } as Response);

    await sendNormalizedEvent(event, config);

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const body = init?.body;
    if (typeof body !== 'string') {
      throw new Error('Expected envelope body as string');
    }

    const sentryPayload = JSON.parse(body.split('\n')[2]);
    const serialized = JSON.stringify(sentryPayload);

    expect(sentryPayload.message).toContain('[REDACTED]');
    expect(sentryPayload.extra.convex_raw_line).toContain('[REDACTED]');
    expect(serialized).not.toContain('alice@example.com');
    expect(serialized).not.toContain('sk_live_secret');
    expect(serialized).not.toContain('4242 4242 4242 4242');
    expect(serialized).not.toContain('session-secret');
    fetchSpy.mockRestore();
  });
});

const HEARTBEAT_DSN = 'https://public@o1.ingest.sentry.io/42';

function quietLogger() {
  return {log: vi.fn(), warn: vi.fn()};
}

function sentryConfigWithMonitor(slug = 'convex-log-forwarder') {
  return buildRuntimeConfig({
    CONVEX_LOG_SINK: 'sentry',
    SENTRY_DSN: HEARTBEAT_DSN,
    CONVEX_LOG_HEARTBEAT_MONITOR_SLUG: slug,
  });
}

describe('convex-log-forwarder heartbeat target', () => {
  it('targets the DSN envelope endpoint when sink is sentry and a slug is set', () => {
    expect(resolveHeartbeatTarget(sentryConfigWithMonitor(' fwd '))).toEqual({
      dsn: HEARTBEAT_DSN,
      endpoint: 'https://o1.ingest.sentry.io/api/42/envelope/',
      monitorSlug: 'fwd',
    });
  });

  it('is off when the monitor slug is unset, even with a DSN', () => {
    const config = buildRuntimeConfig({
      CONVEX_LOG_SINK: 'sentry',
      SENTRY_DSN: HEARTBEAT_DSN,
    });
    expect(resolveHeartbeatTarget(config)).toBeNull();
  });

  it('is off when the sink is none, even with a slug', () => {
    const config = buildRuntimeConfig({
      CONVEX_LOG_SINK: 'none',
      SENTRY_DSN: HEARTBEAT_DSN,
      CONVEX_LOG_HEARTBEAT_MONITOR_SLUG: 'convex-log-forwarder',
    });
    expect(resolveHeartbeatTarget(config)).toBeNull();
  });
});

describe('convex-log-forwarder check-in envelope', () => {
  it('builds a check_in envelope item authenticated by the DSN', () => {
    const body = buildCheckInEnvelope({
      dsn: HEARTBEAT_DSN,
      monitorSlug: 'convex-log-forwarder',
      status: 'ok',
      checkInId: 'abc123',
      sentAt: '2026-12-18T00:00:00.000Z',
    });

    const lines = body.split('\n').map((line) => JSON.parse(line) as unknown);
    expect(lines).toEqual([
      {dsn: HEARTBEAT_DSN, sent_at: '2026-12-18T00:00:00.000Z'},
      {type: 'check_in'},
      {
        check_in_id: 'abc123',
        monitor_slug: 'convex-log-forwarder',
        status: 'ok',
        environment: 'production',
      },
    ]);
  });

  it('posts a fresh 32-hex check_in_id to the envelope endpoint', async () => {
    const target = resolveHeartbeatTarget(sentryConfigWithMonitor());
    if (!target) throw new Error('expected heartbeat target');
    const fetchImpl = vi.fn().mockResolvedValue({ok: true, status: 200});

    await expect(
      sendCheckIn(target, 'ok', {fetchImpl, logger: quietLogger()}),
    ).resolves.toBe(true);

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://o1.ingest.sentry.io/api/42/envelope/',
      expect.objectContaining({method: 'POST'}),
    );
    const init = fetchImpl.mock.calls[0]?.[1] as {body: string};
    const payload = JSON.parse(init.body.split('\n')[2] ?? '') as {
      check_in_id: string;
    };
    expect(payload.check_in_id).toMatch(/^[0-9a-f]{32}$/);
  });

  it('returns false instead of throwing when Sentry is unreachable or rejects', async () => {
    const target = resolveHeartbeatTarget(sentryConfigWithMonitor());
    if (!target) throw new Error('expected heartbeat target');
    const logger = quietLogger();

    await expect(
      sendCheckIn(target, 'ok', {
        fetchImpl: vi.fn().mockRejectedValue(new Error('ECONNRESET')),
        logger,
      }),
    ).resolves.toBe(false);
    await expect(
      sendCheckIn(target, 'ok', {
        fetchImpl: vi.fn().mockResolvedValue({ok: false, status: 429}),
        logger,
      }),
    ).resolves.toBe(false);
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });
});

describe('convex-log-forwarder stream health', () => {
  it('is unhealthy before the convex logs child has started', () => {
    expect(createStreamHealth().takeWindow()).toBe(false);
  });

  it('is healthy while the child keeps running across windows', () => {
    const health = createStreamHealth();
    health.markRunning();
    health.observeStderr('Watching logs for production deployment...');
    expect(health.takeWindow()).toBe(true);
    expect(health.takeWindow()).toBe(true);
  });

  it('reports one unhealthy window after a restart, then recovers', () => {
    const health = createStreamHealth();
    health.markRunning();
    health.markStopped();
    health.markRunning();
    expect(health.takeWindow()).toBe(false);
    expect(health.takeWindow()).toBe(true);
  });

  it('is unhealthy when convex logs reports failed polls while still running', () => {
    const health = createStreamHealth();
    health.markRunning();
    health.observeStderr(
      'Convex [WARN] Failed to fetch logs. Waiting 16000ms before next retry.',
    );
    expect(health.takeWindow()).toBe(false);
  });
});

describe('convex-log-forwarder heartbeat loop', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not start when no monitor slug is configured', () => {
    const fetchImpl = vi.fn();
    const stop = startHeartbeat(
      buildRuntimeConfig({
        CONVEX_LOG_SINK: 'sentry',
        SENTRY_DSN: HEARTBEAT_DSN,
      }),
      createStreamHealth(),
      {fetchImpl, logger: quietLogger()},
    );
    expect(stop).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('checks in ok only for windows where the stream stayed connected', async () => {
    const health = createStreamHealth();
    const fetchImpl = vi.fn().mockResolvedValue({ok: true, status: 200});
    const stop = startHeartbeat(sentryConfigWithMonitor(), health, {
      fetchImpl,
      logger: quietLogger(),
      intervalMs: 1000,
    });

    // Child not started yet: skip.
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchImpl).not.toHaveBeenCalled();

    health.markRunning();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // Reconnect inside the window: skip this one, resume on the next.
    health.markStopped();
    health.markRunning();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    stop?.();
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('keeps checking in after a failed check-in', async () => {
    const health = createStreamHealth();
    health.markRunning();
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new Error('ETIMEDOUT'))
      .mockResolvedValue({ok: true, status: 200});
    const stop = startHeartbeat(sentryConfigWithMonitor(), health, {
      fetchImpl,
      logger: quietLogger(),
      intervalMs: 1000,
    });

    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    stop?.();
  });
});
