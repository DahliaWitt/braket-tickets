import {isImageMimeType} from '@shared/images';
import {v} from 'convex/values';
import {internal} from '../_generated/api';
import {internalMutation, internalQuery} from '../_generated/server';
import {
  findImageUpload,
  findPublishedEmailImage,
  isImageInUse,
  recordImageUpload,
} from '../lib/images';

const ORPHAN_MIN_AGE_MS = 60 * 60 * 1000;
/** Files checked per run, to stay within Convex's transaction limits. */
const CLEANUP_BATCH_SIZE = 200;

/** Called by the upload endpoint right after it stores a checked image. */
export const _recordImageUpload = internalMutation({
  args: {
    storageId: v.id('_storage'),
    uploaderUserId: v.id('users'),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await recordImageUpload(ctx, args.storageId, args.uploaderUserId);
    return null;
  },
});

/**
 * Finds an image for the public `/api/images/{storageId}` route. Only images
 * used in a sent email are public; anything else returns null.
 */
export const getPublishedEmailImage = internalQuery({
  args: {storageId: v.string()},
  returns: v.union(
    v.null(),
    v.object({
      storageId: v.id('_storage'),
      contentType: v.string(),
    }),
  ),
  handler: async (ctx, args) => {
    const storageId = ctx.db.system.normalizeId('_storage', args.storageId);
    if (
      storageId === null ||
      (await findPublishedEmailImage(ctx, storageId)) === null
    ) {
      return null;
    }

    const file = await ctx.db.system.get('_storage', storageId);
    if (file === null) return null;

    // Older uploads kept whatever type the browser sent. Never serve one as
    // HTML, which could run scripts on our domain.
    const contentType = file.contentType ?? '';
    return {
      storageId,
      contentType: isImageMimeType(contentType)
        ? contentType
        : 'application/octet-stream',
    };
  },
});

/**
 * Deletes files that were stored but never recorded, for example because an
 * upload failed halfway. The hourly cron starts it without arguments.
 *
 * Recorded images are never deleted here, so they pile up at the start of the
 * table. Each run therefore picks up where the last one stopped instead of
 * rescanning them.
 */
export const _cleanupOrphanedUploads = internalMutation({
  args: {
    afterCreationTime: v.optional(v.number()),
    /** Every run of one cleanup shares this time, so the cutoff can't move. */
    nowMs: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, {afterCreationTime = 0, nowMs = Date.now()}) => {
    const files = await ctx.db.system
      .query('_storage')
      .withIndex('by_creation_time', (q) =>
        q
          .gt('_creationTime', afterCreationTime)
          .lt('_creationTime', nowMs - ORPHAN_MIN_AGE_MS),
      )
      .take(CLEANUP_BATCH_SIZE);

    for (const file of files) {
      const upload = await findImageUpload(ctx, file._id);
      if (upload === null && !(await isImageInUse(ctx, file._id))) {
        await ctx.storage.delete(file._id);
      }
    }

    const lastFile = files.at(-1);
    if (lastFile !== undefined && files.length === CLEANUP_BATCH_SIZE) {
      await ctx.scheduler.runAfter(
        0,
        internal.storage.files._cleanupOrphanedUploads,
        {afterCreationTime: lastFile._creationTime, nowMs},
      );
    }
    return null;
  },
});
