import {HttpClient} from '@angular/common/http';
import {inject, Injectable} from '@angular/core';
import type {PublicEventCard} from '@shared/contracts/public-event';
import {firstValueFrom} from 'rxjs';
import {environment} from '../../../environments/environment';

export type {PublicEventCard} from '@shared/contracts/public-event';

/**
 * The endpoint is browser-cacheable for a few minutes. Bump this query when
 * the response shape changes, so a new frontend never reads a cached response
 * in the old shape. The backend ignores it.
 */
export const PUBLIC_EVENTS_SHAPE_QUERY = 'shape=ticket-tiers-v2';

@Injectable({
  providedIn: 'root',
})
export class PublicEventsService {
  private readonly http = inject(HttpClient);

  listUpcoming(): Promise<PublicEventCard[]> {
    return firstValueFrom(
      this.http.get<PublicEventCard[]>(
        `${environment.convexSiteUrl}/api/events/upcoming?${PUBLIC_EVENTS_SHAPE_QUERY}`,
      ),
    );
  }
}
