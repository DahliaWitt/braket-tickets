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

async function findImageUpload(
  ctx: Pick<QueryCtx, 'db'>,
  storageId: Id<'_storage'>,
): Promise<Doc<'confirmedUploads'> | null> {
  return await ctx.db
    .query('confirmedUploads')
    .withIndex('by_storageId', (q) => q.eq('storageId', storageId))
    .first();
}

/** `image` can be any client-supplied string; malformed ids return false. */
export async function isImageUploadedBy(
  ctx: Pick<QueryCtx, 'db'>,
  image: string,
  userId: Id<'users'>,
): Promise<boolean> {
  const storageId = ctx.db.system.normalizeId('_storage', image);
  if (storageId === null) return false;

  const upload = await ctx.db
    .query('confirmedUploads')
    .withIndex('by_storageId_and_uploaderUserId', (q) =>
      q.eq('storageId', storageId).eq('uploaderUserId', userId),
    )
    .first();
  return upload !== null;
}

export async function areImagesUploadedBy(
  ctx: Pick<QueryCtx, 'db'>,
  images: readonly string[],
  userId: Id<'users'>,
): Promise<boolean> {
  const checks = await Promise.all(
    [...new Set(images)].map((image) => isImageUploadedBy(ctx, image, userId)),
  );
  return checks.every(Boolean);
}

/** Stops users from attaching images that someone else uploaded. */
export async function requireImageUploadedBy(
  ctx: Pick<QueryCtx, 'db'>,
  image: string,
  userId: Id<'users'>,
  fieldName: string,
): Promise<void> {
  if (!(await isImageUploadedBy(ctx, image, userId))) {
    throwAppError(
      'UPLOAD_NOT_CONFIRMED',
      `${fieldName}: file was not validated by the current user. Upload it again.`,
      {fieldName},
    );
  }
}

export interface ImageUrlContext {
  storage: {
    getUrl: (id: string) => Promise<string | null>;
  };
}

/** Event posters may hold an external URL instead of a storage id. */
export async function getImageUrl(
  ctx: ImageUrlContext,
  image: string | null | undefined,
): Promise<string | null> {
  if (!image) return null;
  if (image.startsWith('http://') || image.startsWith('https://')) return image;
  return await ctx.storage.getUrl(image);
}

/** Resolves many images at once, looking up each distinct image only once. */
export async function getImageUrls(
  ctx: ImageUrlContext,
  images: ReadonlyArray<string | null | undefined>,
): Promise<Map<string, string | null>> {
  const distinctImages = [...new Set(images)].filter(
    (image) => typeof image === 'string',
  );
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

/** Whether a stored file has an owner or appears in a sent email. */
export async function isImageInUse(
  ctx: Pick<QueryCtx, 'db'>,
  storageId: Id<'_storage'>,
): Promise<boolean> {
  const upload = await findImageUpload(ctx, storageId);
  return (
    upload !== null || (await findPublishedEmailImage(ctx, storageId)) !== null
  );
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
 * Deletes an image its event or community no longer uses, unless a sent email
 * still links to it. External URLs are ignored.
 */
export async function releaseImage(
  ctx: Pick<MutationCtx, 'db' | 'storage'>,
  image: string,
): Promise<void> {
  const storageId = ctx.db.system.normalizeId('_storage', image);
  if (storageId === null) return;
  if ((await findPublishedEmailImage(ctx, storageId)) !== null) return;

  const upload = await findImageUpload(ctx, storageId);
  if (upload !== null) {
    await ctx.db.delete('confirmedUploads', upload._id);
  }
  // Deleting a file that is already gone throws.
  if ((await ctx.db.system.get('_storage', storageId)) !== null) {
    await ctx.storage.delete(storageId);
  }
}
