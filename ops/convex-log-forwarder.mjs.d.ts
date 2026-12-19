/**
 * Type declarations for convex-log-forwarder.mjs
 *
 * The .mjs extension cannot be resolved by TypeScript when the IDE falls back
 * to the root tsconfig.json (which lacks allowJs). This declaration file lets
 * both the IDE and tsc resolve the module properly.
 */

declare module './convex-log-forwarder.mjs' {
  // ── Normalized event ──────────────────────────────────────────────

  interface NormalizedEvent {
    functionName: string;
    isErrorLike: boolean;
    level: 'debug' | 'info' | 'warning' | 'error' | 'fatal';
    message: string;
    rawLine: string;
    requestId: string;
    sentryTraceId: string;
    structured: Record<string, unknown> | null | undefined;
  }

  // ── Runtime config (discriminated by sink) ─────────────────────────

  interface BaseConfig {
    convexLogTarget: string;
    convexLogsHistory: number;
    includeSuccess: boolean;
    forwardAll: boolean;
    convexEnvFile: string;
    reconnectDelayMs: number;
    maxInMemoryDedup: number;
    sink: 'sentry' | 'none';
    heartbeatMonitorSlug: string;
  }

  interface SentryConfig extends BaseConfig {
    sink: 'sentry';
    sentryDsn: string;
    sentryEnvelopeEndpoint: string;
  }

  interface NoneConfig extends BaseConfig {
    sink: 'none';
    sentryDsn: undefined;
    sentryEnvelopeEndpoint: undefined;
  }

  type RuntimeConfig = SentryConfig | NoneConfig;

  // ── Exported functions ────────────────────────────────────────────

  export function buildRuntimeConfig(
    env?: Record<string, string | undefined>,
  ): RuntimeConfig;

  export function normalizeEvent(
    parsed: unknown,
    rawLine: string,
  ): NormalizedEvent | null;

  export function sendNormalizedEvent(
    event: NormalizedEvent,
    config: RuntimeConfig,
  ): Promise<void>;

  // ── Heartbeat ─────────────────────────────────────────────────────

  type CheckInStatus = 'ok' | 'error' | 'in_progress';

  interface StreamHealth {
    markRunning(): void;
    markStopped(): void;
    observeStderr(line: string): void;
    takeWindow(): boolean;
  }

  interface HeartbeatTarget {
    dsn: string;
    endpoint: string;
    monitorSlug: string;
  }

  type HeartbeatFetch = (
    input: string,
    init: RequestInit,
  ) => Promise<Pick<Response, 'ok' | 'status'>>;

  interface HeartbeatLogger {
    log(...args: unknown[]): void;
    warn(...args: unknown[]): void;
  }

  export function createStreamHealth(): StreamHealth;

  export function resolveHeartbeatTarget(
    config: RuntimeConfig,
  ): HeartbeatTarget | null;

  export function buildCheckInEnvelope(args: {
    dsn: string;
    monitorSlug: string;
    status: CheckInStatus;
    checkInId: string;
    sentAt: string;
  }): string;

  export function sendCheckIn(
    target: HeartbeatTarget,
    status: CheckInStatus,
    deps?: {fetchImpl?: HeartbeatFetch; logger?: HeartbeatLogger},
  ): Promise<boolean>;

  export function startHeartbeat(
    config: RuntimeConfig,
    health: StreamHealth,
    deps?: {
      fetchImpl?: HeartbeatFetch;
      logger?: HeartbeatLogger;
      intervalMs?: number;
    },
  ): (() => void) | null;
}
