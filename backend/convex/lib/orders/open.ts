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
  isActiveTicketStatus,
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
  ordersForOwnerAndEvent,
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

/**
 * Returns the caller's newest completed paid order on this event that still has
 * at least one active (valid or used) ticket, or `null` if none exists.
 *
 * Scoped strictly to `owner` (`userId` or credential-verified `guestSessionId`)
 * so unverified guest email entries never observe another session's purchases.
 */
export async function findLatestActivePaidOrder(
  db: QueryCtx['db'] | MutationCtx['db'],
  owner: OrderOwnerKey,
  eventId: Id<'events'>,
): Promise<LatestPaidOrderSummary | null> {
  const completed = ordersForOwnerAndEvent(
    db,
    owner,
    eventId,
    'completed',
  ).order('desc');
  let latest: LatestPaidOrderSummary | null = null;
  for await (const order of completed) {
    const completedAt = order.completedAt ?? order._creationTime;
    if (order.amountCents <= 0 || (latest && latest.completedAt >= completedAt))
      continue;
    for await (const ticket of db
      .query('tickets')
      .withIndex('by_order', (q) => q.eq('orderId', order._id))) {
      if (isActiveTicketStatus(ticket.status)) {
        latest = {orderId: order._id, quantity: order.quantity, completedAt};
        break;
      }
    }
  }
  return latest;
}

const EARLIER_SESSION_SCAN_LIMIT = 100;

// A local release does not prove that Stripe stopped accepting payment.
// Read in the reservation transaction so a concurrent bind forces a retry.
async function checkEarlierSessions(
  db: MutationCtx['db'],
  owner: OrderOwnerKey,
  eventId: Id<'events'>,
  now: number,
) {
  for (const state of ['needs_review', 'active'] as const) {
    const sessions =
      owner.type === 'user'
        ? db
            .query('ticket_orders')
            .withIndex('by_owner_user_event_sessionState', (q) =>
              q
                .eq('userId', owner.userId)
                .eq('eventId', eventId)
                .eq('stripeCheckoutSessionState', state),
            )
        : db
            .query('ticket_orders')
            .withIndex('by_owner_guest_event_sessionState', (q) =>
              q
                .eq('guestSessionId', owner.guestSessionId)
                .eq('eventId', eventId)
                .eq('stripeCheckoutSessionState', state),
            );
    const rows = await sessions.take(EARLIER_SESSION_SCAN_LIMIT);
    for (const order of rows) {
      if (state === 'needs_review' || order.state === 'released')
        requireCheckoutReconciliation(order);
    }
    if (rows.length === EARLIER_SESSION_SCAN_LIMIT) {
      throwOrderError(
        'INVALID_STATE',
        'Could not verify earlier checkout sessions. Please contact support before paying again.',
      );
    }
  }
  // Legacy sessions lack a state. Allow a full day between creation and
  // expiry so the rollout check also covers extended holds.
  const cutoff = now - LEGACY_SESSION_RECONCILE_WINDOW_MS - 24 * 60 * 60_000;
  const legacyRows = await ordersForOwnerAndEvent(
    db,
    owner,
    eventId,
    'released',
  )
    .order('desc')
    .take(EARLIER_SESSION_SCAN_LIMIT);
  let crossedCutoff = false;
  for (const order of legacyRows) {
    if (order._creationTime < cutoff) {
      crossedCutoff = true;
      break;
    }
    if (isUnresolvedCheckoutSessionOrder(order, now))
      requireCheckoutReconciliation(order);
  }
  if (!crossedCutoff && legacyRows.length === EARLIER_SESSION_SCAN_LIMIT) {
    throwOrderError(
      'INVALID_STATE',
      'Could not verify earlier checkout sessions. Please contact support before paying again.',
    );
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
  const latestPaid = await findLatestActivePaidOrder(db, owner, eventId);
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

async function countActiveGuestTicketsForSession(
  db: MutationCtx['db'],
  guestSessionId: Id<'guest_sessions'>,
  eventId: Id<'events'>,
): Promise<number> {
  const tickets = await db
    .query('tickets')
    .withIndex('by_guestSession_event', (q) =>
      q.eq('guestSessionId', guestSessionId).eq('eventId', eventId),
    )
    .take(200);
  return tickets.filter((ticket) => isActiveTicketStatus(ticket.status)).length;
}

async function countActiveOwnedTicketsForEvent(
  db: MutationCtx['db'],
  owner: OrderOwnerKey,
  eventId: Id<'events'>,
  guestEmailLower?: string,
): Promise<number> {
  if (owner.type === 'user') {
    const tickets = await db
      .query('tickets')
      .withIndex('by_user_event', (q) =>
        q.eq('userId', owner.userId).eq('eventId', eventId),
      )
      .take(200);
    return tickets.filter((ticket) => isActiveTicketStatus(ticket.status))
      .length;
  }

  // Guests: enforce maxTicketsPerUser per EMAIL, not per session. Re-entering
  // an email on a new device mints a fresh guest session, so a per-session
  // count would reset the cap on every device switch.
  //
  // The primary anchor is tickets.guestEmailLower, written at issuance — it
  // survives guest session deletion by the cleanup cron. The per-session scan
  // over the email's surviving sessions covers legacy tickets issued before
  // that field existed; new tickets appear in both reads, so results are
  // deduped by ticket id. The by_email scan is bounded by
  // EMAIL_SESSION_SCAN_LIMIT with realistic counts in the single digits.
  const email =
    guestEmailLower ??
    (await db.get('guest_sessions', owner.guestSessionId))?.email;
  if (!email) {
    return await countActiveGuestTicketsForSession(
      db,
      owner.guestSessionId,
      eventId,
    );
  }

  const countedTicketIds = new Set<string>();
  let count = 0;
  const addActiveTickets = (tickets: Doc<'tickets'>[]): void => {
    for (const ticket of tickets) {
      if (!isActiveTicketStatus(ticket.status)) continue;
      if (countedTicketIds.has(ticket._id)) continue;
      countedTicketIds.add(ticket._id);
      count += 1;
    }
  };

  addActiveTickets(
    await db
      .query('tickets')
      .withIndex('by_guestEmail_event', (q) =>
        q.eq('guestEmailLower', email).eq('eventId', eventId),
      )
      .take(200),
  );

  const sessions = await listGuestSessionsByEmail(db, email);
  for (const emailSession of sessions) {
    addActiveTickets(
      await db
        .query('tickets')
        .withIndex('by_guestSession_event', (q) =>
          q.eq('guestSessionId', emailSession._id).eq('eventId', eventId),
        )
        .take(200),
    );
  }
  return count;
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
