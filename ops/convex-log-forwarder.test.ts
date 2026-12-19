import {describe, expect, it, vi} from 'vitest';

import {
  buildRuntimeConfig,
  normalizeEvent,
  processLogLine,
  sendNormalizedEvent,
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

// Fixtures below mirror real `convex logs --jsonl` lines behind the Sentry
// issues named in each test. Convex quotes string console arguments, which is
// why logLines messages start and end with `'`.
describe('convex-log-forwarder noise classification', () => {
  const sentryConfig = buildRuntimeConfig({
    CONVEX_LOG_SINK: 'sentry',
    SENTRY_DSN: 'https://public:private@o0.ingest.sentry.io/123',
  });

  type SentryPayload = {
    level: string;
    message: string;
    fingerprint?: string[];
    tags: Record<string, string>;
    extra: {convex_raw_line: string};
  };

  /** Feeds raw lines through the forwarder; returns the Sentry payloads sent. */
  async function forward(...lines: string[]): Promise<SentryPayload[]> {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      text: () => Promise.resolve(''),
    } as Response);
    try {
      for (const line of lines) {
        await processLogLine(line, sentryConfig);
      }
      return fetchSpy.mock.calls.map(([, init]) => {
        const body = (init as RequestInit).body;
        if (typeof body !== 'string') {
          throw new Error('Expected envelope body as string');
        }
        return JSON.parse(body.split('\n')[2]) as SentryPayload;
      });
    } finally {
      fetchSpy.mockRestore();
    }
  }

  let seq = 0;
  /** A unique request id keeps the forwarder's line dedup out of the way. */
  function nextRequestId(): string {
    seq += 1;
    return `req-${String(seq).padStart(4, '0')}`;
  }

  function completion(identifier: string, error: string, udfType = 'Query') {
    return JSON.stringify({
      kind: 'Completion',
      udfType,
      identifier,
      logLines: [],
      success: null,
      error,
      requestId: nextRequestId(),
      executionId: 'ex-1',
    });
  }

  function progress(
    identifier: string,
    level: string,
    messages: string[],
    udfType = 'Action',
  ) {
    return JSON.stringify({
      kind: 'Progress',
      udfType,
      identifier,
      logLines: [{messages, level, isTruncated: false}],
      requestId: nextRequestId(),
      executionId: 'ex-1',
    });
  }

  function appError(code: string, message: string, at: string) {
    return `Uncaught ConvexError: {"code":"${code}","message":"${message}"}\n    at throwAppError (../../backend/convex/lib/errors.ts:61:0)\n    at ${at}`;
  }

  function workpoolReport(failed: number) {
    const report = JSON.stringify({
      component: 'workpool',
      event: 'report',
      canceled: 0,
      completed: 3,
      failed,
      lastReportTs: 1797645551890,
      retries: 0,
      succeeded: 3 - failed,
      running: 1,
      backlog: 0,
      failureRate: failed / 3,
      permanentFailureRate: failed / 3,
    });
    return JSON.stringify({
      kind: 'Completion',
      udfType: 'Mutation',
      componentPath: 'resend/emailWorkpool',
      identifier: 'loop:main',
      logLines: [
        {messages: [`'${report}'`], level: 'INFO', isTruncated: false},
      ],
      success: null,
      error: null,
      requestId: nextRequestId(),
      executionId: 'ex-1',
    });
  }

  describe('drops healthy INFO lines that only mention failure (class c)', () => {
    it('drops a healthy workpool report (COMMUNITY-3M)', async () => {
      expect(await forward(workpoolReport(0))).toEqual([]);
    });

    it('drops an INFO payment_intent.payment_failed log (COMMUNITY-6F)', async () => {
      const line = progress(
        'stripe/actions:verifyAndProcessConnectWebhook',
        'INFO',
        [
          "'[INFO][stripe] payment_intent.payment_failed (card retry allowed)'",
          "{\n  orderId: 'q179egmx74wa4dy2973zp5a80d8m71w7',\n  errorType: 'card_error'\n}",
        ],
      );
      expect(await forward(line)).toEqual([]);
    });

    it('still forwards a WARN line that mentions failure', async () => {
      const [payload] = await forward(
        progress('stripe/actions:recoverStuckPayoutBatches', 'WARN', [
          "'[WARN][stripe] Recovered stuck submitted batch as failed'",
          "{ batchId: 'b1', stripePayoutId: 'po_1' }",
        ]),
      );
      expect(payload.level).toBe('warning');
      expect(payload.tags['noise_class']).toBeUndefined();
      expect(payload.fingerprint).toBeUndefined();
    });

    it('forwards a thrown error even when the function logged INFO first', async () => {
      const line = JSON.stringify({
        kind: 'Completion',
        udfType: 'Mutation',
        identifier: 'orders:finalize',
        logLines: [{messages: ["'[INFO][orders] start'"], level: 'INFO'}],
        success: null,
        error:
          "Uncaught TypeError: Cannot read properties of undefined (reading 'id')",
        requestId: nextRequestId(),
        executionId: 'ex-1',
      });
      const [payload] = await forward(line);
      expect(payload.level).toBe('error');
      expect(payload.tags['noise_class']).toBeUndefined();
    });

    it('forwards a workpool report with failures as an error', async () => {
      const [payload] = await forward(workpoolReport(2));
      expect(payload.level).toBe('error');
      expect(payload.tags['noise_class']).toBeUndefined();
      expect(payload.fingerprint).toBeUndefined();
    });
  });

  describe('downgrades expected errors and groups them (class b)', () => {
    it('groups UNAUTHENTICATED from two functions into one issue (COMMUNITY-3P)', async () => {
      const payloads = await forward(
        completion(
          'communities/scanners:hasAnyAssignment',
          appError(
            'UNAUTHENTICATED',
            'Unauthenticated',
            'async hasAnyAssignment (../../backend/convex/communities/_impl/scanners.ts:177:41)',
          ),
        ),
        completion(
          'auth/public:syncCurrentUser',
          appError(
            'UNAUTHENTICATED',
            'Unauthenticated',
            'syncCurrentUserHandler (../../backend/convex/auth/_impl/public.ts:91:4)',
          ),
          'Mutation',
        ),
      );

      expect(payloads).toHaveLength(2);
      for (const payload of payloads) {
        expect(payload.level).toBe('warning');
        expect(payload.fingerprint).toEqual([
          'convex-app-error',
          'UNAUTHENTICATED',
        ]);
        expect(payload.tags).toMatchObject({
          noise_class: 'expected_rate',
          signal_kind: 'app_error',
          app_error_code: 'UNAUTHENTICATED',
        });
      }
      expect(payloads.map((p) => p.tags['convex_function'])).toEqual([
        'communities/scanners:hasAnyAssignment',
        'auth/public:syncCurrentUser',
      ]);
    });

    it('groups INVALID_INPUT per function whatever ids the message carries', async () => {
      const fn = 'events/admin:updateEvent';
      const payloads = await forward(
        completion(
          fn,
          appError(
            'INVALID_INPUT',
            'Invalid tier 3f1c2a9e-0b7d-4c55-9a51-8e2f6d4b1c07',
            'x',
          ),
          'Mutation',
        ),
        completion(
          fn,
          appError(
            'INVALID_INPUT',
            'Invalid tier a8d0e6b2-5c3f-4e19-b7a4-1d9c0f2e8b63',
            'x',
          ),
          'Mutation',
        ),
        completion(
          'tickets/public:purchase',
          appError('INVALID_INPUT', 'Invalid quantity', 'x'),
          'Mutation',
        ),
      );

      expect(payloads.map((p) => p.fingerprint)).toEqual([
        ['convex-app-error', 'INVALID_INPUT', fn],
        ['convex-app-error', 'INVALID_INPUT', fn],
        ['convex-app-error', 'INVALID_INPUT', 'tickets/public:purchase'],
      ]);
      expect(payloads.every((p) => p.level === 'warning')).toBe(true);
    });

    it('treats rate limiter rejections as RATE_LIMITED', async () => {
      const [payload] = await forward(
        completion(
          'auth/public:setPassword',
          'Uncaught ConvexError: {"kind":"RateLimited","name":"setPassword","retryAfter":41234}',
          'Mutation',
        ),
      );
      expect(payload.level).toBe('warning');
      expect(payload.tags['app_error_code']).toBe('RATE_LIMITED');
      expect(payload.fingerprint).toEqual([
        'convex-app-error',
        'RATE_LIMITED',
        'auth/public:setPassword',
      ]);
    });

    it('groups Better Auth "No session found" across timestamps (COMMUNITY-48)', async () => {
      const payloads = await forward(
        progress(
          'GET /api/auth/callback/google',
          'ERROR',
          ["'2026-12-18T22:24:14.460Z ERROR [Better Auth]: No session found'"],
          'HttpAction',
        ),
        progress(
          'GET /api/auth/callback/google',
          'ERROR',
          ["'2026-12-16T07:20:19.466Z ERROR [Better Auth]: No session found'"],
          'HttpAction',
        ),
      );

      expect(payloads).toHaveLength(2);
      for (const payload of payloads) {
        expect(payload.level).toBe('warning');
        expect(payload.message).toBe("'ERROR [Better Auth]: No session found'");
        expect(payload.fingerprint).toEqual(['better-auth', 'no_session']);
        expect(payload.tags).toMatchObject({
          noise_class: 'expected_rate',
          signal_kind: 'better_auth',
        });
      }
    });

    it('groups Better Auth state mismatches and redacts the state (COMMUNITY-4E)', async () => {
      const stateMismatch = (timestamp: string, state: string) =>
        progress(
          'GET /api/auth/callback/google',
          'ERROR',
          [
            `'${timestamp} ERROR [Better Auth]: Failed to parse state'`,
            `{ [BetterAuthError: State mismatch: verification not found] name: 'BetterAuthError', code: 'state_mismatch', details: {\n    state: '${state}'\n  }, errorURL: undefined }`,
          ],
          'HttpAction',
        );
      const payloads = await forward(
        stateMismatch(
          '2026-12-18T22:24:14.430Z',
          '6-GSKijBsMmq378A-RyrplhqB90eOqgc',
        ),
        stateMismatch(
          '2026-12-17T03:01:55.002Z',
          'Qx81-bbT0zLmN2p_4RskWv7aYc0dHe1F',
        ),
      );

      expect(payloads).toHaveLength(2);
      expect(payloads[0].message).toBe(payloads[1].message);
      for (const payload of payloads) {
        expect(payload.level).toBe('warning');
        expect(payload.fingerprint).toEqual(['better-auth', 'state_mismatch']);
        expect(payload.tags['signal_kind']).toBe('better_auth');
        expect(payload.message).toMatch(/^'ERROR \[Better Auth\]/);
        expect(payload.message).toContain("state: '[REDACTED]'");
      }
      const serialized = JSON.stringify(payloads);
      expect(serialized).not.toContain('6-GSKijBsMmq378A-RyrplhqB90eOqgc');
      expect(serialized).not.toContain('Qx81-bbT0zLmN2p_4RskWv7aYc0dHe1F');
    });

    it('marks Client disconnected as expected (COMMUNITY-3N)', async () => {
      const [payload] = await forward(
        completion(
          'GET /api/auth/get-session',
          'Client disconnected\n',
          'HttpAction',
        ),
      );
      expect(payload.level).toBe('warning');
      expect(payload.fingerprint).toEqual(['convex-client-disconnected']);
      expect(payload.tags).toMatchObject({
        noise_class: 'expected_rate',
        signal_kind: 'client_disconnected',
      });
    });

    it('marks [SECURITY:*] warnings as expected, one issue per marker', async () => {
      const [payload] = await forward(
        progress(
          'magic_links:validateToken',
          'WARN',
          [
            "'[WARN][magic_links] [SECURITY:VALIDATE_TOKEN_FAILED]'",
            "{ reason: 'expired', tokenPrefix: 'ab12cd34', timestamp: 1797645551890 }",
          ],
          'Query',
        ),
      );
      expect(payload.level).toBe('warning');
      expect(payload.fingerprint).toEqual([
        'convex-security',
        'VALIDATE_TOKEN_FAILED',
      ]);
      expect(payload.tags).toMatchObject({
        noise_class: 'expected_rate',
        signal_kind: 'security_warning',
      });
    });
  });

  describe('keeps bugs as errors with default grouping (class a)', () => {
    it.each([
      [
        'AUTH_IDENTITY_COLLISION',
        completion(
          'auth/public:syncCurrentUser',
          appError('AUTH_IDENTITY_COLLISION', 'Identity collision', 'x'),
          'Mutation',
        ),
      ],
      [
        'a raw TypeError',
        completion(
          'orders:finalize',
          "Uncaught TypeError: Cannot read properties of undefined (reading 'id')",
          'Mutation',
        ),
      ],
      [
        'a timeout (COMMUNITY-7H)',
        completion(
          'auth/public:setPassword',
          'Function execution timed out (maximum duration: 1s)\n',
          'Mutation',
        ),
      ],
      [
        'an unknown Better Auth error',
        progress(
          'POST /api/auth/sign-in/social',
          'ERROR',
          [
            "'2026-12-18T22:24:14.460Z ERROR [Better Auth]: Database adapter crashed'",
          ],
          'HttpAction',
        ),
      ],
    ])('%s', async (_label, line) => {
      const [payload] = await forward(line);
      expect(payload.level).toBe('error');
      expect(payload.fingerprint).toBeUndefined();
      expect(payload.tags['noise_class']).toBeUndefined();
      expect(payload.tags['signal_kind']).toBeUndefined();
    });

    it('strips the timestamp from unknown Better Auth errors so they group', async () => {
      const [payload] = await forward(
        progress(
          'POST /api/auth/sign-in/social',
          'ERROR',
          [
            "'2026-12-18T22:24:14.460Z ERROR [Better Auth]: Database adapter crashed'",
          ],
          'HttpAction',
        ),
      );
      expect(payload.message).toBe(
        "'ERROR [Better Auth]: Database adapter crashed'",
      );
    });
  });
});
