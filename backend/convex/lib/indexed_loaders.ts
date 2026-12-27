import type {Doc, Id} from '../_generated/dataModel';
import type {DatabaseReader} from '../_generated/server';
import {collectAllQueryUnsafe} from './query_scan';
import {digestBearerToken} from './token_digests';

type QueryDb = Pick<DatabaseReader, 'query'>;

export function ticketsByGuestSessionQuery(
  db: QueryDb,
  guestSessionId: Id<'guest_sessions'>,
) {
  return db
    .query('tickets')
    .withIndex('by_guestSession', (q) =>
      q.eq('guestSessionId', guestSessionId),
    );
}

export async function loadAllTicketsByGuestSession(
  db: QueryDb,
  guestSessionId: Id<'guest_sessions'>,
): Promise<Array<Doc<'tickets'>>> {
  // Deliberate full scan: scoped to one ephemeral guest_sessions row (24h
  // lifetime, per-event ticket cap); account migration must transfer every
  // ticket owned by the session so none are orphaned.
  return await collectAllQueryUnsafe(
    ticketsByGuestSessionQuery(db, guestSessionId),
  );
}

export function ticketOrdersByGuestSessionQuery(
  db: QueryDb,
  guestSessionId: Id<'guest_sessions'>,
) {
  return db
    .query('ticket_orders')
    .withIndex('by_owner_guest_event_state', (q) =>
      q.eq('guestSessionId', guestSessionId),
    );
}

export async function loadAllTicketOrdersByGuestSession(
  db: QueryDb,
  guestSessionId: Id<'guest_sessions'>,
): Promise<Array<Doc<'ticket_orders'>>> {
  // Deliberate full scan: scoped to one ephemeral guest_sessions row; account
  // migration must transfer every order owned by the session so ownership and
  // order history stay consistent with migrated tickets.
  return await collectAllQueryUnsafe(
    ticketOrdersByGuestSessionQuery(db, guestSessionId),
  );
}

export function magicLinkRedemptionsByGuestSessionQuery(
  db: QueryDb,
  guestSessionId: Id<'guest_sessions'>,
) {
  return db
    .query('magic_link_redemption_log')
    .withIndex('by_guestSession', (q) =>
      q.eq('guestSessionId', guestSessionId),
    );
}

export async function loadAllMagicLinkRedemptionsByGuestSession(
  db: QueryDb,
  guestSessionId: Id<'guest_sessions'>,
): Promise<Array<Doc<'magic_link_redemption_log'>>> {
  // Deliberate full scan: scoped to one ephemeral guest_sessions row (bounded
  // by the magic links redeemed during that session); callers require the full
  // redemption set for that session.
  return await collectAllQueryUnsafe(
    magicLinkRedemptionsByGuestSessionQuery(db, guestSessionId),
  );
}

export function magicLinkRedemptionsByMagicLinkQuery(
  db: QueryDb,
  linkId: Id<'magic_links'>,
) {
  return db
    .query('magic_link_redemption_log')
    .withIndex('by_magicLink', (q) => q.eq('magicLinkId', linkId));
}

export async function loadAllMagicLinkRedemptionsByMagicLink(
  db: QueryDb,
  linkId: Id<'magic_links'>,
): Promise<Array<Doc<'magic_link_redemption_log'>>> {
  // Deliberate full scan: scoped to one magic_links row (bounded by
  // maxRedemptions and link lifetime); admin stats need the exact redemption
  // count and latest redeemedAt timestamp across all redemptions of the link.
  return await collectAllQueryUnsafe(
    magicLinkRedemptionsByMagicLinkQuery(db, linkId),
  );
}

export async function loadAllMagicLinksByOrganizer(
  db: QueryDb,
  organizerId: Id<'organizers'>,
): Promise<Array<Doc<'magic_links'>>> {
  // Deliberate full scan: the magic_links set per organizer is bounded by the
  // 20-active-links-per-creator limit (see lib/magic_links/creation.ts) times
  // the community's admin count, plus soft-deleted history. Both read models
  // (active and past) need the full set to filter in memory — the
  // by_organizerId index does not discriminate on status, and splitting into
  // bounded active/past queries would require a new by_organizerId_and_status
  // index for no real gain at this scale.
  return await collectAllQueryUnsafe(
    db
      .query('magic_links')
      .withIndex('by_organizerId', (q) => q.eq('organizerId', organizerId)),
  );
}

export function magicLinkByTokenQuery(db: QueryDb, token: string) {
  return db
    .query('magic_links')
    .withIndex('by_token', (q) => q.eq('token', token));
}

export function magicLinkByTokenDigestQuery(db: QueryDb, tokenDigest: string) {
  return db
    .query('magic_links')
    .withIndex('by_tokenDigest', (q) => q.eq('tokenDigest', tokenDigest));
}

export async function loadFirstMagicLinkByToken(
  db: QueryDb,
  token: string,
): Promise<Doc<'magic_links'> | null> {
  const tokenDigest = await digestBearerToken('magic_link', token);
  return (
    (await magicLinkByTokenDigestQuery(db, tokenDigest).first()) ??
    (await magicLinkByTokenQuery(db, token).first())
  );
}
