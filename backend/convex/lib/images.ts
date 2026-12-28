/**
 * Uploaded images: who owns them, where they are served, and when they may be
 * deleted. Feature code goes through this module instead of using `ctx.storage`,
 * `confirmedUploads` or `richEmailImages` directly.
 *
 * New images arrive through `http/_impl/image_upload.ts`, which checks the file
 * before storing it.
 */
import type {Doc, Id} from '../_generated/dataModel';
import type {MutationCtx, QueryCtx} from '../_generated/server';
import {throwAppError} from './errors';

/**
 * Records who uploaded an image. The hourly cleanup deletes stored files without
 * this record, so call it right after storing one.
 */
export async function recordImageUpload(
  ctx: Pick<MutationCtx, 'db'>,
  storageId: Id<'_storage'>,
  uploaderUserId: Id<'users'>,
): Promise<void> {
  await ctx.db.insert('confirmedUploads', {
    storageId,
    uploaderUserId,
    confirmedAt: Date.now(),
  });
}

export async function findImageUpload(
  ctx: Pick<QueryCtx, 'db'>,
  storageId: Id<'_storage'>,
): Promise<Doc<'confirmedUploads'> | null> {
  return await ctx.db
    .query('confirmedUploads')
    .withIndex('by_storageId', (q) => q.eq('storageId', storageId))
    .first();
}

async function isImageUploadedBy(
  ctx: Pick<QueryCtx, 'db'>,
  storageId: Id<'_storage'>,
  userId: Id<'users'>,
): Promise<boolean> {
  const upload = await ctx.db
    .query('confirmedUploads')
    .withIndex('by_storageId_and_uploaderUserId', (q) =>
      q.eq('storageId', storageId).eq('uploaderUserId', userId),
    )
    .first();
  return upload !== null;
}

/** `images` come from an email body, so malformed ids return false. */
export async function areImagesUploadedBy(
  ctx: Pick<QueryCtx, 'db'>,
  images: readonly string[],
  userId: Id<'users'>,
): Promise<boolean> {
  const checks = await Promise.all(
    [...new Set(images)].map(async (image) => {
      const storageId = ctx.db.system.normalizeId('_storage', image);
      return (
        storageId !== null && (await isImageUploadedBy(ctx, storageId, userId))
      );
    }),
  );
  return checks.every(Boolean);
}

/** Stops users from attaching images that someone else uploaded. */
export async function requireImageUploadedBy(
  ctx: Pick<QueryCtx, 'db'>,
  storageId: Id<'_storage'>,
  userId: Id<'users'>,
  fieldName: string,
): Promise<void> {
  if (!(await isImageUploadedBy(ctx, storageId, userId))) {
    throwAppError(
      'UPLOAD_NOT_CONFIRMED',
      `${fieldName}: file was not validated by the current user. Upload it again.`,
      {fieldName},
    );
  }
}

export interface ImageUrlContext {
  storage: {
    getUrl: (storageId: Id<'_storage'>) => Promise<string | null>;
  };
}

export async function getImageUrl(
  ctx: ImageUrlContext,
  storageId: Id<'_storage'> | null | undefined,
): Promise<string | null> {
  return storageId ? await ctx.storage.getUrl(storageId) : null;
}

/** Resolves many images at once, looking up each distinct image only once. */
export async function getImageUrls(
  ctx: ImageUrlContext,
  images: ReadonlyArray<Id<'_storage'> | null | undefined>,
): Promise<Map<Id<'_storage'>, string | null>> {
  const distinctImages = [...new Set(images)].filter((image) => image != null);
  return new Map(
    await Promise.all(
      distinctImages.map(
        async (image) => [image, await getImageUrl(ctx, image)] as const,
      ),
    ),
  );
}

/**
 * Finds the record that an image was used in a sent email, or null. Published
 * images are served publicly and must outlive the event or community that also
 * used them, because delivered emails keep linking to them.
 */
export async function findPublishedEmailImage(
  ctx: Pick<QueryCtx, 'db'>,
  storageId: Id<'_storage'>,
): Promise<Doc<'richEmailImages'> | null> {
  return await ctx.db
    .query('richEmailImages')
    .withIndex('by_storageId', (q) => q.eq('storageId', storageId))
    .first();
}

/** Whether an event, a community or a sent email uses an image. */
export async function isImageInUse(
  ctx: Pick<QueryCtx, 'db'>,
  storageId: Id<'_storage'>,
): Promise<boolean> {
  const uses = await Promise.all([
    ctx.db
      .query('events')
      .withIndex('by_poster', (q) => q.eq('poster', storageId))
      .first(),
    ctx.db
      .query('organizers')
      .withIndex('by_logoStorageId', (q) => q.eq('logoStorageId', storageId))
      .first(),
    findPublishedEmailImage(ctx, storageId),
  ]);
  return uses.some((use) => use !== null);
}

/**
 * Marks images as used in a sent email. Call it in the same mutation that sends
 * the email, after checking the sender uploaded each image.
 */
export async function publishEmailImages(
  ctx: Pick<MutationCtx, 'db'>,
  images: readonly string[],
): Promise<void> {
  for (const image of new Set(images)) {
    const storageId = ctx.db.system.normalizeId('_storage', image);
    if (storageId === null) {
      throw new Error('Cannot publish an image with a malformed storage id');
    }
    if ((await findPublishedEmailImage(ctx, storageId)) === null) {
      await ctx.db.insert('richEmailImages', {
        storageId,
        firstPublishedAt: Date.now(),
      });
    }
  }
}

/**
 * Deletes an image unless something still uses it. Call it after removing the
 * image from its event or community, in the same mutation.
 */
export async function releaseImage(
  ctx: Pick<MutationCtx, 'db' | 'storage'>,
  storageId: Id<'_storage'>,
): Promise<void> {
  if (await isImageInUse(ctx, storageId)) return;

  const upload = await findImageUpload(ctx, storageId);
  if (upload !== null) {
    await ctx.db.delete('confirmedUploads', upload._id);
  }
  // Deleting a file that is already gone throws.
  if ((await ctx.db.system.get('_storage', storageId)) !== null) {
    await ctx.storage.delete(storageId);
  }
}
