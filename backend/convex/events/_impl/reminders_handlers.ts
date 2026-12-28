import type {Infer} from 'convex/values';
import {internal} from '../../_generated/api';
import type {Doc, Id} from '../../_generated/dataModel';
import type {ActionCtx, MutationCtx, QueryCtx} from '../../_generated/server';
import {guardEmailDedup} from '../../lib/email_dedup';
import {rateLimiter} from '../../lib/rate_limits';
import {resolveEditableEventForCaller} from './editor';
import {loadTicketReminderPage} from './reminders';
import {enqueueTicketReminderPage} from './reminder_delivery';
import {
  buildTicketReminderDedupKey,
  buildTicketReminderRateLimitKey,
  normalizeTicketReminderContent,
} from './reminder_content';
import {
  extractPlainText,
  renderValidatedRichBody,
} from '../../lib/email/rich_text_render';
import {
  validateRichBodyJson,
  type RichBodyDoc,
} from '../../lib/email/rich_text_validator';
import {
  buildImageUrlMap,
  collectImageStorageIds,
} from '../../lib/email/rich_text_images';
import {areImagesUploadedBy, publishEmailImages} from '../../lib/images';
import {resolveEmailApiBaseUrl} from '../../lib/public_site_urls';
import {resolveSiteUrl} from '../../lib/site_url';
import {throwInvalidInput, throwNotFound} from '../../lib/errors';
import {
  TICKET_REMINDER_SEGMENT,
  type latestTicketReminderValidator,
  type ticketReminderAudiencePageValidator,
  type ticketReminderAudienceValidator,
  type ticketReminderSendResultValidator,
} from '../../lib/events/validators';

/** Approved applications per query while counting. */
const TICKET_REMINDER_COUNT_PAGE_SIZE = 250;

async function findLatestTicketReminder(
  ctx: QueryCtx,
  eventId: Id<'events'>,
): Promise<Doc<'ticketReminderSends'> | null> {
  return await ctx.db
    .query('ticketReminderSends')
    .withIndex('by_event_and_sentAt', (q) => q.eq('eventId', eventId))
    .order('desc')
    .first();
}

/**
 * Counts everyone a reminder would reach. Reads one page per transaction: at
 * 5,000 members a single query passes Convex's limit of 4,096 index reads.
 */
export async function getTicketReminderAudience(
  ctx: ActionCtx,
  args: {eventId: Id<'events'>},
): Promise<Infer<typeof ticketReminderAudienceValidator>> {
  const emails = new Set<string>();
  const missedEmails = new Set<string>();
  let cursor: string | null = null;
  while (true) {
    const page: Infer<typeof ticketReminderAudiencePageValidator> =
      // eslint-disable-next-line no-sequential-db-queries/sequential-db-get -- Cursor pagination is inherently sequential: each page's cursor comes from the previous result. Not an N+1 per-id fetch.
      await ctx.runQuery(
        internal.events.reminders.loadTicketReminderAudiencePage,
        {eventId: args.eventId, cursor},
      );
    for (const email of page.emails) emails.add(email);
    for (const email of page.missedEmails) missedEmails.add(email);
    if (page.isDone) break;
    cursor = page.continueCursor;
  }

  return {
    segment: TICKET_REMINDER_SEGMENT,
    recipientCount: emails.size,
    missedCount: missedEmails.size,
    missingOrganizer: false,
  };
}

export async function loadTicketReminderAudiencePage(
  ctx: QueryCtx,
  args: {eventId: Id<'events'>; cursor: string | null},
): Promise<Infer<typeof ticketReminderAudiencePageValidator>> {
  const {event} = await resolveEditableEventForCaller(
    ctx,
    ctx.db,
    args.eventId,
  );
  const latest = await findLatestTicketReminder(ctx, args.eventId);
  const partialSend = latest?.status === 'partial' ? latest : null;
  const page = await loadTicketReminderPage(ctx, {
    event,
    cursor: args.cursor,
    numItems: TICKET_REMINDER_COUNT_PAGE_SIZE,
    sendId: partialSend?._id,
  });

  return {
    emails: page.recipients.map((recipient) => recipient.email),
    missedEmails: partialSend
      ? page.recipients
          .filter((recipient) => !recipient.alreadyEmailed)
          .map((recipient) => recipient.email)
      : [],
    isDone: page.isDone,
    continueCursor: page.continueCursor,
  };
}

/** The newest reminder for an event, so its admins can follow the send. */
export async function getLatestTicketReminder(
  ctx: QueryCtx,
  args: {eventId: Id<'events'>},
): Promise<Infer<typeof latestTicketReminderValidator> | null> {
  await resolveEditableEventForCaller(ctx, ctx.db, args.eventId);
  const latest = await findLatestTicketReminder(ctx, args.eventId);
  if (!latest) return null;
  return {
    _id: latest._id,
    subject: latest.subject,
    status: latest.status ?? 'sent',
    recipientCount: latest.recipientCount,
    sentAt: latest.sentAt,
  };
}

