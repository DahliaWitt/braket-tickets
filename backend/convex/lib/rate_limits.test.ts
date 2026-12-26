import {convexTest} from '../setup.testing';
import {describe, it, expect} from 'vitest';
import {internal} from '../_generated/api';

describe('limitPublicEndpoint', () => {
  it('rate limits listPublicCommunity after bucket is exhausted (30 requests)', async () => {
    const t = convexTest();
    const key = '192.0.2.2';

    // Exhaust the full token bucket capacity (30)
    for (let i = 0; i < 30; i++) {
      await t.mutation(internal.lib.rate_limits.limitPublicEndpoint, {
        name: 'listPublicCommunity',
        key,
      });
    }

    // 31st request should throw
    await expect(
      t.mutation(internal.lib.rate_limits.limitPublicEndpoint, {
        name: 'listPublicCommunity',
        key,
      }),
    ).rejects.toThrow();
  });

  it('rate limits getPublicCommunityBySlug after bucket is exhausted (60 requests)', async () => {
    const t = convexTest();
    const key = '192.0.2.3';

    // Exhaust the full token bucket capacity (60)
    for (let i = 0; i < 60; i++) {
      await t.mutation(internal.lib.rate_limits.limitPublicEndpoint, {
        name: 'getPublicCommunityBySlug',
        key,
      });
    }

    // 61st request should throw
    await expect(
      t.mutation(internal.lib.rate_limits.limitPublicEndpoint, {
        name: 'getPublicCommunityBySlug',
        key,
      }),
    ).rejects.toThrow();
  });

  it('uses separate buckets per key (different IPs do not interfere)', async () => {
    const t = convexTest();

    // Exhaust one IP's bucket
    for (let i = 0; i < 30; i++) {
      await t.mutation(internal.lib.rate_limits.limitPublicEndpoint, {
        name: 'listPublicCommunity',
        key: '192.0.2.10',
      });
    }

    // A different IP's bucket is unaffected
    await expect(
      t.mutation(internal.lib.rate_limits.limitPublicEndpoint, {
        name: 'listPublicCommunity',
        key: '192.0.2.11',
      }),
    ).resolves.toBeNull();
  });

  it('uses separate buckets for the two endpoint names (list vs slug)', async () => {
    const t = convexTest();
    const key = '192.0.2.20';

    // Exhaust the listPublicCommunity bucket (30)
    for (let i = 0; i < 30; i++) {
      await t.mutation(internal.lib.rate_limits.limitPublicEndpoint, {
        name: 'listPublicCommunity',
        key,
      });
    }

    // getPublicCommunityBySlug bucket for the same IP is independent (60 capacity)
    await expect(
      t.mutation(internal.lib.rate_limits.limitPublicEndpoint, {
        name: 'getPublicCommunityBySlug',
        key,
      }),
    ).resolves.toBeNull();
  });
});
