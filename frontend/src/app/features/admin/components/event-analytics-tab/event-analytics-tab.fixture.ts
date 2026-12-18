import {type EventManagementSummary} from '@/features/admin/models/event-management.model';

const eventId = 'event1' as EventManagementSummary['event']['_id'];
const organizerId = 'org1' as EventManagementSummary['event']['organizerId'];

/** A published event with no sales or check-ins; override what a test needs. */
export function buildSummary(
  eventOverrides: Partial<EventManagementSummary['event']> = {},
): EventManagementSummary {
  return {
    event: {
      _id: eventId,
      _creationTime: 123,
      id: eventId,
      organizerId,
      title: 'Neon Night',
      date: '2026-01-14',
      location: 'Underground',
      price: 2500,
      totalTickets: 10,
      status: 'published',
      ticketSalesStatus: 'active',
      visibility: 'public',
      resaleEnabled: false,
      resaleFeePct: 4.2,
      ...eventOverrides,
    },
    soldCount: 0,
    heldCount: 0,
    remainingCount: 10,
    isSoldOut: false,
    totalTickets: 10,
    imported: {total: 0, checkedIn: 0, bySource: []},
    tierCounts: {
      regular: 0,
      notaflof: 0,
      supporter: 0,
    },
    salesByDay: [],
    revenue: {
      grossCents: 0,
      processingFeeCents: 0,
      platformFeeCents: 0,
      refundedCents: 0,
      lostProcessingFeeCents: 0,
      netCents: 0,
    },
    revenueByTier: {
      regular: {grossCents: 0, netCents: 0, quantity: 0},
      notaflof: {grossCents: 0, netCents: 0, quantity: 0},
      supporter: {grossCents: 0, netCents: 0, quantity: 0},
    },
    checkInStats: {
      checkedIn: 0,
      checkInRate: 0,
      buckets: [],
    },
  };
}
