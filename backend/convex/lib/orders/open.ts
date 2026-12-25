import {internal} from '../../_generated/api';
import type {Doc, Id} from '../../_generated/dataModel';
import type {MutationCtx, QueryCtx} from '../../_generated/server';
import {
  canPurchaseEvent,
  canPurchaseResaleForUser,
  canPurchaseTicketTier,
} from '../../lib/access/purchase';
import type {CallerIdentity} from '../../lib/caller_identity';
import {
  DEFAULT_CURRENCY,
  ORDER_HOLD_EXPIRATION_MS,
  ORDER_RELEASE_GRACE_MS,
} from '../../lib/constants';
import {
  assertValidListingTransition,
  buildAcquirePatch,
  isPendingResaleListingStatus,
} from '../../lib/resale_listing_transitions';
import {
  ACTIVE_TICKET_STATUSES,
  isUnresolvedCheckoutSessionOrder,
  LEGACY_SESSION_RECONCILE_WINDOW_MS,
  type TicketOrderKind,
  type TicketTierId,
} from '../../lib/validators/ticketing';
import {findEventTicketTier} from '../events/ticket_tiers';
import {listGuestSessionsByEmail} from '../guest_sessions/lifecycle';
import {validateTierPricing} from '../payments/pricing';
import {
  isSellableResaleTicket,
  RESALE_LISTING_SCAN_LIMIT,
} from '../resale/helpers';
import {getOrganizerChargeReadiness} from '../stripe_connect_state';
import {throwPaymentAppError} from '../payment_errors';
import {collectAllQueryUnsafe} from '../query_scan';
import {
  assertPositiveInteger,
  assertPurchasableEvent,
  getOwnerFieldsForInsert,
  throwOrderError,
} from './access';
import {
  getRemainingPrimaryInventory,
  reservePrimaryInventoryHold,
  requireEventWithInventory,
} from './inventory';
import {
  type OrderOwnerKey,
  cleanupExpiredOpenOrdersForOwnerAndEvent,
  requireCheckoutReconciliation,
  listOpenOrdersForOwnerAndEvent,
  releaseOpenOrder,
} from './release';
import {assertOrderTrustMetadata} from './trust';

/**
 * Snapshot the connected account id for a direct-charge order, or
 * `undefined` when the event is platform-owned or the organizer has not
 * connected Stripe yet. Stored on `ticket_orders.connectedAccountId` so
 * downstream refund / sync / ledger paths can route through the correct
 * account without re-querying the organizer.
 *
 * Platform-owned events resolve to `undefined` even if the organizer row
 * carries a `stripeConnectedAccountId`: the charge path for platform
 * events intentionally uses the platform account.
 */
async function resolveOrderConnectedAccountId(
  db: MutationCtx['db'],
  event: Doc<'events'>,
): Promise<string | undefined> {
  const organizer = await db.get('organizers', event.organizerId);
  if (!organizer || organizer.isPlatformOrganizer) {
    return undefined;
  }
  return organizer.stripeConnectedAccountId;
}

async function assertPaidEventPaymentReady(
  db: MutationCtx['db'],
  event: Doc<'events'>,
  amountCents: number,
): Promise<void> {
  if (amountCents <= 0) {
    return;
  }

  const organizer = await db.get('organizers', event.organizerId);
  const readiness = getOrganizerChargeReadiness(organizer);
  if (!readiness.ok) {
    const message =
      readiness.code === 'ORGANIZER_STRIPE_NOT_CONNECTED'
        ? 'Organizer has not connected a Stripe account.'
        : readiness.code === 'ORGANIZER_STRIPE_CHARGES_DISABLED'
          ? 'Organizer Stripe account is not enabled for charges yet.'
          : 'Organizer Stripe account onboarding is incomplete.';
    throwOrderError(readiness.code, message);
  }
}

export type LatestPaidOrderSummary = {
  orderId: Id<'ticket_orders'>;
  quantity: number;
  completedAt: number;
};

