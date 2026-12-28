import {v} from 'convex/values';

import type {DataModel} from '../_generated/dataModel';
import {
  action,
  internalMutation,
  internalQuery,
  mutation,
  query,
} from '../_generated/server';
import {
  sendTicketReminderPage as sendReminderPage,
  skipFailedTicketReminderPage,
} from './_impl/reminder_delivery';
import {
  getLatestTicketReminder as loadLatestTicketReminder,
  getTicketReminderAudience as countTicketReminderAudience,
  loadTicketReminderAudiencePage as loadAudiencePage,
  retryTicketPurchaseReminder as retryReminder,
  sendTicketPurchaseReminder as startTicketPurchaseReminder,
} from './_impl/reminders_handlers';
import {
  latestTicketReminderValidator,
  ticketReminderAudiencePageValidator,
  ticketReminderAudienceValidator,
  ticketReminderPageJobValidator,
  ticketReminderSendResultValidator,
} from '../lib/events/validators';
import {announcementPool} from '../lib/resilience';

export const getTicketReminderAudience = action({
  args: {eventId: v.id('events')},
  returns: ticketReminderAudienceValidator,
  handler: async (ctx, args) => await countTicketReminderAudience(ctx, args),
});

export const loadTicketReminderAudiencePage = internalQuery({
  args: {eventId: v.id('events'), cursor: v.union(v.string(), v.null())},
  returns: ticketReminderAudiencePageValidator,
  handler: async (ctx, args) => await loadAudiencePage(ctx, args),
});

export const getLatestTicketReminder = query({
  args: {eventId: v.id('events')},
  returns: v.nullable(latestTicketReminderValidator),
  handler: async (ctx, args) => await loadLatestTicketReminder(ctx, args),
});

export const sendTicketPurchaseReminder = mutation({
  args: {
    eventId: v.id('events'),
    subject: v.string(),
    message: v.string(),
    // Optional serialized ProseMirror JSON rich body. When present, the server
    // validates + renders it and derives the canonical plain text from it.
    bodyJson: v.optional(v.string()),
  },
  returns: ticketReminderSendResultValidator,
  handler: async (ctx, args) => await startTicketPurchaseReminder(ctx, args),
});

export const retryTicketPurchaseReminder = mutation({
  args: {sendId: v.id('ticketReminderSends')},
  returns: v.null(),
  handler: async (ctx, args) => await retryReminder(ctx, args),
});

export const sendTicketReminderPage = internalMutation({
  args: ticketReminderPageJobValidator.fields,
  returns: v.null(),
  handler: async (ctx, args) => {
    await sendReminderPage(ctx, args);
    return null;
  },
});

export const onTicketReminderPageFailed = announcementPool.defineOnComplete<
  DataModel,
  typeof ticketReminderPageJobValidator,
  ReturnType<typeof v.null>
>({
  context: ticketReminderPageJobValidator,
  returnValue: v.null(),
  handler: async (ctx, args) => {
    await skipFailedTicketReminderPage(ctx, args);
  },
});
