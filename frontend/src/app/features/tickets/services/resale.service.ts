import {Injectable} from '@angular/core';
import {injectConvex} from 'convex-angular';
import {api} from '@convex/_generated/api';
import {type Id} from '@convex/_generated/dataModel';
import type {FunctionReturnType} from 'convex/server';
import {logger} from '@/utils/logger';

export type ListTicketForResaleResult = FunctionReturnType<
  typeof api.resale.listings.listTicketForResale
>;
/**
 * Service for ticket resale operations.
 *
 * Provides methods for sellers to list tickets and cancel listings.
 */
@Injectable({
  providedIn: 'root',
})
export class ResaleService {
  private convex = injectConvex();

  /**
   * List a ticket for resale.
   * @param ticketId - The ticket to list
   * @returns The created listing ID
   */
  listTicketForResale(ticketId: string): Promise<ListTicketForResaleResult> {
    return this.runResaleOperation('list ticket for resale', () =>
      this.convex.mutation(api.resale.listings.listTicketForResale, {
        ticketId: this.toTicketId(ticketId),
      }),
    );
  }

  /**
   * Cancel an active resale listing.
   * @param listingId - The listing to cancel
   */
  async cancelResaleListing(listingId: string): Promise<void> {
    await this.runResaleOperation('cancel resale listing', () =>
      this.convex.mutation(api.resale.listings.cancelResaleListing, {
        listingId: this.toResaleListingId(listingId),
      }),
    );
  }

  private toTicketId(ticketId: string): Id<'tickets'> {
    return ticketId as Id<'tickets'>;
  }

  private toResaleListingId(listingId: string): Id<'resale_listings'> {
    return listingId as Id<'resale_listings'>;
  }

  private async runResaleOperation<T>(
    operation: string,
    run: () => Promise<T>,
  ): Promise<T> {
    try {
      return await run();
    } catch (error) {
      logger.error(`[ResaleService] Failed to ${operation}`, error);
      throw error;
    }
  }
}
