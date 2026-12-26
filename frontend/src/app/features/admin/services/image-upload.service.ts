import {
  HttpClient,
  HttpErrorResponse,
  HttpEventType,
  HttpXhrBackend,
} from '@angular/common/http';
import {inject, Injectable} from '@angular/core';
import type {Id} from '@convex/_generated/dataModel';
import {IMAGE_TOO_LARGE_MESSAGE, MAX_IMAGE_BYTES} from '@shared/images';
import {isRecord} from '@shared/type-guards';
import {injectConvex} from 'convex-angular';
import {filter, firstValueFrom, fromEvent, map, merge, NEVER, tap} from 'rxjs';
import {environment} from '../../../../environments/environment';

export interface UploadedImage {
  /** Save this one. */
  storageId: Id<'_storage'>;
  /** A temporary link for previews. */
  url: string;
}

export interface ImageUploadOptions {
  /** Called with whole percentages from 0 to 100. */
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

/** An upload failure whose message can be shown to the user. */
export class ImageUploadError extends Error {
  override readonly name = 'ImageUploadError';
}

@Injectable({providedIn: 'root'})
export class ImageUploadService {
  private readonly convex = injectConvex();
  // The app's default fetch backend can't report upload progress.
  private readonly http = new HttpClient(inject(HttpXhrBackend));

  /**
   * Uploads an image for the signed-in user.
   *
   * @throws ImageUploadError if the image is rejected or can't be sent
   * @throws the signal's abort reason if the upload is cancelled
   */
  async upload(
    file: File,
    {onProgress, signal}: ImageUploadOptions = {},
  ): Promise<UploadedImage> {
    signal?.throwIfAborted();
    if (file.size > MAX_IMAGE_BYTES) {
      throw new ImageUploadError(IMAGE_TOO_LARGE_MESSAGE);
    }
    const auth = this.convex.getAuth();
    if (!auth) {
      throw new ImageUploadError('Sign in again to upload images.');
    }

    const uploaded = this.http
      .post<UploadedImage>(`${environment.convexSiteUrl}/api/images`, file, {
        headers: {Authorization: `Bearer ${auth.token}`},
        observe: 'events',
        reportUploadProgress: true,
      })
      .pipe(
        tap((event) => {
          if (event.type === HttpEventType.UploadProgress && event.total) {
            onProgress?.(Math.round((event.loaded / event.total) * 100));
          }
        }),
        filter((event) => event.type === HttpEventType.Response),
        map((response) => response.body as UploadedImage),
      );
    const aborted = signal
      ? fromEvent(signal, 'abort').pipe(
          map((): never => {
            throw signal.reason;
          }),
        )
      : NEVER;

    try {
      return await firstValueFrom(merge(uploaded, aborted));
    } catch (error) {
      throw error instanceof HttpErrorResponse
        ? new ImageUploadError(toUploadErrorMessage(error))
        : error;
    }
  }
}

function toUploadErrorMessage({error}: HttpErrorResponse): string {
  return isRecord(error) && typeof error['error'] === 'string'
    ? error['error']
    : 'Failed to upload file. Please try again.';
}
