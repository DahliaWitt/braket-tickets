import {describe, it, expect, vi} from 'vitest';
import {convexTest, finishAllScheduledFunctions} from '../setup.testing';
import {api, internal} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import {publishEmailImages} from '../lib/images';

async function setupUser() {
  const t = convexTest();
  const userId = await t.mutation(api.testing.users.createUserDirectly, {
    email: 'test@example.com',
    name: 'Test User',
  });
  return {t, userId};
}

describe('_cleanupOrphanedUploads', () => {
  const ORPHAN_AGE_THRESHOLD_MS = 60 * 60 * 1000; // 1 hour
  // A "now" far enough in the future that every file stored during the test
  // (created at real wall-clock time) is older than the 1h cutoff and thus a
  // cleanup candidate.
  const agedNowMs = () => Date.now() + 2 * ORPHAN_AGE_THRESHOLD_MS;

  /** Stores `count` blobs in one transaction, returning ids in creation order. */
  async function storeBlobs(
    t: Awaited<ReturnType<typeof setupUser>>['t'],
    count: number,
  ): Promise<Id<'_storage'>[]> {
    return await t.run(async (ctx) => {
      const ids: Id<'_storage'>[] = [];
      for (let i = 0; i < count; i += 1) {
        const blob = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], {
          type: 'image/jpeg',
        });
        ids.push(await ctx.storage.store(blob));
      }
      return ids;
    });
  }

  /** Marks each storageId confirmed via the production internal mutation. */
  async function markConfirmed(
    t: Awaited<ReturnType<typeof setupUser>>['t'],
    storageIds: Id<'_storage'>[],
    uploaderUserId: Id<'users'>,
  ): Promise<void> {
    await t.run(async (ctx) => {
      for (const storageId of storageIds) {
        await ctx.runMutation(internal.storage.files._recordImageUpload, {
          storageId,
          uploaderUserId,
        });
      }
    });
  }

  /** Returns the set of storageIds still present in the _storage table. */
  async function remainingStorageIds(
    t: Awaited<ReturnType<typeof setupUser>>['t'],
  ): Promise<Set<Id<'_storage'>>> {
    const ids = await t.run(async (ctx) => {
      const files = await ctx.db.system.query('_storage').collect();
      return files.map((file) => file._id);
    });
    return new Set(ids);
  }

  it('preserves an unconfirmed upload younger than the age threshold', async () => {
    const {t} = await setupUser();
    const [orphanId] = await storeBlobs(t, 1);

    // Default now: the freshly stored file is well under 1h old.
    await t.mutation(internal.storage.files._cleanupOrphanedUploads, {});

    const url = await t.run(async (ctx) => ctx.storage.getUrl(orphanId));
    expect(url).not.toBeNull();
  });

  it('keeps an aged image that a sent email links to', async () => {
    const {t} = await setupUser();
    const [emailedImage, orphan] = await storeBlobs(t, 2);
    await t.run((ctx) => publishEmailImages(ctx, [emailedImage]));

    await t.mutation(internal.storage.files._cleanupOrphanedUploads, {
      nowMs: agedNowMs(),
    });

    const remaining = await remainingStorageIds(t);
    expect(remaining.has(emailedImage)).toBe(true);
    expect(remaining.has(orphan)).toBe(false);
  });

  // Regression: with 500+ confirmed files at the head of the creation-time
  // ordering, the previous from-the-head scan budget (500) was exhausted by
  // confirmed files every run and never reached newer orphans — cleanup
  // silently stalled. The paged, cursor-advancing sweep must page past the
  // confirmed backlog, reach the orphans, delete them, and terminate.
  it('reaches and deletes orphans beyond a large confirmed backlog', async () => {
    vi.useFakeTimers();
    try {
      const {t, userId} = await setupUser();

      // 501 confirmed files occupy the head of the ordering (created first,
      // so they have the smallest _creationTime values).
      const confirmedIds = await storeBlobs(t, 501);
      await markConfirmed(t, confirmedIds, userId);

      // Orphans created after the confirmed backlog.
      const orphanIds = await storeBlobs(t, 4);

      // Kick off the sweep with every file aged past the cutoff, then drain
      // the self-rescheduled continuations that page through the backlog.
      await t.mutation(internal.storage.files._cleanupOrphanedUploads, {
        nowMs: agedNowMs(),
      });
      await finishAllScheduledFunctions(t);

      const remaining = await remainingStorageIds(t);

      // Every orphan was reached and deleted despite the 501-file backlog.
      for (const id of orphanIds) {
        expect(remaining.has(id)).toBe(false);
      }
      // Every confirmed file was preserved.
      for (const id of confirmedIds) {
        expect(remaining.has(id)).toBe(true);
      }
      expect(remaining.size).toBe(confirmedIds.length);
    } finally {
      vi.useRealTimers();
    }
  });
});
