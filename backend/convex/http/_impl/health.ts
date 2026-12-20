import {internal} from '../../_generated/api';
import type {ActionCtx} from '../../_generated/server';
import {logger} from '../../lib/logger';

const healthHeaders = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-cache, no-store',
  'Access-Control-Allow-Origin': '*',
};

const PROBE_BUCKET_MS = 60_000;

/**
 * `GET /api/health`: unauthenticated uptime probe.
 *
 * A 200 means an internal query read the database within the current minute.
 * The probe's args carry the minute bucket, so Convex's query cache serves
 * repeat calls within a minute and runs the read once the minute changes. That
 * caps database work from this public route at about one read per minute, which
 * is why the route has no rate limiter (one would cost a write per request).
 * The body never carries data, counts, ids, or environment details.
 */
export async function handleHealthCheck(ctx: ActionCtx): Promise<Response> {
  const minuteBucket = Math.floor(Date.now() / PROBE_BUCKET_MS);
  try {
    await ctx.runQuery(internal.health.probe.probeDatabase, {minuteBucket});
  } catch (error) {
    // Caught and answered with a 503 rather than rethrown: the 503 is what
    // the uptime monitor acts on, and rethrowing would report an error to
    // Sentry on every poll of a down backend.
    logger.warn('health', 'Database probe failed', error);
    return new Response(JSON.stringify({status: 'error'}), {
      status: 503,
      headers: healthHeaders,
    });
  }

  return new Response(JSON.stringify({status: 'ok', timestamp: Date.now()}), {
    status: 200,
    headers: healthHeaders,
  });
}
