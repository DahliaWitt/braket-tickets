import {inject, Injectable} from '@angular/core';
import {injectConvex} from 'convex-angular';
import {api} from '@convex/_generated/api';
import {type Id} from '@convex/_generated/dataModel';
import {type FunctionArgs, type FunctionReturnType} from 'convex/server';
import {ImageUploadService} from '@/features/admin/services/image-upload.service';
import {isNonRetryableReadError, retryWithDelays} from '@/utils/async-control';
import {type EditableEvent} from '@/core/models/event.types';

type CreateEventArgs = FunctionArgs<typeof api.events.management.create>;
type UpdateEventArgs = FunctionArgs<typeof api.events.management.update>;
type UpdatedEvent = FunctionReturnType<typeof api.events.management.update>;
const EVENT_READ_RETRY_DELAYS_MS = [0, 250, 750, 1500, 3000] as const;

export type EventAvailability = FunctionReturnType<
  typeof api.events.public.getAvailability
>;
export type BatchAvailability = FunctionReturnType<
  typeof api.events.public.getBatchAvailability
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
  private readonly imageUploads = inject(ImageUploadService);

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
      const image = await this.imageUploads.upload(posterFile, {
        onProgress,
        signal,
      });
      poster = image.storageId;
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
      const image = await this.imageUploads.upload(posterFile, {
        onProgress,
        signal,
      });
      poster = image.storageId;
    }

    return this.convex.mutation(api.events.management.update, {
      ...args,
      ...(poster ? {poster} : {}),
    });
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