// Deliberate exact full read of a single owner's active (`valid` / `used`)
// tickets for one event via `collectAllQueryUnsafe`:
// - Refunded and expired tickets (the unbounded history) are excluded by the
//   active-status indexes.
// - `events.maxTicketsPerUser` has no 200-ticket ceiling, so truncating this
//   read would silently undercount ownership or hide an older paid ticket
//   behind newer free tickets.
export async function listActiveTicketsForEvent(
  db: Pick<QueryCtx['db'], 'query'>,
  owner: OrderOwnerKey | {type: 'email'; email: string},
  eventId: Id<'events'>,
) {
  const tickets: Doc<'tickets'>[] = [];
  for (const status of ACTIVE_TICKET_STATUSES) {
    const query = db.query('tickets');
    const active =
      owner.type === 'user'
        ? query.withIndex('by_user_event_status', (q) =>
            q
              .eq('userId', owner.userId)
              .eq('eventId', eventId)
              .eq('status', status),
          )
        : owner.type === 'guest'
          ? query.withIndex('by_guestSession_event_status', (q) =>
              q
                .eq('guestSessionId', owner.guestSessionId)
                .eq('eventId', eventId)
                .eq('status', status),
            )
          : query.withIndex('by_guestEmail_event_status', (q) =>
              q
                .eq('guestEmailLower', owner.email)
                .eq('eventId', eventId)
                .eq('status', status),
            );
    const batch = await collectAllQueryUnsafe(active);
    tickets.push(...batch);
  }
  return tickets;
}

// An email alone never authorizes access to another guest session's purchases.
export async function findLatestActivePaidOrder(
  db: QueryCtx['db'],
  owner: OrderOwnerKey,
  eventId: Id<'events'>,
  tickets: Doc<'tickets'>[],
): Promise<LatestPaidOrderSummary | null> {
  const ids = [
    ...new Set(
      tickets.flatMap((ticket) => (ticket.orderId ? [ticket.orderId] : [])),
    ),
  ];
  let latest: LatestPaidOrderSummary | null = null;
  // Even events with unusually high limits stay below the concurrent I/O cap.
  for (let start = 0; start < ids.length; start += 50) {
    const orders = await Promise.all(
      ids.slice(start, start + 50).map((id) => db.get('ticket_orders', id)),
    );
    for (const order of orders) {
      if (
        !order ||
        order.eventId !== eventId ||
        order.state !== 'completed' ||
        order.amountCents <= 0
      )
        continue;
      if (
        owner.type === 'user'
          ? order.userId !== owner.userId
          : order.guestSessionId !== owner.guestSessionId
      )
        continue;
      const completedAt = order.completedAt ?? order._creationTime;
      if (
        !latest ||
        completedAt > latest.completedAt ||
        (completedAt === latest.completedAt && order._id > latest.orderId)
      ) {
        latest = {orderId: order._id, quantity: order.quantity, completedAt};
      }
    }
  }
  return latest;
}

const EARLIER_SESSION_SCAN_LIMIT = 100;

// Open sessions are handled by reservation cleanup and supersession. A local
// release alone does not prove that Stripe stopped accepting payment.
async function checkEarlierSessions(
  db: MutationCtx['db'],
  owner: OrderOwnerKey,
  eventId: Id<'events'>,
  now: number,
) {
  for (const state of ['needs_review', 'active', undefined] as const) {
    const after =
      state === undefined ? now - LEGACY_SESSION_RECONCILE_WINDOW_MS : 0;
    const query = db.query('ticket_orders');
    const released =
      owner.type === 'user'
        ? query.withIndex('by_owner_user_event_sessionState', (q) =>
            q
              .eq('userId', owner.userId)
              .eq('eventId', eventId)
              .eq('stripeCheckoutSessionState', state)
              .eq('state', 'released')
              .gt('expiresAt', after),
          )
        : query.withIndex('by_owner_guest_event_sessionState', (q) =>
            q
              .eq('guestSessionId', owner.guestSessionId)
              .eq('eventId', eventId)
              .eq('stripeCheckoutSessionState', state)
              .eq('state', 'released')
              .gt('expiresAt', after),
          );
    const rows = await released.order('desc').take(EARLIER_SESSION_SCAN_LIMIT);
    for (const order of rows) {
      if (order.stripeCheckoutSessionId) requireCheckoutReconciliation(order);
    }
    if (rows.length === EARLIER_SESSION_SCAN_LIMIT) {
      throwOrderError(
        'INVALID_STATE',
        'Could not verify earlier checkout sessions. Please contact support before paying again.',
      );
    }
  }
}

