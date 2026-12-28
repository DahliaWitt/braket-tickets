import {convexTest} from '../setup.testing';
import {describe, it, expect, vi} from 'vitest';
import {internal} from '../_generated/api';

/** Runs `fn` with the clock set to `now`, so records get that timestamp. */
async function atTime(now: number, fn: () => Promise<void>): Promise<void> {
  vi.useFakeTimers({toFake: ['Date'], now});
  try {
    await fn();
  } finally {
    vi.useRealTimers();
  }
}

describe('email_delivery', () => {
  describe('hasDelivery', () => {
    it('returns false when no delivery exists for the source/sourceId', async () => {
      const t = convexTest();

      const result = await t.query(internal.email.email_delivery.hasDelivery, {
        source: 'ticket',
        sourceId: 'guest-missing',
      });

      expect(result).toBe(false);
    });

    it('returns true once a delivery has been recorded, scoped to the pair', async () => {
      const t = convexTest();

      await t.mutation(internal.email.email_delivery.recordDelivery, {
        emailId: 'email-1',
        source: 'ticket',
        sourceId: 'guest-1',
        recipient: 'guest@example.com',
        provider: 'resend',
      });

      expect(
        await t.query(internal.email.email_delivery.hasDelivery, {
          source: 'ticket',
          sourceId: 'guest-1',
        }),
      ).toBe(true);
      expect(
        await t.query(internal.email.email_delivery.hasDelivery, {
          source: 'ticket',
          sourceId: 'guest-2',
        }),
      ).toBe(false);
    });
  });

  describe('recordFailure', () => {
    it('inserts a failure record', async () => {
      const t = convexTest();

      await t.mutation(internal.email.email_delivery.recordFailure, {
        source: 'announcement',
        sourceId: 'ann-123',
        recipient: 'user@example.com',
        error: 'Connection refused after 3 attempts',
      });

      const failures = await t.run(async (ctx) =>
        ctx.db.query('emailDeliveryFailures').collect(),
      );

      expect(failures).toHaveLength(1);
      expect(failures[0].source).toBe('announcement');
      expect(failures[0].sourceId).toBe('ann-123');
      expect(failures[0].recipient).toBe('user@example.com');
      expect(failures[0].error).toBe('Connection refused after 3 attempts');
      expect(failures[0].failedAt).toBeGreaterThan(0);
    });
  });

  // ---------------------------------------------------------------------------
  // cleanupOldFailures
  // ---------------------------------------------------------------------------

  describe('cleanupOldFailures', () => {
    it('deletes records older than 30 days', async () => {
      const t = convexTest();

      const thirtyOneDaysAgo = Date.now() - 31 * 24 * 60 * 60 * 1000;
      const twentyNineDaysAgo = Date.now() - 29 * 24 * 60 * 60 * 1000;

      // Old failure (should be deleted)
      await atTime(thirtyOneDaysAgo, async () => {
        await t.mutation(internal.email.email_delivery.recordFailure, {
          source: 'application',
          sourceId: 'app-old',
          recipient: 'old@example.com',
          error: 'old error',
        });
      });
      // Recent failure (should be kept)
      await atTime(twentyNineDaysAgo, async () => {
        await t.mutation(internal.email.email_delivery.recordFailure, {
          source: 'application',
          sourceId: 'app-new',
          recipient: 'new@example.com',
          error: 'recent error',
        });
      });

      await t.mutation(internal.email.email_delivery.cleanupOldFailures, {});

      const remaining = await t.run(async (ctx) =>
        ctx.db.query('emailDeliveryFailures').collect(),
      );

      expect(remaining).toHaveLength(1);
      expect(remaining[0].sourceId).toBe('app-new');
    });

    it('deletes up to 500 records per run (batch cap)', async () => {
      const t = convexTest();

      const thirtyOneDaysAgo = Date.now() - 31 * 24 * 60 * 60 * 1000;

      // Insert 502 old records.
      await atTime(thirtyOneDaysAgo, async () => {
        for (let i = 0; i < 502; i++) {
          await t.mutation(internal.email.email_delivery.recordFailure, {
            source: 'broadcast',
            sourceId: `br-${i}`,
            recipient: `r${i}@example.com`,
            error: 'err',
          });
        }
      });

      await t.mutation(internal.email.email_delivery.cleanupOldFailures, {});

      const remaining = await t.run(async (ctx) =>
        ctx.db.query('emailDeliveryFailures').collect(),
      );

      // Should have deleted 500, leaving 2
      expect(remaining).toHaveLength(2);
    });
  });

  describe('cleanupOldDeliveries', () => {
    it('deletes delivery metadata older than 30 days', async () => {
      const t = convexTest();

      const thirtyOneDaysAgo = Date.now() - 31 * 24 * 60 * 60 * 1000;
      const oneDayAgo = Date.now() - 24 * 60 * 60 * 1000;

      await atTime(thirtyOneDaysAgo, async () => {
        await t.mutation(internal.email.email_delivery.recordDelivery, {
          emailId: 'old-email',
          source: 'broadcast',
          sourceId: 'broadcast-old',
          recipient: 'old@example.com',
          provider: 'resend',
        });
      });
      await atTime(oneDayAgo, async () => {
        await t.mutation(internal.email.email_delivery.recordDelivery, {
          emailId: 'new-email',
          source: 'broadcast',
          sourceId: 'broadcast-new',
          recipient: 'new@example.com',
          provider: 'resend',
        });
      });

      await t.mutation(internal.email.email_delivery.cleanupOldDeliveries, {});

      const remaining = await t.run(async (ctx) =>
        ctx.db.query('emailDeliveries').collect(),
      );

      expect(remaining).toHaveLength(1);
      expect(remaining[0].emailId).toBe('new-email');
    });

    it('deletes up to 500 delivery metadata records per run', async () => {
      const t = convexTest();

      const thirtyOneDaysAgo = Date.now() - 31 * 24 * 60 * 60 * 1000;

      await atTime(thirtyOneDaysAgo, async () => {
        for (let i = 0; i < 502; i++) {
          await t.mutation(internal.email.email_delivery.recordDelivery, {
            emailId: `old-email-${i}`,
            source: 'broadcast',
            sourceId: `br-${i}`,
            recipient: `r${i}@example.com`,
            provider: 'resend',
          });
        }
      });

      await t.mutation(internal.email.email_delivery.cleanupOldDeliveries, {});

      const remaining = await t.run(async (ctx) =>
        ctx.db.query('emailDeliveries').collect(),
      );

      expect(remaining).toHaveLength(2);
    });
  });
});
