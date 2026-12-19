import {afterEach, describe, expect, it, vi} from 'vitest';
import type {ActionCtx} from '../../_generated/server';
import {convexTest} from '../../setup.testing';
import {internal} from '../../_generated/api';
import {handleHealthCheck} from './health';

function createCtx(runQuery: ReturnType<typeof vi.fn>): ActionCtx {
  return {runQuery} as unknown as ActionCtx;
}

function probeArgs(runQuery: ReturnType<typeof vi.fn>, call: number): unknown {
  const args: unknown = runQuery.mock.calls[call]?.[1];
  return args;
}

describe('handleHealthCheck', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns 200 with only status and timestamp when the probe succeeds', async () => {
    const runQuery = vi.fn().mockResolvedValue(null);

    const res = await handleHealthCheck(createCtx(runQuery));

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-cache, no-store');
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['status', 'timestamp']);
    expect(body.status).toBe('ok');
    expect(runQuery).toHaveBeenCalledWith(
      internal.health.probe.probeDatabase,
      expect.objectContaining({minuteBucket: expect.any(Number)}),
    );
  });

  it('returns 503 with a bare error body when the probe throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const runQuery = vi.fn().mockRejectedValue(new Error('db unreachable'));

    const res = await handleHealthCheck(createCtx(runQuery));

    expect(res.status).toBe(503);
    expect(res.headers.get('Cache-Control')).toBe('no-cache, no-store');
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(await res.json()).toEqual({status: 'error'});
    warn.mockRestore();
  });

  // The bucket is the probe's query-cache key: it must hold within a minute so
  // repeat polls hit the cache, and change across minutes so the read reruns.
  it('passes the same probe args within a minute and new args the next minute', async () => {
    vi.useFakeTimers();
    const runQuery = vi.fn().mockResolvedValue(null);
    const ctx = createCtx(runQuery);

    vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
    await handleHealthCheck(ctx);
    vi.setSystemTime(new Date('2030-01-01T00:00:59.999Z'));
    await handleHealthCheck(ctx);
    vi.setSystemTime(new Date('2030-01-01T00:01:00.000Z'));
    await handleHealthCheck(ctx);

    expect(probeArgs(runQuery, 0)).toEqual(probeArgs(runQuery, 1));
    expect(probeArgs(runQuery, 2)).not.toEqual(probeArgs(runQuery, 1));
  });
});

describe('health.probe.probeDatabase', () => {
  it('reads an empty table without writing or returning data', async () => {
    const t = convexTest();

    await expect(
      t.query(internal.health.probe.probeDatabase, {minuteBucket: 1}),
    ).resolves.toBeNull();
  });

  it('returns null and leaves existing rows untouched when the table has data', async () => {
    const t = convexTest();
    await t.run(async (ctx) => {
      await ctx.db.insert('emailProviderCircuit', {
        provider: 'resend',
        failureCount: 3,
        windowStartedAt: 1,
        updatedAt: 2,
      });
    });

    await expect(
      t.query(internal.health.probe.probeDatabase, {minuteBucket: 1}),
    ).resolves.toBeNull();

    const rows = await t.run((ctx) =>
      ctx.db.query('emailProviderCircuit').collect(),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.failureCount).toBe(3);
  });
});