/**
 * Blocks a paid checkout open when the buyer already has a completed paid order
 * on this event that the selector has not yet shown. Protects both
 * stale retries after a confirmation hiccup and concurrent tabs from silently
 * opening a second charge.
 */
async function assertAcknowledgedExistingPaidOrder(
  db: MutationCtx['db'],
  owner: OrderOwnerKey,
  eventId: Id<'events'>,
  acknowledgedPaidOrderId: Id<'ticket_orders'> | undefined,
): Promise<void> {
  await checkEarlierSessions(db, owner, eventId, Date.now());
  const tickets = await listActiveTicketsForEvent(db, owner, eventId);
  const latestPaid = await findLatestActivePaidOrder(
    db,
    owner,
    eventId,
    tickets,
  );
  if (!latestPaid || acknowledgedPaidOrderId === latestPaid.orderId) {
    return;
  }

  throwPaymentAppError(
    'EXISTING_PAID_ORDER',
    'You already purchased tickets for this event. Refresh to view your tickets before buying more.',
    {
      orderId: latestPaid.orderId,
      quantity: latestPaid.quantity,
      completedAt: latestPaid.completedAt,
    },
  );
}

function getOwnerKey(identity: CallerIdentity): OrderOwnerKey {
  return identity.type === 'user'
    ? {type: 'user', userId: identity.userId}
    : {type: 'guest', guestSessionId: identity.guestSessionId};
}

function isEquivalentOpenOrder(
  order: Pick<
    Doc<'ticket_orders'>,
    'kind' | 'quantity' | 'tier' | 'amountCents' | 'resaleListingId'
  >,
  args: {
    kind: Doc<'ticket_orders'>['kind'];
    quantity: number;
    tier: TicketTierId;
    amountCents: number;
    resaleListingId?: Id<'resale_listings'>;
  },
): boolean {
  return (
    order.kind === args.kind &&
    order.quantity === args.quantity &&
    order.tier === args.tier &&
    order.amountCents === args.amountCents &&
    order.resaleListingId === args.resaleListingId
  );
}

async function countActiveOwnedTicketsForEvent(
  db: MutationCtx['db'],
  owner: OrderOwnerKey,
  eventId: Id<'events'>,
  guestEmailLower?: string,
): Promise<number> {
  if (owner.type === 'user')
    return (await listActiveTicketsForEvent(db, owner, eventId)).length;
  const email =
    guestEmailLower ??
    (await db.get('guest_sessions', owner.guestSessionId))?.email;
  if (!email)
    return (await listActiveTicketsForEvent(db, owner, eventId)).length;

  // Issued tickets retain the email after session cleanup. Surviving sessions
  // also cover legacy tickets issued before the email snapshot was added.
  const byEmail = await listActiveTicketsForEvent(
    db,
    {type: 'email', email},
    eventId,
  );
  const counted = new Set(byEmail.map((ticket) => ticket._id));
  const sessions = await listGuestSessionsByEmail(db, email);
  for (const session of sessions) {
    const tickets = await listActiveTicketsForEvent(
      db,
      {type: 'guest', guestSessionId: session._id},
      eventId,
    );
    for (const ticket of tickets) counted.add(ticket._id);
  }
  return counted.size;
}

