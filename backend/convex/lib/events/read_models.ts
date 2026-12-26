import type {Doc} from '../../_generated/dataModel';
import {getImageUrls, type ImageUrlContext} from '../../lib/images';
import {isOrganizerChargeReady} from '../../lib/stripe_connect_state';
import {resolveEventTicketTiers} from './ticket_tiers';
import type {TicketTierStats} from './ticket_tier_stats';

type EventDoc = Doc<'events'>;
type OrganizerDoc = Doc<'organizers'>;

export interface PublicEventAvailabilitySummary {
  soldCount: number;
  isSoldOut: boolean;
  soldOutTierIds?: string[];
}

export function toEventDocShape(event: EventDoc) {
  return {
    _id: event._id,
    _creationTime: event._creationTime,
    title: event.title,
    description: event.description,
    date: event.date,
    endDate: event.endDate,
    location: event.location,
    poster: event.poster,
    ticketTiers: resolveEventTicketTiers(event),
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
  posterUrlMap: Map<string, string | null>,
  availability?: PublicEventAvailabilitySummary,
) {
  return {
    ...toEventDocShape(event),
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
  ctx: ImageUrlContext,
  events: ReadonlyArray<EventDoc>,
  availabilityByEventId?: Map<string, PublicEventAvailabilitySummary>,
) {
  const posterUrlMap = await getImageUrls(
    ctx,
    events.map((event) => event.poster),
  );

  return events.map((event) =>
    toEventWithPosterUrl(
      event,
      posterUrlMap,
      availabilityByEventId?.get(event._id),
    ),
  );
}

export function toPublicEventCard(
  event: EventDoc,
  posterUrlMap: Map<string, string | null>,
  availability: PublicEventAvailabilitySummary,
) {
  return {
    _id: event._id,
    title: event.title,
    description: event.description,
    date: event.date,
    endDate: event.endDate,
    location: event.location,
    ticketTiers: resolveEventTicketTiers(event),
    totalTickets: event.totalTickets,
    soldCount: availability.soldCount,
    isSoldOut: availability.isSoldOut,
    ...(availability.soldOutTierIds !== undefined
      ? {soldOutTierIds: availability.soldOutTierIds}
      : {}),
    ticketSalesStatus: event.ticketSalesStatus,
    visibility: event.visibility,
    posterUrl: event.poster ? (posterUrlMap.get(event.poster) ?? null) : null,
    organizerId: event.organizerId,
  };
}

export async function mapPublicEventCards(
  ctx: ImageUrlContext,
  events: ReadonlyArray<EventDoc>,
  availabilityByEventId: Map<string, PublicEventAvailabilitySummary>,
) {
  const posterUrlMap = await getImageUrls(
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
    posterUrl: string | null;
    organizer: OrganizerDoc | null | undefined;
    organizerLogoUrl?: string | undefined;
    guestCount: number;
  },
) {
  const eventData = toEventDocShape(event);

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
  const eventData = toEventDocShape(event);

  return {
    ...eventData,
    posterUrl: args.posterUrl,
    ...buildOrganizerPaymentState(args.organizer),
    ticketTierStats: args.ticketTierStats,
  };
}
