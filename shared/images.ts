/** Rules for uploaded images, shared by the upload form and the backend. */

export const IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
] as const;

export type ImageMimeType = (typeof IMAGE_MIME_TYPES)[number];

export const MAX_IMAGE_MEGABYTES = 10;
export const MAX_IMAGE_BYTES = MAX_IMAGE_MEGABYTES * 1024 * 1024;

export const IMAGE_FORMATS_MESSAGE = 'Accepted formats: JPG, PNG, GIF, WEBP.';
export const UNSUPPORTED_IMAGE_TYPE_MESSAGE = `Unsupported file type. ${IMAGE_FORMATS_MESSAGE}`;
export const IMAGE_TOO_LARGE_MESSAGE = `File too large. Maximum size is ${MAX_IMAGE_MEGABYTES}MB.`;
export const SIGN_IN_TO_UPLOAD_MESSAGE = 'Sign in again to upload images.';

export function isImageMimeType(mimeType: string): mimeType is ImageMimeType {
  return IMAGE_MIME_TYPES.some((allowed) => allowed === mimeType);
}