/**
 * Sums the quantities of live or payment-pending open orders that the same guest email holds
 * for this event through OTHER guest sessions. Re-entering an email mints a
 * concurrent session, and each session's open order is superseded only for
 * that session, so without this count two devices could each open a hold up
 * to `maxTicketsPerUser` and both complete. The scan reads at most 50 open
 * rows (expired ones included until their scheduled expire runs); each order
 * schedules its own expire, so the open set stays small.
 */
async function countOtherSessionOpenOrderQuantityForEmail(
  db: MutationCtx['db'],
  owner: Extract<OrderOwnerKey, {type: 'guest'}>,
  emailLower: string,
  eventId: Id<'events'>,
  now: number,
): Promise<number> {
  const orders = await db
    .query('ticket_orders')
    .withIndex('by_guestEmail_event_state', (q) =>
      q
        .eq('guestEmailLower', emailLower)
        .eq('eventId', eventId)
        .eq('state', 'open'),
    )
    .take(50);
  let quantity = 0;
  for (const order of orders) {
    if (order.guestSessionId === owner.guestSessionId) continue;
    if (order.expiresAt <= now && !isUnresolvedCheckoutSessionOrder(order, now))
      continue;
    quantity += order.quantity;
  }
  return quantity;
}

export async function assertLateOrderTicketLimit(
  db: MutationCtx['db'],
  order: Doc<'ticket_orders'>,
  event: Doc<'events'>,
  now: number,
) {
  const owner: OrderOwnerKey = order.userId
    ? {type: 'user', userId: order.userId}
    : {type: 'guest', guestSessionId: order.guestSessionId!};
  const email =
    owner.type === 'guest'
      ? (order.guestEmailLower ??
        (
          await db.get('guest_sessions', owner.guestSessionId)
        )?.email.toLowerCase())
      : undefined;
  const owned = await countActiveOwnedTicketsForEvent(
    db,
    owner,
    event._id,
    email,
  );
  const holds = await listOpenOrdersForOwnerAndEvent(db, owner, event._id);
  let reserved = 0;
  for (const hold of holds) {
    if (hold.expiresAt > now || isUnresolvedCheckoutSessionOrder(hold, now))
      reserved += hold.quantity;
  }
  if (owner.type === 'guest' && email) {
    reserved += await countOtherSessionOpenOrderQuantityForEmail(
      db,
      owner,
      email,
      event._id,
      now,
    );
  }
  assertTicketLimit(
    owned,
    order.quantity,
    event.maxTicketsPerUser ?? 4,
    reserved,
  );
}

function assertTicketLimit(
  alreadyOwned: number,
  requestedQuantity: number,
  maxPerUser: number,
  heldElsewhere = 0,
): void {
  if (alreadyOwned + requestedQuantity > maxPerUser) {
    throwOrderError(
      'TICKET_LIMIT_EXCEEDED',
      `This event allows up to ${maxPerUser} ${maxPerUser === 1 ? 'ticket' : 'tickets'} per person.`,
    );
  }
  if (alreadyOwned + heldElsewhere + requestedQuantity > maxPerUser) {
    // Distinct code so the buyer sees why (another device's hold) and how to
    // get out (the emailed resume link, or the hold expiring).
    throwOrderError(
      'HELD_IN_OTHER_CHECKOUT',
      `Maximum ${maxPerUser} tickets per user. Some are on hold in another checkout for this email.`,
    );
  }
}

/**
 * Event and tier gate for every open, including one that hands back an
 * existing hold, plus the resale gate for a resale open. Returns the trust to
 * record on the order: where a public event narrows to vetted buyers (a
 * vetted-only tier, or any resale on an event that has one), the buyer's real
 * source instead of `open_access`.
 */
