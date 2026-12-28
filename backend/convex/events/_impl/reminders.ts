import type {Doc, Id} from '../../_generated/dataModel';
import type {MutationCtx, QueryCtx} from '../../_generated/server';
import {batchGetUsers} from '../../lib/batch_utils';
import {ticketPurchaseReminderTemplate} from '../../email/templates';
import {normalizeEmailOrNull} from '../../lib/validation';
import {applicationsByOrganizerStatusQuery} from '../../lib/applications/loaders';
import {enqueueEmailDelivery} from '../../lib/email_delivery_wrapper';
import {communityReplyTo} from '../../lib/email/reply_to';
import {
  buildImageUrlMap,
  collectImageStorageIds,
} from '../../lib/email/rich_text_images';
import {renderValidatedRichBody} from '../../lib/email/rich_text_render';
import type {RichBodyDoc} from '../../lib/email/rich_text_validator';
import {evaluateConsent} from '../../lib/audience/policy';
import {findMarketingPreferenceByUserAndOrganizer} from '../../lib/marketing_emails/preferences';
import {findAddressMarketingPreferenceByEmailAndOrganizer} from '../../lib/marketing_emails/address_preferences';
import {ensureUserMarketingPreferenceForSend} from '../../lib/audience/eager_preference';
import {resolveSiteUrl} from '../../lib/site_url';
import {resolveEmailApiBaseUrl} from '../../lib/public_site_urls';

export interface TicketReminderRecipient {
  userId: Id<'users'>;
  email: string;
  marketingPreference: Doc<'marketingEmailPreferences'> | null;
  /** The send passed as `sendId` already emailed this address. */
  alreadyEmailed: boolean;
}

/**
 * One page of the people a ticket reminder is for: approved applicants who
 * have no completed order for the event and have not opted out.
 *
 * The preview count and the send both use this, so they agree on who
 * qualifies. An address can appear on two pages when accounts share it, so
 * callers dedupe across pages: the count with a set, the send with
 * `ticketReminderDeliveries`.
 */
export async function loadTicketReminderPage(
  ctx: QueryCtx,
  args: {
    event: Pick<Doc<'events'>, '_id' | 'organizerId'>;
    cursor: string | null;
    numItems: number;
    sendId?: Id<'ticketReminderSends'>;
  },
): Promise<{
  recipients: TicketReminderRecipient[];
  isDone: boolean;
  continueCursor: string;
}> {
  const {event, sendId} = args;
  const applications = await applicationsByOrganizerStatusQuery(
    ctx.db,
    event.organizerId,
    'approved',
  ).paginate({cursor: args.cursor, numItems: args.numItems});

  const usersById = await batchGetUsers(
    ctx,
    applications.page.map((application) => application.userId),
  );

  const candidates = await Promise.all(
    [...usersById.values()].map(
      async (user): Promise<TicketReminderRecipient | null> => {
        const email = normalizeEmailOrNull(user.email);
        if (!email) return null;

        const [completedOrder, userPreference, addressPreference, delivery] =
          await Promise.all([
            ctx.db
              .query('ticket_orders')
              .withIndex('by_owner_user_event_state', (q) =>
                q
                  .eq('userId', user._id)
                  .eq('eventId', event._id)
                  .eq('state', 'completed'),
              )
              .first(),
            findMarketingPreferenceByUserAndOrganizer(ctx.db, {
              userId: user._id,
              organizerId: event.organizerId,
            }),
            findAddressMarketingPreferenceByEmailAndOrganizer(ctx.db, {
              email,
              organizerId: event.organizerId,
            }),
            sendId === undefined
              ? null
              : ctx.db
                  .query('ticketReminderDeliveries')
                  .withIndex('by_send_and_email', (q) =>
                    q.eq('sendId', sendId).eq('email', email),
                  )
                  .first(),
          ]);

        if (completedOrder) return null;
        const consents = evaluateConsent(
          {kind: 'marketing-opt-out'},
          {
            globalOptOut: user.globalMarketingOptOut === true,
            userPreference,
            addressPreference,
          },
        );
        if (!consents) return null;

        return {
          userId: user._id,
          email,
          marketingPreference: userPreference,
          alreadyEmailed: delivery !== null,
        };
      },
    ),
  );

  const recipientsByEmail = new Map<string, TicketReminderRecipient>();
  for (const candidate of candidates) {
    if (candidate && !recipientsByEmail.has(candidate.email)) {
      recipientsByEmail.set(candidate.email, candidate);
    }
  }

  return {
    recipients: [...recipientsByEmail.values()],
    isDone: applications.isDone,
    continueCursor: applications.continueCursor,
  };
}

/**
 * Queues one reminder email per recipient and records each address in
 * `ticketReminderDeliveries` in the same transaction, so a page that rolls
 * back leaves no record and a page that commits is never sent twice.
 */
export async function queueTicketPurchaseReminderEmails(
  ctx: MutationCtx,
  args: {
    send: Doc<'ticketReminderSends'>;
    event: Doc<'events'>;
    recipients: readonly TicketReminderRecipient[];
  },
): Promise<void> {
  const {send, event, recipients} = args;
  if (recipients.length === 0) return;

  const organizer = await ctx.db.get('organizers', event.organizerId);
  const siteUrl = resolveSiteUrl();
  const apiSiteUrl = resolveEmailApiBaseUrl(siteUrl);

  let bodyHtml: string | undefined;
  if (send.bodyJson !== undefined) {
    // The send mutation validated this document before storing it.
    const richDoc = JSON.parse(send.bodyJson) as RichBodyDoc;
    bodyHtml = renderValidatedRichBody(
      richDoc,
      buildImageUrlMap(collectImageStorageIds(richDoc), apiSiteUrl),
    );
  }

  await Promise.all(
    recipients.map(async (recipient) => {
      const unsubToken = await ensureUserMarketingPreferenceForSend(ctx.db, {
        userId: recipient.userId,
        organizerId: event.organizerId,
        // Consent already excluded anyone who opted out globally.
        userGlobalOptOut: false,
        existingPreference: recipient.marketingPreference ?? undefined,
      });

      const {html, text, headers} = ticketPurchaseReminderTemplate({
        event,
        organizer: {
          id: event.organizerId,
          name: organizer?.name ?? 'your community',
        },
        message: send.message,
        bodyHtml,
        siteUrl,
        apiSiteUrl,
        unsubToken,
        preferenceCenterUrl: `${siteUrl}/account#email-preferences`,
      });

      await enqueueEmailDelivery(
        ctx,
        {
          to: recipient.email,
          subject: send.subject,
          html,
          text,
          headers,
          replyTo: communityReplyTo(organizer),
        },
        {source: 'event', sourceId: event._id, recipient: recipient.email},
      );
      await ctx.db.insert('ticketReminderDeliveries', {
        sendId: send._id,
        email: recipient.email,
      });
    }),
  );
}
