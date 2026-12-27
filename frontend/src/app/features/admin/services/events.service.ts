import {Injectable, inject} from '@angular/core';
import {injectConvex} from 'convex-angular';
import {api} from '@convex/_generated/api';
import {type Id} from '@convex/_generated/dataModel';
import {type FunctionArgs, type FunctionReturnType} from 'convex/server';
import {StorageUploadService} from '@/core/services/storage-upload.service';
import {isNonRetryableReadError, retryWithDelays} from '@/utils/async-control';
import {type EditableEvent} from '@/core/models/event.types';

type CreateEventArgs = FunctionArgs<typeof api.events.management.create>;
type UpdateEventArgs = FunctionArgs<typeof api.events.management.update>;
type UpdatedEvent = FunctionReturnType<typeof api.events.management.update>;
const EVENT_READ_RETRY_DELAYS_MS = [0, 250, 750, 1500, 3000] as const;

export type EventAvailability = FunctionReturnType<
  typeof api.events.public.getAvailability
>;

/**
 * Service for managing events in the ticket platform.
 * Provides CRUD operations, availability queries, and poster management.
 *
 * @remarks
 * All methods communicate with the Convex backend via convex-angular injected client/query helpers.
 * Event data is returned using Convex-generated read models.
 */
@Injectable({
  providedIn: 'root',
})
export class EventsService {
  private convex = injectConvex();
  private readonly storageUpload = inject(StorageUploadService);

  /**
   * Fetches a single event for editing — enforces community admin authorization.
   */
  getOneForEdit(id: string): Promise<EditableEvent> {
    return retryWithDelays({
      delaysMs: EVENT_READ_RETRY_DELAYS_MS,
      run: () =>
        this.convex.query(api.events.management.getForEdit, {
          id: id as Id<'events'>,
        }),
      shouldRetry: (error, attemptIndex) => {
        if (isNonRetryableReadError(error)) return false;
        return attemptIndex < EVENT_READ_RETRY_DELAYS_MS.length - 1;
      },
    });
  }

  /**
   * Creates a new event with optional poster image upload.
   * Handles file upload to storage and links the poster to the event.
   *
   * @param args - Event creation arguments (excluding poster)
   * @param posterFile - Optional poster image file to upload
   * @returns The created event ID
   */
  async createWithPoster(
    args: Omit<CreateEventArgs, 'poster'>,
    posterFile?: File,
    onProgress?: (pct: number) => void,
    signal?: AbortSignal,
  ): Promise<Id<'events'>> {
    let poster: Id<'_storage'> | undefined;
    if (posterFile && posterFile.size > 0) {
      poster = await this.uploadPoster(posterFile, onProgress, signal);
    }

    return this.convex.mutation(api.events.management.create, {
      ...args,
      poster,
    });
  }

  /**
   * Updates an existing event with optional new poster image.
   * If a poster file is provided, uploads it and links to the event.
   *
   * @param args - Event update arguments (excluding poster)
   * @param posterFile - Optional new poster image file to upload
   * @returns The event as the update left it, with the ids it gave new tiers
   */
  async updateWithPoster(
    args: Omit<UpdateEventArgs, 'poster'>,
    posterFile?: File,
    onProgress?: (pct: number) => void,
    signal?: AbortSignal,
  ): Promise<UpdatedEvent> {
    let poster: string | undefined = undefined;

    if (posterFile && posterFile.size > 0) {
      const storageId = await this.uploadPoster(posterFile, onProgress, signal);
      poster = storageId;
    }

    return this.convex.mutation(api.events.management.update, {
      ...args,
      ...(poster ? {poster} : {}),
    });
  }

  /**
   * Uploads a poster image file to Convex storage.
   *
   * @param file - The image file to upload
   * @param onProgress - Optional progress callback
   * @param signal - Optional AbortSignal to cancel the upload
   * @returns The storage ID for the uploaded file
   * @throws Error if upload fails or is aborted
   */
  private async uploadPoster(
    file: File,
    onProgress?: (pct: number) => void,
    signal?: AbortSignal,
  ): Promise<Id<'_storage'>> {
    const {storageId} = await this.storageUpload.uploadValidatedFile(file, {
      onProgress,
      signal,
    });
    return storageId;
  }

  /**
   * Uploads an inline image for the rich-text email editor and resolves to the
   * confirmed upload's `storageId` plus a signed preview `url`.
   *
   * The `storageId` is the durable reference persisted into the email body and
   * verified against `confirmedUploads` on send. The `url` is a short-lived
   * signed storage URL used ONLY for composer preview — it is never emailed; the
   * backend re-derives a durable server-owned image src from the storageId.
   *
   * @param file - The image file to upload (already MIME-validated by the editor)
   * @param onProgress - Progress callback (integer percent 0-100)
   * @returns The confirmed `storageId` and a signed preview `url`
   * @throws Error if validation fails, confirmation is invalid, or no URL was returned
   */
  async uploadRichTextImage(
    file: File,
    onProgress: (p: number) => void,
  ): Promise<{storageId: Id<'_storage'>; url: string}> {
    const {result, storageId} = await this.storageUpload.uploadAndConfirm(
      file,
      {onProgress},
    );
    if (!result.valid || !result.url) {
      throw new Error(result.error ?? 'image upload failed');
    }
    return {storageId, url: result.url};
  }

  /**
   * Gets the poster image URL for an event.
   * Returns the pre-signed URL if available, empty string otherwise.
   *
   * @param event - The Convex-derived event read model
   * @param _filename - Unused, kept for legacy compatibility
   * @param _options - Unused, kept for legacy compatibility
   * @returns The poster URL or empty string if no poster
   */
  getPosterUrl(
    event: {posterUrl?: string | null},
    _filename: string,
    _options?: {thumb?: string},
  ): string {
    if (event.posterUrl) {
      return event.posterUrl;
    }
    return '';
  }

  /**
   * Deletes an event by ID.
   * This operation is permanent and cannot be undone.
   *
   * @param id - The event ID to delete
   */
  async delete(id: string): Promise<void> {
    await this.convex.mutation(api.events.management.remove, {
      id: id as Id<'events'>,
    });
  }
}