async function requirePrimaryPurchaseAccessForOrder(
  ctx: MutationCtx,
  identity: CallerIdentity,
  event: Doc<'events'>,
  tierId: TicketTierId,
  kind: TicketOrderKind,
): Promise<{
  trustSource: Doc<'ticket_orders'>['trustSource'];
  trustViaOrganizerId?: Id<'organizers'>;
}> {
  const eventAccess = await canPurchaseEvent(ctx, identity, event);
  if (!eventAccess.allowed) {
    if (identity.type === 'guest') {
      throwOrderError(
        'FORBIDDEN',
        'Guest checkout is only available for fully public events',
      );
    }
    throwOrderError(
      'FORBIDDEN',
      'You must be approved through the community vetting process to purchase tickets for this event',
    );
  }

  const tier = findEventTicketTier(event, tierId);
  const tierAccess = await canPurchaseTicketTier(
    ctx,
    identity,
    event,
    tier,
    eventAccess,
  );
  if (!tierAccess.allowed) {
    throwOrderError(
      'TIER_VETTED_ONLY',
      'This tier is for vetted community members only',
    );
  }
  const access =
    kind === 'resale'
      ? await canPurchaseResaleForUser(
          ctx,
          identity.type === 'user' ? identity.userId : null,
          event,
          tierAccess,
        )
      : tierAccess;
  if (!access.allowed) {
    throwOrderError(
      'RESALE_VETTED_ONLY',
      'Resale tickets for this event are for vetted community members only',
    );
  }

  return {
    trustSource: access.source,
    trustViaOrganizerId:
      access.source === 'shared' ? access.viaOrganizerId : undefined,
  };
}

async function findEligibleResaleListing(
  db: MutationCtx['db'],
  args: {
    eventId: Id<'events'>;
    buyerUserId: Id<'users'>;
    tier: TicketTierId;
  },
): Promise<{
  listing: Doc<'resale_listings'>;
  sellerTicket: Doc<'tickets'>;
} | null> {
  // Bound the scan to the shared candidate window. If none match, the caller
  // throws `LISTING_UNAVAILABLE` instead of iterating unbounded history.
  const listings = await db
    .query('resale_listings')
    .withIndex('by_event_status', (q) =>
      q.eq('eventId', args.eventId).eq('status', 'listed'),
    )
    .take(RESALE_LISTING_SCAN_LIMIT);

  for (const listing of listings) {
    if (listing.sellerId === args.buyerUserId) {
      continue;
    }

    const sellerTicket = await db.get('tickets', listing.ticketId);
    if (!isSellableResaleTicket(listing, sellerTicket)) {
      continue;
    }
    if (sellerTicket.tier !== args.tier) {
      continue;
    }

    return {listing, sellerTicket};
  }

  return null;
}

/**
 * Find an existing open resale order this buyer can resume on retry.
 *
 * A buyer who re-enters resale checkout (page reload, or a client retry after
 * a transient failure) must be able to resume the hold they already own rather
 * than be rejected with `LISTING_UNAVAILABLE`. Their own in-flight order keeps
 * the sole listing in `pending`, so `findEligibleResaleListing` — which scans
 * only `listed` rows — would otherwise find nothing and the throw would fire
 * before any idempotent return. This mirrors the primary flow's dedup
 * (`openPrimaryOrderState`), which returns the caller's equivalent open order
 * before creating a new hold.
 *
 * Returns the matching order only when its listing is still `pending`, still
 * pinned to this exact order (`pendingOrderId`), and still held by this buyer
 * (`buyerId`). Orders whose args no longer match (different tier / amount) or
 * whose listing has since been reopened fall through, so they are superseded
 * by the normal acquire path instead of resumed.
 */
async function findResumableResaleOrder(
  db: MutationCtx['db'],
  existingOrders: Array<Doc<'ticket_orders'>>,
  args: {
    buyerUserId: Id<'users'>;
    tier: TicketTierId;
    amountCents: number;
  },
): Promise<Doc<'ticket_orders'> | null> {
  for (const order of existingOrders) {
    if (order.kind !== 'resale' || !order.resaleListingId) {
      continue;
    }
    if (
      !isEquivalentOpenOrder(order, {
        kind: 'resale',
        quantity: 1,
        tier: args.tier,
        amountCents: args.amountCents,
        resaleListingId: order.resaleListingId,
      })
    ) {
      continue;
    }

    const listing = await db.get('resale_listings', order.resaleListingId);
    if (
      listing &&
      isPendingResaleListingStatus(listing.status) &&
      listing.pendingOrderId === order._id &&
      listing.buyerId === args.buyerUserId
    ) {
      return order;
    }
  }

  return null;
}

