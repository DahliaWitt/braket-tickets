import type {Doc} from '../../_generated/dataModel';
import type {EventTicketTier} from '@shared/domain/ticket-tier';
import {
  batchGetStorageUrls,
  type StorageUrlContext,
} from '../../lib/storage_urls';
import {isOrganizerChargeReady} from '../../lib/stripe_connect_state';
import {listTicketTiersVisibleToAnonymous} from '../access';
import {resolveEventTicketTiers} from './ticket_tiers';
import type {TicketTierStats} from './ticket_tier_stats';

type EventDoc = Doc<'events'>;
type OrganizerDoc = Doc<'organizers'>;

export interface PublicEventAvailabilitySummary {
  soldCount: number;
  isSoldOut: boolean;
  soldOutTierIds?: string[];
}

/**
 * Which tiers a payload carries. Every caller chooses: organizer surfaces
 * pass `resolveEventTicketTiers(event)` (all tiers); buyer and holder
 * payloads pass the caller's tiers from `lib/access.ts`
 * (`listTicketTiersVisibleToUser`, `listTicketTiersForHolder`), so a tier the
 * caller may not see never leaves the server.
 */
export type PayloadTicketTiers = ReadonlyArray<EventTicketTier>;

/** Picks a payload's tiers per event, for list mappers. */
export type PayloadTicketTiersFor = (event: EventDoc) => PayloadTicketTiers;

/** Organizer surfaces: every tier. */
export const allPayloadTicketTiers: PayloadTicketTiersFor = (event) =>
  resolveEventTicketTiers(event);

export function toEventDocShape(
  event: EventDoc,
  ticketTiers: PayloadTicketTiers,
) {
  return {
    _id: event._id,
    _creationTime: event._creationTime,
    title: event.title,
    description: event.description,
    date: event.date,
    endDate: event.endDate,
    location: event.location,
    poster: event.poster,
    ticketTiers: [...ticketTiers],
    totalTickets: event.totalTickets,
    maxTicketsPerUser: event.maxTicketsPerUser,
    organizerId: event.organizerId,
    ticketSalesStatus: event.ticketSalesStatus,
    status: event.status,
    resaleEnabled: event.resaleEnabled,
    resaleFeePct: event.resaleFeePct,
    visibility: event.visibility,
    paidOutAt: event.paidOutAt,
  };
}

export function toEventWithPosterUrl(
  event: EventDoc,
  ticketTiers: PayloadTicketTiers,
  posterUrlMap: Map<string, string | null>,
  availability?: PublicEventAvailabilitySummary,
) {
  return {
    ...toEventDocShape(event, ticketTiers),
    posterUrl: event.poster ? (posterUrlMap.get(event.poster) ?? null) : null,
    ...(availability
      ? {
          soldCount: availability.soldCount,
          isSoldOut: availability.isSoldOut,
        }
      : {}),
  };
}

export async function mapEventsWithPosterUrls(
  ctx: StorageUrlContext,
  events: ReadonlyArray<EventDoc>,
  ticketTiersFor: PayloadTicketTiersFor,
  availabilityByEventId?: Map<string, PublicEventAvailabilitySummary>,
) {
  const posterUrlMap = await batchGetStorageUrls(
    ctx,
    events.map((event) => event.poster),
  );

  return events.map((event) =>
    toEventWithPosterUrl(
      event,
      ticketTiersFor(event),
      posterUrlMap,
      availabilityByEventId?.get(event._id),
    ),
  );
}

/**
 * Anonymous landing-page card (also served by `GET /api/events/upcoming`).
 * Carries only the tiers an anonymous visitor may see, and per-tier lists
 * cut to match.
 */
export function toPublicEventCard(
  event: EventDoc,
  posterUrlMap: Map<string, string | null>,
  availability: PublicEventAvailabilitySummary,
) {
  const ticketTiers = listTicketTiersVisibleToAnonymous(event);
  const visibleTierIds = new Set(ticketTiers.map((tier) => tier.id));
  return {
    _id: event._id,
    title: event.title,
    description: event.description,
    date: event.date,
    endDate: event.endDate,
    location: event.location,
    ticketTiers,
    totalTickets: event.totalTickets,
    soldCount: availability.soldCount,
    isSoldOut: availability.isSoldOut,
    ...(availability.soldOutTierIds !== undefined
      ? {
          soldOutTierIds: availability.soldOutTierIds.filter((tierId) =>
            visibleTierIds.has(tierId),
          ),
        }
      : {}),
    ticketSalesStatus: event.ticketSalesStatus,
    visibility: event.visibility,
    posterUrl: event.poster ? (posterUrlMap.get(event.poster) ?? null) : null,
    organizerId: event.organizerId,
  };
}

export async function mapPublicEventCards(
  ctx: StorageUrlContext,
  events: ReadonlyArray<EventDoc>,
  availabilityByEventId: Map<string, PublicEventAvailabilitySummary>,
) {
  const posterUrlMap = await batchGetStorageUrls(
    ctx,
    events.map((event) => event.poster),
  );

  return events.map((event) => {
    const availability = availabilityByEventId.get(event._id);
    if (!availability) {
      throw new Error(`Missing canonical availability for event ${event._id}`);
    }

    return toPublicEventCard(event, posterUrlMap, availability);
  });
}

export async function getPosterUrl(
  ctx: StorageUrlContext,
  posterId: string | undefined,
) {
  if (!posterId) return null;
  // Plain URLs (e.g. from seed data or external sources) are passed through directly.
  // Storage IDs are resolved via Convex file storage.
  if (posterId.startsWith('http://') || posterId.startsWith('https://'))
    return posterId;
  return await ctx.storage.getUrl(posterId);
}

export function buildOrganizerPaymentState(
  organizer: OrganizerDoc | null | undefined,
) {
  const isPlatformOrganizer = organizer?.isPlatformOrganizer ?? false;
  return {
    organizerPaymentReady: isOrganizerChargeReady(organizer),
    isPlatformOrganizer,
  };
}

function toEventOrganizerSummary(
  organizer: OrganizerDoc | null | undefined,
  organizerLogoUrl: string | undefined,
) {
  if (!organizer) {
    return null;
  }

  return {
    _id: organizer._id,
    name: organizer.name,
    slug: organizer.slug,
    logoUrl: organizerLogoUrl,
    email: organizer.email,
    contactInfo: organizer.contactInfo,
    codeOfConduct: organizer.codeOfConduct,
  };
}

export function toEventDetail(
  event: EventDoc,
  args: {
    /** The caller's tiers (`listTicketTiersVisibleToUser`). */
    ticketTiers: PayloadTicketTiers;
    posterUrl: string | null;
    organizer: OrganizerDoc | null | undefined;
    organizerLogoUrl?: string | undefined;
    guestCount: number;
  },
) {
  const eventData = toEventDocShape(event, args.ticketTiers);

  return {
    ...eventData,
    posterUrl: args.posterUrl,
    organizer: toEventOrganizerSummary(args.organizer, args.organizerLogoUrl),
    ...buildOrganizerPaymentState(args.organizer),
    guestCount: args.guestCount,
  };
}

export function toEditableEventDetail(
  event: EventDoc,
  args: {
    posterUrl: string | null;
    organizer: OrganizerDoc | null | undefined;
    ticketTierStats: TicketTierStats;
  },
) {
  // The editor always sees every tier.
  const eventData = toEventDocShape(event, resolveEventTicketTiers(event));

  return {
    ...eventData,
    posterUrl: args.posterUrl,
    ...buildOrganizerPaymentState(args.organizer),
    ticketTierStats: args.ticketTierStats,
  };
}
