import type {Doc} from '../../_generated/dataModel';
import {
  batchGetStorageUrls,
  type StorageUrlContext,
} from '../../lib/storage_urls';
import {isOrganizerChargeReady} from '../../lib/stripe_connect_state';
import {
  isUnsetLegacySupporterPricing,
  resolveEventTicketTiers,
} from './ticket_tiers';
import {
  getTicketTierStartingCents,
  type EventTicketTier,
} from '@shared/domain/ticket-tier';
import type {TicketTierStats} from './ticket_tier_stats';

/** Temporary legacy pricing projection kept until frontend migrates (PR 4 / PR 6). */
export function projectLegacyPricingFields(
  event: EventDoc,
  tiers: ReadonlyArray<EventTicketTier>,
) {
  const regularTier = tiers.find((t) => t.id === 'regular') ?? tiers[0];
  const supporterTier = tiers.find((t) => t.id === 'supporter');
  const communityTier = tiers.find((t) => t.id === 'notaflof');
  const price =
    event.price ??
    (regularTier ? getTicketTierStartingCents(regularTier.pricing) : 0);
  // Project the supporter range minimum (not defaultCents) so round-tripping
  // through the legacy edit form preserves the stored supporter minimum. A
  // supporter tier derived from "no default" projects as unset: its floor is
  // regular + 1 cent, and showing that floor as a configured default would
  // pin it in the form, which then rejects any regular-price increase.
  const supporterIsUnsetDefault =
    supporterTier !== undefined &&
    regularTier?.pricing.kind === 'fixed' &&
    isUnsetLegacySupporterPricing(
      regularTier.pricing.priceCents,
      supporterTier.pricing,
    );
  const supporterDefaultPrice =
    event.supporterDefaultPrice ??
    (supporterTier && !supporterIsUnsetDefault
      ? supporterTier.pricing.kind === 'fixed'
        ? supporterTier.pricing.priceCents
        : supporterTier.pricing.minCents
      : undefined);
  const slidingScaleEnabled =
    event.slidingScaleEnabled ??
    (communityTier !== undefined ? true : undefined);
  const slidingScaleMin =
    event.slidingScaleMin ??
    (communityTier
      ? communityTier.pricing.kind === 'range'
        ? communityTier.pricing.minCents
        : communityTier.pricing.priceCents
      : undefined);
  const slidingScaleMax =
    event.slidingScaleMax ??
    (communityTier
      ? communityTier.pricing.kind === 'range'
        ? communityTier.pricing.maxCents
        : communityTier.pricing.priceCents
      : undefined);
  return {
    price,
    ...(slidingScaleEnabled !== undefined ? {slidingScaleEnabled} : {}),
    ...(slidingScaleMin !== undefined ? {slidingScaleMin} : {}),
    ...(slidingScaleMax !== undefined ? {slidingScaleMax} : {}),
    ...(supporterDefaultPrice !== undefined ? {supporterDefaultPrice} : {}),
  };
}

type EventDoc = Doc<'events'>;
type OrganizerDoc = Doc<'organizers'>;

export interface PublicEventAvailabilitySummary {
  soldCount: number;
  isSoldOut: boolean;
  soldOutTierIds?: string[];
}

export function toEventDocShape(event: EventDoc) {
  const ticketTiers = resolveEventTicketTiers(event);
  return {
    _id: event._id,
    _creationTime: event._creationTime,
    title: event.title,
    description: event.description,
    date: event.date,
    endDate: event.endDate,
    location: event.location,
    poster: event.poster,
    ...projectLegacyPricingFields(event, ticketTiers),
    ticketTiers,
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
  ctx: StorageUrlContext,
  events: ReadonlyArray<EventDoc>,
  availabilityByEventId?: Map<string, PublicEventAvailabilitySummary>,
) {
  const posterUrlMap = await batchGetStorageUrls(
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
  const ticketTiers = resolveEventTicketTiers(event);
  return {
    _id: event._id,
    title: event.title,
    description: event.description,
    date: event.date,
    endDate: event.endDate,
    location: event.location,
    ...projectLegacyPricingFields(event, ticketTiers),
    ticketTiers,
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