export async function openPrimaryOrderState(
  ctx: MutationCtx,
  args: {
    identity: CallerIdentity;
    eventId: Id<'events'>;
    quantity: number;
    tier: TicketTierId;
    amountCents: number;
    now?: number;
    /**
     * ToS assent evidence for guest purchases (BRA-455). Server-derived only
     * — callers must never pass a client-supplied timestamp or version.
     * Signed-in callers omit these; evidence is account-level for them.
     */
    tosAcceptedAt?: number;
    tosVersion?: string;
    /**
     * Client idempotency key for free-ticket claims. Stored on the order so a
     * retry of the same claim attempt can replay it instead of issuing a new
     * ticket. Omitted for paid checkout opens.
     */
    idempotencyKey?: string;
    /**
     * Latest active paid order the client already displayed to the buyer for
     * this event. Paid opens fail with `EXISTING_PAID_ORDER` if a newer active
     * paid order exists on the server.
     */
    acknowledgedPaidOrderId?: Id<'ticket_orders'>;
  },
): Promise<Doc<'ticket_orders'>> {
  assertPositiveInteger(args.quantity, 'Quantity');

  const now = args.now ?? Date.now();
  const owner = getOwnerKey(args.identity);
  const existingOrders = await cleanupExpiredOpenOrdersForOwnerAndEvent(
    ctx,
    owner,
    args.eventId,
    now,
  );

  const {event} = await requireEventWithInventory({db: ctx.db}, args.eventId);
  assertPurchasableEvent(event);

  const trust = await requirePrimaryPurchaseAccessForOrder(
    ctx,
    args.identity,
    event,
    args.tier,
    'primary',
  );
  assertOrderTrustMetadata(trust);

  if (args.amountCents > 0) {
    await assertAcknowledgedExistingPaidOrder(
      ctx.db,
      owner,
      args.eventId,
      args.acknowledgedPaidOrderId,
    );
  }

  for (const order of existingOrders) {
    if (
      isEquivalentOpenOrder(order, {
        kind: 'primary',
        quantity: args.quantity,
        tier: args.tier,
        amountCents: args.amountCents,
      })
    ) {
      if (args.amountCents === 0) {
        // Re-verify price, stop-sales, and per-user limits before reusing a
        // pre-existing $0 hold for a free claim.
        const currentTier = validateTierPricing(event, {
          tier: args.tier,
          totalAmount: args.amountCents,
          quantity: args.quantity,
          errorCode: 'PRICE_MISMATCH',
        });
        if (currentTier.salesStopped === true) {
          throwOrderError(
            'TIER_NOT_ON_SALE',
            `Sales have ended for the ${currentTier.name} tier`,
          );
        }
        const maxPerUser = event.maxTicketsPerUser ?? 4;
        const activeTicketCount = await countActiveOwnedTicketsForEvent(
          ctx.db,
          owner,
          args.eventId,
        );
        assertTicketLimit(activeTicketCount, args.quantity, maxPerUser);
      }
      // If a free claim dedups onto a pre-existing open hold, persist the
      // claim's idempotency key so the completed order remains discoverable on
      // retry. Without this, a retry would miss the key and double-issue.
      if (
        args.idempotencyKey !== undefined &&
        order.idempotencyKey !== args.idempotencyKey
      ) {
        await ctx.db.patch('ticket_orders', order._id, {
          idempotencyKey: args.idempotencyKey,
        });
        return {...order, idempotencyKey: args.idempotencyKey};
      }
      return order;
    }
  }

  const pricedTier = validateTierPricing(event, {
    tier: args.tier,
    totalAmount: args.amountCents,
    quantity: args.quantity,
    errorCode: 'PRICE_MISMATCH',
  });
  await assertPaidEventPaymentReady(ctx.db, event, args.amountCents);

  const maxPerUser = event.maxTicketsPerUser ?? 4;
  const activeTicketCount = await countActiveOwnedTicketsForEvent(
    ctx.db,
    owner,
    args.eventId,
  );
  const otherSessionHeldCount =
    owner.type === 'guest' && args.identity.type === 'guest'
      ? await countOtherSessionOpenOrderQuantityForEmail(
          ctx.db,
          owner,
          args.identity.email.toLowerCase(),
          args.eventId,
          now,
        )
      : 0;
  assertTicketLimit(
    activeTicketCount,
    args.quantity,
    maxPerUser,
    otherSessionHeldCount,
  );

  const expiresAt = now + ORDER_HOLD_EXPIRATION_MS;
  const connectedAccountId = await resolveOrderConnectedAccountId(
    ctx.db,
    event,
  );

  for (const order of existingOrders) {
    await releaseOpenOrder(ctx.db, order, 'superseded', now);
  }

  await reservePrimaryInventoryHold(
    {db: ctx.db},
    {event, tierId: args.tier, quantity: args.quantity},
  );

  const orderId = await ctx.db.insert('ticket_orders', {
    ...getOwnerFieldsForInsert(args.identity),
    // Durable buyer-email snapshot for guest orders: completion copies it onto
    // the issued tickets, which anchors the per-email cap even when the guest
    // session row is gone by the time payment settles.
    ...(args.identity.type === 'guest'
      ? {guestEmailLower: args.identity.email.toLowerCase()}
      : {}),
    eventId: args.eventId,
    kind: 'primary',
    quantity: args.quantity,
    tier: args.tier,
    tierPricingKind: pricedTier.pricing.kind,
    amountCents: args.amountCents,
    currency: DEFAULT_CURRENCY,
    state: 'open',
    expiresAt,
    trustSource: trust.trustSource,
    trustViaOrganizerId: trust.trustViaOrganizerId,
    ...(connectedAccountId !== undefined ? {connectedAccountId} : {}),
    ...(args.tosAcceptedAt !== undefined
      ? {tosAcceptedAt: args.tosAcceptedAt}
      : {}),
    ...(args.tosVersion !== undefined ? {tosVersion: args.tosVersion} : {}),
    ...(args.idempotencyKey !== undefined
      ? {idempotencyKey: args.idempotencyKey}
      : {}),
  });

  await ctx.scheduler.runAfter(
    Math.max(0, expiresAt - now + ORDER_RELEASE_GRACE_MS),
    internal.orders.core.expire,
    {orderId},
  );

  const order = await ctx.db.get('ticket_orders', orderId);
  if (!order) {
    throwOrderError(
      'INVALID_STATE',
      'Order could not be loaded after creation',
    );
  }
  return order;
}

