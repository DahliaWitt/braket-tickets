import {internal} from '../../_generated/api';
import type {ActionCtx} from '../../_generated/server';
import {logger} from '../../lib/logger';

const healthHeaders = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-cache, no-store',
  'Access-Control-Allow-Origin': '*',
};

/**
 * `GET /api/health`: unauthenticated uptime probe.
 *
 * Returns 200 only when an internal query can read the database, so a monitor
 * pointed here notices a backend that is up but cannot serve data. The body
 * never carries data, counts, ids, or environment details.
 */
export async function handleHealthCheck(ctx: ActionCtx): Promise<Response> {
  try {
    await ctx.runQuery(internal.health.probe.probeDatabase, {});
  } catch (error) {
    // warn, not error: the forwarder ships error-level lines to Sentry, and a
    // monitor polling a down backend would turn every poll into an event.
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
