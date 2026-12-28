import {v} from 'convex/values';
import {recordImageUpload} from '../lib/images';
import {testingMutation} from './wrappers';

const PNG_SIGNATURE = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

/**
 * Stores a tiny PNG as if `uploaderUserId` had uploaded it. Leave the uploader
 * out to get a file that was stored but never recorded.
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const seedImage = testingMutation({
  args: {
    uploaderUserId: v.optional(v.id('users')),
    contentType: v.optional(v.string()),
  },
  returns: v.id('_storage'),
  handler: async (ctx, {uploaderUserId, contentType = 'image/png'}) => {
    const storageId = await ctx.storage.store(
      new Blob([PNG_SIGNATURE], {type: contentType}),
    );
    if (uploaderUserId !== undefined) {
      await recordImageUpload(ctx, storageId, uploaderUserId);
    }
    return storageId;
  },
});