export async function openResaleOrderState(
  ctx: MutationCtx,
  args: {
    identity: CallerIdentity;
    eventId: Id<'events'>;
    tier: TicketTierId;
    amountCents: number;
    now?: number;
    acknowledgedPaidOrderId?: Id<'ticket_orders'>;
  },
): Promise<Doc<'ticket_orders'>> {
  if (args.identity.type !== 'user') {
    throwOrderError(
      'FORBIDDEN',
      'Resale checkout requires an authenticated user',
    );
  }

  const now = args.now ?? Date.now();
  const owner = getOwnerKey(args.identity);
  const existingOrders = await cleanupExpiredOpenOrdersForOwnerAndEvent(
    ctx,
    owner,
    args.eventId,
    now,
  );

  const {event, inventory} = await requireEventWithInventory(
    {db: ctx.db},
    args.eventId,
  );
  assertPurchasableEvent(event);
  if (!event.resaleEnabled) {
    throwOrderError(
      'LISTING_UNAVAILABLE',
      'Resale is not enabled for this event',
    );
  }
  const trust = await requirePrimaryPurchaseAccessForOrder(
    ctx,
    args.identity,
    event,
    args.tier,
    'resale',
  );
  assertOrderTrustMetadata(trust);

  await assertAcknowledgedExistingPaidOrder(
    ctx.db,
    owner,
    args.eventId,
    args.acknowledgedPaidOrderId,
  );

  // Idempotent resume: if the buyer re-enters checkout while already holding a
  // matching open resale order, return it before the availability gate. The
  // buyer's own hold pins the sole listing to `pending`, so requiring a
  // `listed` listing first (below) would wrongly reject them as
  // `LISTING_UNAVAILABLE` and strand the hold for its full TTL.
  const resumableOrder = await findResumableResaleOrder(
    ctx.db,
    existingOrders,
    {
      buyerUserId: args.identity.userId,
      tier: args.tier,
      amountCents: args.amountCents,
    },
  );
  if (resumableOrder) {
    return resumableOrder;
  }
  // Checked after the resume so a hold opened while sold out stays reachable
  // after the organizer resumes primary sales.
  if (getRemainingPrimaryInventory(event, inventory) > 0) {
    throwOrderError(
      'LISTING_UNAVAILABLE',
      'Resale tickets are only available when the event is sold out',
    );
  }

  const pricedTier = validateTierPricing(event, {
    tier: args.tier,
    totalAmount: args.amountCents,
    quantity: 1,
    errorCode: 'PRICE_MISMATCH',
  });
  await assertPaidEventPaymentReady(ctx.db, event, args.amountCents);

  const maxPerUser = event.maxTicketsPerUser ?? 4;
  const activeTicketCount = await countActiveOwnedTicketsForEvent(
    ctx.db,
    owner,
    args.eventId,
  );
  assertTicketLimit(activeTicketCount, 1, maxPerUser);

  const eligibleListing = await findEligibleResaleListing(ctx.db, {
    eventId: args.eventId,
    buyerUserId: args.identity.userId,
    tier: args.tier,
  });

  if (!eligibleListing) {
    throwOrderError('LISTING_UNAVAILABLE', 'No resale tickets are available');
  }
  const listedListing = eligibleListing.listing;
  const listingTier = eligibleListing.sellerTicket.tier;

  // Any still-open orders that did not qualify for resume above (mismatched
  // args, or a listing that is no longer pending) are superseded before we
  // acquire the freshly found listing.
  for (const order of existingOrders) {
    await releaseOpenOrder(ctx.db, order, 'superseded', now);
  }

  const expiresAt = now + ORDER_HOLD_EXPIRATION_MS;
  const connectedAccountId = await resolveOrderConnectedAccountId(
    ctx.db,
    event,
  );
  const orderId = await ctx.db.insert('ticket_orders', {
    userId: args.identity.userId,
    eventId: args.eventId,
    kind: 'resale',
    resaleListingId: listedListing._id,
    quantity: 1,
    tier: listingTier,
    tierPricingKind: pricedTier.pricing.kind,
    amountCents: args.amountCents,
    currency: DEFAULT_CURRENCY,
    state: 'open',
    expiresAt,
    trustSource: trust.trustSource,
    trustViaOrganizerId: trust.trustViaOrganizerId,
    ...(connectedAccountId !== undefined ? {connectedAccountId} : {}),
  });

  assertValidListingTransition(listedListing.status, 'pending');
  await ctx.db.patch(
    'resale_listings',
    listedListing._id,
    buildAcquirePatch({
      buyerId: args.identity.userId,
      pendingOrderId: orderId,
    }),
  );

  await ctx.scheduler.runAfter(
    Math.max(0, expiresAt - now + ORDER_RELEASE_GRACE_MS),
    internal.orders.core.expire,
    {orderId},
  );

  const order = await ctx.db.get('ticket_orders', orderId);
  if (!order) {
    throwOrderError(
      'INVALID_STATE',
      'Order could not be loaded after creation',
    );
  }
  return order;
}