/**
 * Ordering contract:
 *   auth → validate → dedup insert → rate-limit → publish images →
 *   send record + first page
 *
 * The emails go out afterwards, one page per transaction (see
 * reminder_delivery.ts), so this returns before anyone is emailed.
 *
 * Rate-limit sits AFTER dedup insert so a retry of an already-committed
 * send sees the dedup early-return instead of consuming a rate-limit
 * token. If rate-limit throws, the whole transaction (including the
 * dedup row) rolls back.
 */
export async function sendTicketPurchaseReminder(
  ctx: MutationCtx,
  args: {
    eventId: Id<'events'>;
    subject: string;
    message: string;
    bodyJson?: string;
  },
): Promise<Infer<typeof ticketReminderSendResultValidator>> {
  // 1. Auth + authz
  const {userId} = await resolveEditableEventForCaller(
    ctx,
    ctx.db,
    args.eventId,
  );

  // 2. Validate BEFORE dedup — validation failures must not burn the dedup slot.
  //    Rich body (when present) is the source of truth for the plain text:
  //    validateRichBodyJson throws INVALID_INPUT on any allowlist/scheme/size
  //    violation, and the extracted plain text is length-validated below.
  let richDoc: RichBodyDoc | undefined;
  let messageSource = args.message;
  let imageStorageIds: string[] = [];
  if (args.bodyJson !== undefined) {
    richDoc = validateRichBodyJson(args.bodyJson);
    messageSource = extractPlainText(richDoc);
    imageStorageIds = collectImageStorageIds(richDoc);
  }
  const {subject, message} = normalizeTicketReminderContent({
    subject: args.subject,
    message: messageSource,
  });

  // Security gate: every inline image MUST reference a confirmed upload OWNED
  // BY THE SENDER. Blocks a forged bodyJson embedding an arbitrary remote host,
  // an unconfirmed/forged storage id, or another user's confirmed upload. Runs
  // before dedup so a rejected send never burns the dedup slot. Throws
  // INVALID_INPUT to match this handler's style.
  if (
    imageStorageIds.length > 0 &&
    !(await areImagesUploadedBy(ctx, imageStorageIds, userId))
  ) {
    throwInvalidInput(
      'Message contains an image that is not a confirmed upload',
    );
  }

  // Render BEFORE the dedup check: the renderer enforces the rendered-size
  // cap, and an over-cap (or unresolved-image) body must fail here, where the
  // admin sees it, without burning the dedup slot. Each page renders the stored
  // document again.
  if (richDoc) {
    renderValidatedRichBody(
      richDoc,
      buildImageUrlMap(
        imageStorageIds,
        resolveEmailApiBaseUrl(resolveSiteUrl()),
      ),
    );
  }

  // 3. Dedup
  const alreadySent = await guardEmailDedup(
    ctx,
    buildTicketReminderDedupKey({userId, eventId: args.eventId, subject}),
  );
  if (alreadySent) {
    return {segment: TICKET_REMINDER_SEGMENT, outcome: 'duplicate'};
  }

  // 4. Rate limit — after dedup so retries see "already sent" not "rate limited"
  await rateLimiter.limit(ctx, 'ticketPurchaseReminder', {
    key: buildTicketReminderRateLimitKey(userId, args.eventId),
    throws: true,
  });

  // 5. Register the inline images as published-in-a-sent-email — the public
  // /api/images route serves ONLY registered images. Commits before the first
  // page runs, so recipients can never open an email whose images are not yet
  // servable.
  await publishEmailImages(ctx, imageStorageIds);

  // 6. Record the send and queue its first page
  const sendId = await ctx.db.insert('ticketReminderSends', {
    eventId: args.eventId,
    adminId: userId,
    subject,
    message,
    // Persist the SANITIZED document, never the raw client string: the raw
    // bodyJson carries preview image URLs, which anyone can open, and any
    // attributes the validator stripped. Neither may outlive the request.
    bodyJson: richDoc ? JSON.stringify(richDoc) : undefined,
    status: 'sending',
    recipientCount: 0,
    sentAt: Date.now(),
  });
  await enqueueTicketReminderPage(ctx, {
    sendId,
    actorId: userId,
    emailedBefore: 0,
    cursor: null,
  });

  return {segment: TICKET_REMINDER_SEGMENT, outcome: 'started'};
}

/**
 * Sends a partial reminder, with its original content, to everyone who qualifies
 * and has not had it. That includes people approved since. Walks the whole
 * audience again; `ticketReminderDeliveries` skips everyone it already emailed.
 * Needs no rate limit for that reason, and only one walk can run at a time
 * because it starts from `partial`.
 */
export async function retryTicketPurchaseReminder(
  ctx: MutationCtx,
  args: {sendId: Id<'ticketReminderSends'>},
): Promise<null> {
  const send = await ctx.db.get('ticketReminderSends', args.sendId);
  if (!send) throwNotFound('Ticket reminder');
  const {userId} = await resolveEditableEventForCaller(
    ctx,
    ctx.db,
    send.eventId,
  );
  if (send.status !== 'partial') return null;

  await ctx.db.patch('ticketReminderSends', send._id, {
    status: 'sending',
    lastFailureError: undefined,
  });
  await enqueueTicketReminderPage(ctx, {
    sendId: send._id,
    actorId: userId,
    emailedBefore: send.recipientCount,
    cursor: null,
  });
  return null;
}
