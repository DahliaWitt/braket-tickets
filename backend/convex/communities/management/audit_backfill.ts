import {v} from 'convex/values';
import type {Doc} from '../../_generated/dataModel';
import {internalQuery, type QueryCtx} from '../../_generated/server';
import {auditLogMetadataValidator, auditUserName} from '../../lib/audit_log';

/**
 * One-time move of recent `adminAuditLogs` rows into the `auditLog` component.
 * `Events.record` always stamps the current time, and `migrations.define` can't
 * write to a component's tables. `convex import` can, and it keeps when each
 * action happened. Steps:
 * docs/runbooks/convex-backend.md, "Audit log move". Delete this file and the
 * table once it has run on dev and production.
 */
const PAGE_SIZE = 200;

type Names = {event: string; person: string; link: string; community: string};

/**
 * Actions missing here are left behind on purpose, because the new log does not
 * record them either: check-ins, account events, invite link redemptions,
 * announcements the system sent or cancelled by itself, and membership repairs.
 * `trust_link_cascade_deleted` rows belong to a community that no longer exists.
 */
const SUMMARIES: Record<string, (names: Names) => string> = {
  'admin_invite.cancel': () => 'Cancelled an admin invite',
  'admin_invite.create': () => 'Sent an admin invite',
  'admin_invite.redeem': () => 'Accepted an admin invite',
  'application.reinstate': (n) => `Reinstated ${n.person}'s membership`,
  'application.review': (n) => `Reviewed ${n.person}'s application`,
  'application.revoke': (n) => `Revoked ${n.person}'s membership`,
  'community_admin.grant': (n) => `Made ${n.person} an admin`,
  'community_admin.revoke': (n) => `Removed ${n.person} as an admin`,
  'community_scanner.grant': (n) => `Made ${n.person} door staff`,
  'community_scanner.revoke': (n) => `Removed ${n.person} from door staff`,
  'event.broadcast-email.send.all_holders': (n) =>
    `Emailed ticket holders of ${n.event}`,
  'event.create': (n) => `Created ${n.event}`,
  'event.delete': (n) => `Deleted ${n.event}`,
  'event.organizer_reassign.from': (n) =>
    `Moved ${n.event} to another community`,
  'event.organizer_reassign.to': (n) =>
    `Moved ${n.event} here from another community`,
  'event.reminder-email.send.approved_no_ticket': (n) =>
    `Emailed a ticket reminder for ${n.event}`,
  'event.update': (n) => `Updated ${n.event}`,
  event_roster_exported: (n) => `Exported the attendee list for ${n.event}`,
  'guest.add': (n) => `Added a guest to ${n.event}`,
  'guest.import': (n) => `Imported guests for ${n.event}`,
  'guest.update': (n) => `Updated a guest for ${n.event}`,
  'imported_tickets.batch_remove': (n) =>
    `Removed imported tickets from ${n.event}`,
  'imported_tickets.import': (n) => `Imported tickets for ${n.event}`,
  'imported_tickets.redact': (n) => `Redacted imported tickets for ${n.event}`,
  'imported_tickets.remove': (n) =>
    `Removed an imported ticket from ${n.event}`,
  'magic_link.create': (n) => `Created ${n.link}`,
  'magic_link.delete': (n) => `Deleted ${n.link}`,
  'magic_link.disable': (n) => `Disabled ${n.link}`,
  'magic_link.pause': (n) => `Paused ${n.link}`,
  'magic_link.resume': (n) => `Resumed ${n.link}`,
  'marketing_email.cancelled': (n) =>
    `Cancelled the announcement for ${n.event}`,
  'marketing_email.scheduled': (n) =>
    `Scheduled an announcement for ${n.event}`,
  'organizer.cascadeUnpublishEvents': () =>
    'Unpublished events by moving the community to draft',
  'organizer.cleanupOrphanedAnswers': () =>
    'Removed answers to deleted questions',
  'organizer.setPlatformOrganizer:false': () =>
    'Stopped this being the platform community',
  'organizer.setPlatformOrganizer:true': () =>
    'Made this the platform community',
  'organizer.update': () => 'Updated community settings',
  'payment.force-refund-all': (n) => `Refunded a full order for ${n.event}`,
  'payment.refund': (n) => `Refunded an order for ${n.event}`,
  'ticket.check-in.revert': (n) => `Undid a check-in for ${n.event}`,
  'ticket.refund': (n) => `Refunded a ticket for ${n.event}`,
  trust_link_created: (n) => `Started trusting members of ${n.community}`,
  trust_link_revoked: (n) => `Stopped trusting members of ${n.community}`,
  'user.revoke': (n) => `Revoked ${n.person}'s membership`,
};

async function toComponentRow(ctx: QueryCtx, log: Doc<'adminAuditLogs'>) {
  const summarize = Object.hasOwn(SUMMARIES, log.action)
    ? SUMMARIES[log.action]
    : undefined;
  if (!summarize || !log.organizerId) return [];

  const [event, application, link, community] = await Promise.all([
    log.eventId ? ctx.db.get('events', log.eventId) : null,
    log.applicationId ? ctx.db.get('applications', log.applicationId) : null,
    log.magicLinkId ? ctx.db.get('magic_links', log.magicLinkId) : null,
    log.trustedOrganizerId
      ? ctx.db.get('organizers', log.trustedOrganizerId)
      : null,
  ]);
  const personId = log.targetUserId ?? application?.userId;
  // A community keeps no access to an event it moved away, so its entries must
  // not show the title the new community gave it.
  const eventTitle =
    event && event.organizerId !== log.organizerId
      ? undefined
      : (event?.title ?? log.deletedEventName);
  // The old log named the inviter here, not the person who accepted.
  const actorId =
    log.action === 'admin_invite.redeem' && log.targetUserId
      ? log.targetUserId
      : log.adminId;

  return [
    {
      subjectRef: log.organizerId,
      type: log.action,
      actorRef: actorId,
      // `convex import` does not check this. It marks the moved rows, so a
      // second import can be spotted and undone.
      idempotencyKey: `adminAuditLogs:${log._id}`,
      metadata: {
        actorName: await auditUserName(ctx, actorId),
        summary: summarize({
          event: eventTitle ? `event "${eventTitle}"` : 'an event',
          person: personId ? await auditUserName(ctx, personId) : 'a member',
          link: link?.label ? `invite link "${link.label}"` : 'an invite link',
          community: community ? `"${community.name}"` : 'a deleted community',
        }),
        ...(event ? {eventId: event._id} : {}),
      },
      createdAt: log._creationTime,
    },
  ];
}

export const exportPage = internalQuery({
  args: {since: v.number(), cursor: v.union(v.string(), v.null())},
  returns: v.object({
    rows: v.array(
      v.object({
        subjectRef: v.string(),
        type: v.string(),
        actorRef: v.string(),
        idempotencyKey: v.string(),
        metadata: auditLogMetadataValidator,
        createdAt: v.number(),
      }),
    ),
    continueCursor: v.string(),
    isDone: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const {page, continueCursor, isDone} = await ctx.db
      .query('adminAuditLogs')
      .withIndex('by_creation_time', (q) => q.gte('_creationTime', args.since))
      .paginate({cursor: args.cursor, numItems: PAGE_SIZE});
    const rows = await Promise.all(page.map((log) => toComponentRow(ctx, log)));
    return {rows: rows.flat(), continueCursor, isDone};
  },
});
