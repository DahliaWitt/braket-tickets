import {Injectable} from '@angular/core';
import {injectConvex} from 'convex-angular';
import {api} from '@convex/_generated/api';
import {type Id} from '@convex/_generated/dataModel';
import {type FunctionReturnType} from 'convex/server';
import {getAcceptedImageFormatsMessage} from '@/features/admin/utils/image-upload-policy';
import {logger} from '@/utils/logger';

/** Backend contract for {@link api.storage.files.confirmUpload}. Never redefine. */
export type ConfirmUploadResult = FunctionReturnType<
  typeof api.storage.files.confirmUpload
>;

export interface StorageUploadOptions {
  onProgress?: (pct: number) => void;
  signal?: AbortSignal;
}

function parseUploadStorageId(responseText: string): string {
  const parsed: unknown = JSON.parse(responseText);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('Upload response must be an object');
  }
  const storageId: unknown = Reflect.get(parsed, 'storageId');
  if (typeof storageId !== 'string' || storageId.length === 0) {
    throw new Error('Upload response missing storageId');
  }
  return storageId;
}

/**
 * Shared Convex file upload pipeline:
 * `validateUpload` -> `generateUploadUrl` -> XHR POST (with optional progress
 * & `AbortSignal`) -> `confirmUpload`.
 */
@Injectable({
  providedIn: 'root',
})
export class StorageUploadService {
  private readonly convex = injectConvex();

  /**
   * Runs the full upload pipeline and resolves with the raw `confirmUpload`
   * result plus `storageId`. Rejects on pre-check failure, non-2xx HTTP
   * response, network error, abort, or `confirmUpload` throwing.
   */
  async uploadAndConfirm(
    file: File,
    options?: StorageUploadOptions,
  ): Promise<{result: ConfirmUploadResult; storageId: Id<'_storage'>}> {
    const validation = await this.convex.mutation(
      api.storage.files.validateUpload,
      {
        fileName: file.name,
        mimeType: file.type,
        fileSize: file.size,
      },
    );
    if (!validation.valid) {
      throw new Error(
        validation.error ??
          `File validation failed. ${getAcceptedImageFormatsMessage()}`,
      );
    }

    logger.debug(
      'Generating upload URL for file:',
      file.name,
      file.type,
      file.size,
    );
    const uploadUrl = await this.convex.mutation(
      api.storage.files.generateUploadUrl,
      {},
    );

    logger.debug('Uploading to:', uploadUrl);
    const contentType = file.type || 'application/octet-stream';
    const {onProgress, signal} = options ?? {};

    return new Promise<{
      result: ConfirmUploadResult;
      storageId: Id<'_storage'>;
    }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', uploadUrl);
      xhr.setRequestHeader('Content-Type', contentType);

      const abortHandler = () => {
        xhr.abort();
        reject(new DOMException('The operation was aborted.', 'AbortError'));
      };
      const cleanupAbortListener = () => {
        signal?.removeEventListener('abort', abortHandler);
      };

      if (signal) {
        if (signal.aborted) {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
          return;
        }
        signal.addEventListener('abort', abortHandler, {once: true});
      }

      if (onProgress) {
        xhr.upload.addEventListener('progress', (e) => {
          if (e.lengthComputable) {
            onProgress(Math.round((e.loaded / e.total) * 100));
          }
        });
      }

      xhr.addEventListener('load', () => {
        cleanupAbortListener();
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            const storageId = parseUploadStorageId(xhr.responseText);
            logger.debug('Upload successful, storageId:', storageId);
            const typedStorageId = storageId as Id<'_storage'>;
            this.convex
              .action(api.storage.files.confirmUpload, {
                storageId: typedStorageId,
                mimeType: contentType,
              })
              .then((result) => {
                resolve({result, storageId: typedStorageId});
              })
              .catch((err: unknown) => {
                reject(
                  err instanceof Error
                    ? err
                    : new Error('File validation failed'),
                );
              });
          } catch {
            reject(new Error('Failed to parse upload response'));
          }
        } else {
          logger.error('Upload failed:', xhr.status, xhr.statusText);
          reject(new Error('Failed to upload file'));
        }
      });

      xhr.addEventListener('error', () => {
        cleanupAbortListener();
        logger.error('Upload network error');
        reject(new Error('Failed to upload file'));
      });

      xhr.send(file);
    });
  }

  /**
   * Uploads and confirms a file, throwing when `confirmUpload` reports
   * `{valid: false}`.
   */
  async uploadValidatedFile(
    file: File,
    options?: StorageUploadOptions,
  ): Promise<{storageId: Id<'_storage'>; url?: string}> {
    const {result, storageId} = await this.uploadAndConfirm(file, options);
    if (!result.valid) {
      throw new Error(result.error ?? 'File validation failed');
    }
    return {storageId, url: result.url};
  }
}
