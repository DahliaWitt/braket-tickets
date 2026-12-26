import {fileTypeFromBuffer} from 'file-type';
import {
  IMAGE_TOO_LARGE_MESSAGE,
  type ImageMimeType,
  isImageMimeType,
  MAX_IMAGE_BYTES,
  UNSUPPORTED_IMAGE_TYPE_MESSAGE,
} from '@shared/images';
import {internal} from '../../_generated/api';
import type {ActionCtx} from '../../_generated/server';
import {ErrorMessages} from '../../lib/errors';
import {rateLimiter} from '../../lib/rate_limits';
import {getWriteCorsHeaders, type HttpEnvironmentConfig} from './config';

/** Identifies an image from its contents, or null if we don't accept it. */
async function detectImageType(
  bytes: ArrayBuffer,
): Promise<ImageMimeType | null> {
  const mimeType = (await fileTypeFromBuffer(bytes))?.mime;
  // Animated PNGs are valid PNG files, and browsers call them image/png too.
  if (mimeType === 'image/apng') return 'image/png';
  return mimeType !== undefined && isImageMimeType(mimeType) ? mimeType : null;
}

/**
 * `POST /api/images`: checks an image and stores it for the signed-in user.
 *
 * The request body is the file. Nothing is stored unless every check passes, and
 * the stored type comes from the file's contents, never from the client.
 */
export function createImageUploadHandlers(config: HttpEnvironmentConfig): {
  handleImageUploadOptions: (
    _ctx: ActionCtx,
    request: Request,
  ) => Promise<Response>;
  handleImageUploadPost: (
    ctx: ActionCtx,
    request: Request,
  ) => Promise<Response>;
} {
  return {
    handleImageUploadOptions: async (_ctx, request) =>
      new Response(null, {
        status: 204,
        headers: {
          ...getWriteCorsHeaders(request.headers.get('origin'), config),
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type',
          'Access-Control-Max-Age': '86400',
        },
      }),

    handleImageUploadPost: async (ctx, request) => {
      const headers = getWriteCorsHeaders(
        request.headers.get('origin'),
        config,
      );
      const reject = (status: number, error: string): Response =>
        Response.json({error}, {status, headers});

      const userId = await ctx.runQuery(
        internal.lib.auth_helpers.getAuthUserIdInternal,
        {},
      );
      if (userId === null) {
        return reject(401, ErrorMessages.UNAUTHENTICATED);
      }

      const {ok} = await rateLimiter.limit(ctx, 'uploadImage', {key: userId});
      if (!ok) {
        return reject(429, ErrorMessages.RATE_LIMITED);
      }

      // Check the declared size first: reading a very large body would run the
      // action out of memory. The header can be missing, so check again after.
      if (Number(request.headers.get('content-length')) > MAX_IMAGE_BYTES) {
        return reject(413, IMAGE_TOO_LARGE_MESSAGE);
      }
      const bytes = await request.arrayBuffer();
      if (bytes.byteLength > MAX_IMAGE_BYTES) {
        return reject(413, IMAGE_TOO_LARGE_MESSAGE);
      }

      const mimeType = await detectImageType(bytes);
      if (mimeType === null) {
        return reject(415, UNSUPPORTED_IMAGE_TYPE_MESSAGE);
      }

      // Stored from here because a mutation would run out of time on a large file.
      const storageId = await ctx.storage.store(
        new Blob([bytes], {type: mimeType}),
      );
      await ctx.runMutation(internal.storage.files._recordImageUpload, {
        storageId,
        uploaderUserId: userId,
      });
      // A preview for the upload form. It is a temporary link, so never save it.
      const url = await ctx.storage.getUrl(storageId);
      return Response.json({storageId, url}, {headers});
    },
  };
}
