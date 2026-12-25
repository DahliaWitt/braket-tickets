import type {api} from '@convex/_generated/api';
import {type Doc, type Id} from '@convex/_generated/dataModel';
import type {FunctionReturnType} from 'convex/server';

// Backend wire types — keep locked to the registered Convex queries so the
// frontend never re-declares shapes the backend already owns.
export type EventManagementSummary = FunctionReturnType<
  typeof api.events.management.getManagementSummary
>;
export type EventManagementPurchases = FunctionReturnType<
  typeof api.events.management.getManagementPurchases
>;
export type EventManagementResale = FunctionReturnType<
  typeof api.events.management.getManagementResale
>;

// Derived from Convex schema — keep in sync automatically
export type GuestType = Doc<'guests'>['type'];
export type Guest = Doc<'guests'>;
export type EventTierPricingStats = FunctionReturnType<
  typeof api.events.pricing.getEventTierPricingStats
>;
export type TierPricingStat = EventTierPricingStats['tiers'][number];
export type TierBreakdownRow = EventManagementSummary['tierBreakdown'][number];

// Derived from the narrowed backend wire types. Each surface is consumed
// independently by the event-management page's live Convex subscriptions.
export type EventManagementPurchase =
  EventManagementPurchases['purchases'][number];
export type ResaleListing = EventManagementResale['resaleListings'][number];
export type ResaleMetrics = EventManagementResale['resaleMetrics'];

/**
 * Narrowed shape accepted by the settlement export service. The CSV export
 * only needs a small subset of the full management payload, so the page
 * composes one at call time instead of leaking any single wire type.
 */
export interface SettlementExportInput {
  event: {
    _id: Id<'events'>;
    title: string;
    date: string;
    location?: string;
  };
  revenue: EventManagementSummary['revenue'];
  tierBreakdown: EventManagementSummary['tierBreakdown'];
  purchases: EventManagementPurchases['purchases'];
  resaleMetrics: EventManagementResale['resaleMetrics'];
  resaleListings: EventManagementResale['resaleListings'];
}

export type TicketReminderAudience = FunctionReturnType<
  typeof api.events.reminders.getTicketReminderAudience
>;
export type TicketReminderSendResult = FunctionReturnType<
  typeof api.events.reminders.sendTicketPurchaseReminder
>;

/**
 * A single imported external ticket-holder, locked to the reactive
 * `imported_tickets.listByEvent` query return shape. Imported entries are a
 * distinct record type — never a purchase/order/ticket — and carry a source
 * label plus optional external reference / order reference / ticket type label /
 * raw purchase-date string. They are inert: excluded from all financial
 * surfaces, never linked to Braket accounts.
 */
export type ImportedTicketHolder = FunctionReturnType<
  typeof api.events.imported_tickets.listByEvent
>[number];

/** Structured result of a bulk import (guest or ticket), server-authoritative. */
export type ImportBatchResult = FunctionReturnType<
  typeof api.events.imported_tickets.importBatch
>;

/** Result of removing an import batch — includes the checked-in count warning. */
export type ImportBatchRemovalResult = FunctionReturnType<
  typeof api.events.imported_tickets.removeBatch
>;
