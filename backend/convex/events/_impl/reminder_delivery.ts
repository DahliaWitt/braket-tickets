import type {RunResult} from '@convex-dev/workpool';
import {sanitize} from '@shared/log-sanitizer';
import type {Infer} from 'convex/values';
import {internal} from '../../_generated/api';
import type {Id} from '../../_generated/dataModel';
import type {MutationCtx} from '../../_generated/server';
import {loadEventOrThrow} from '../../lib/access';
import {applicationsByOrganizerStatusQuery} from '../../lib/applications/loaders';
import {recordAuditLog} from '../../lib/audit_log';
import {releaseEmailDedup} from '../../lib/email_dedup';
import type {ticketReminderPageJobValidator} from '../../lib/events/validators';
import {logger} from '../../lib/logger';
import {rateLimiter} from '../../lib/rate_limits';
import {announcementPool} from '../../lib/resilience';
import {
  buildTicketReminderDedupKey,
  buildTicketReminderRateLimitKey,
} from './reminder_content';
import {
  loadTicketReminderPage,
  queueTicketPurchaseReminderEmails,
} from './reminders';

/**
 * Approved applications per transaction, and the pause between pages. Convex
 * caps a deployment's writes per second (4 MiB on its smallest plan), shared
 * with checkout and everything else. 50 emails at the 32 KB body cap write
 * about 2 MiB, so one page a second leaves room for the rest of the app.
 */
const TICKET_REMINDER_PAGE_SIZE = 50;
const TICKET_REMINDER_PAGE_DELAY_MS = 1_000;
const MAX_FAILURE_ERROR_LENGTH = 500;

type TicketReminderPageJob = Infer<typeof ticketReminderPageJobValidator>;

export async function enqueueTicketReminderPage(
  ctx: MutationCtx,
  job: TicketReminderPageJob,
): Promise<void> {
  await announcementPool.enqueueMutation(
    ctx,
    internal.events.reminders.sendTicketReminderPage,
    job,
    {
      onComplete: internal.events.reminders.onTicketReminderPageFailed,
      onCompleteExcludeKinds: ['success'],
      context: job,
      runAfter: job.cursor === null ? 0 : TICKET_REMINDER_PAGE_DELAY_MS,
    },
  );
}

/**
 * Emails one page of the audience, then queues the next page in the same
 * transaction. Who qualifies is read here rather than earlier, so someone who
 * buys or opts out during a long send is left out.
 */
export async function sendTicketReminderPage(
  ctx: MutationCtx,
  job: TicketReminderPageJob,
): Promise<void> {
  const send = await ctx.db.get('ticketReminderSends', job.sendId);
  if (send?.status !== 'sending') return;

  const event = await loadEventOrThrow(ctx, send.eventId);
  const page = await loadTicketReminderPage(ctx, {
    event,
    cursor: job.cursor,
    numItems: TICKET_REMINDER_PAGE_SIZE,
    sendId: send._id,
  });
  const recipients = page.recipients.filter(
    (recipient) => !recipient.alreadyEmailed,
  );
  await queueTicketPurchaseReminderEmails(ctx, {send, event, recipients});
  await ctx.db.patch('ticketReminderSends', send._id, {
    recipientCount: send.recipientCount + recipients.length,
  });

  await continueTicketReminder(ctx, job, page);
}

/**
 * Runs when a page threw or was cancelled. That page rolled back, so nobody on
 * it was emailed. Notes the failure and moves on to the next page; a retry
 * reaches the people who were skipped.
 */
export async function skipFailedTicketReminderPage(
  ctx: MutationCtx,
  args: {context: TicketReminderPageJob; result: RunResult<null>},
): Promise<void> {
  const {context: job, result} = args;
  if (result.kind === 'success') return;

  const send = await ctx.db.get('ticketReminderSends', job.sendId);
  if (send?.status !== 'sending') return;

  const rawError =
    result.kind === 'failed' ? result.error : 'ticket reminder page canceled';
  const lastFailureError = String(sanitize(rawError)).slice(
    0,
    MAX_FAILURE_ERROR_LENGTH,
  );
  await ctx.db.patch('ticketReminderSends', send._id, {lastFailureError});
  logger.error('events', 'Ticket reminder page failed', {
    sendId: send._id,
    eventId: send.eventId,
    kind: result.kind,
    error: lastFailureError,
  });

  // Only the page's position is needed here. If even that cannot be read, stop
  // as partial: a send left on 'sending' could never be retried.
  let nextPage = {isDone: true, continueCursor: ''};
  try {
    const event = await loadEventOrThrow(ctx, send.eventId);
    nextPage = await applicationsByOrganizerStatusQuery(
      ctx.db,
      event.organizerId,
      'approved',
    ).paginate({cursor: job.cursor, numItems: TICKET_REMINDER_PAGE_SIZE});
  } catch (error) {
    logger.error('events', 'Ticket reminder stopped early', {
      sendId: send._id,
      eventId: send.eventId,
      error,
    });
  }
  await continueTicketReminder(ctx, job, nextPage);
}

async function continueTicketReminder(
  ctx: MutationCtx,
  job: TicketReminderPageJob,
  page: {isDone: boolean; continueCursor: string},
): Promise<void> {
  if (page.isDone) {
    await finishTicketReminder(ctx, job);
    return;
  }
  await enqueueTicketReminderPage(ctx, {...job, cursor: page.continueCursor});
}

async function finishTicketReminder(
  ctx: MutationCtx,
  args: {sendId: Id<'ticketReminderSends'>; actorId: Id<'users'>},
): Promise<void> {
  const send = await ctx.db.get('ticketReminderSends', args.sendId);
  if (!send) return;

  const isPartial = send.lastFailureError !== undefined;
  await ctx.db.patch('ticketReminderSends', send._id, {
    status: isPartial ? 'partial' : 'sent',
  });

  if (send.recipientCount === 0) {
    // Nobody qualified, so nothing was sent. Let the admin use this subject
    // again without waiting out the duplicate check and rate limit.
    if (!isPartial) {
      await releaseEmailDedup(
        ctx,
        buildTicketReminderDedupKey({
          userId: send.adminId,
          eventId: send.eventId,
          subject: send.subject,
        }),
      );
      await rateLimiter.reset(ctx, 'ticketPurchaseReminder', {
        key: buildTicketReminderRateLimitKey(send.adminId, send.eventId),
      });
    }
    return;
  }

  const event = await ctx.db.get('events', send.eventId);
  if (!event) return;
  await recordAuditLog(ctx, {
    organizerId: event.organizerId,
    actorId: args.actorId,
    type: 'event.reminder-email.send.approved_no_ticket',
    summary: `Emailed a ticket reminder for "${event.title}" to ${send.recipientCount} member(s)${isPartial ? '. Some were missed because of an error' : ''}`,
    eventId: event._id,
  });
}
