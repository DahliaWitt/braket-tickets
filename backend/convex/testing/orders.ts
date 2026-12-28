import type {WithoutSystemFields} from 'convex/server';
import {v} from 'convex/values';
import type {Doc, Id} from '../_generated/dataModel';
import type {MutationCtx} from '../_generated/server';
import {ORDER_HOLD_EXPIRATION_MS} from '../lib/constants';
import {assertOrderTrustMetadata} from '../lib/orders/trust';
import {appendFinancialEvent} from '../lib/orders/financial_events';
import {withTicketTierCountDelta} from '../lib/orders/inventory';
import {
  deriveLegacyTicketTiers,
  findEventTicketTier,
} from '../lib/events/ticket_tiers';
import type {TicketTierId} from '@shared/domain/ticket-tier';
import {
  callerTrustSourceValidator,
  ticketTierIdValidator,
} from '../lib/validators/ticketing';
import {eventVisibilityValidator} from '../lib/validators/events';
import {seedOrderStatusValidator, testingMutation} from './wrappers';
import {insertSeedOrganizer} from './communities';
import {insertSeedEvent} from './events';

interface InsertSeedOrderArgs {
  userId?: Id<'users'>;
  eventId: Id<'events'>;
  amount: number;
  quantity: number;
  status: 'pending' | 'completed' | 'refunded';
  tier: TicketTierId;
  guestSessionId?: Id<'guest_sessions'>;
  stripePaymentIntentId?: string;
  trustSource: 'direct' | 'shared' | 'open_access';
  trustViaOrganizerId?: Id<'organizers'>;
}

function normalizeSeedEventDate(date: string): string {
  return date.includes('T') ? date : `${date}T12:00:00.000Z`;
}

/* eslint-disable no-raw-db-mutations/no-raw-db-mutation -- Test seed helper:
 * creates canonical order + ledger rows directly so dev resets and E2E setup can
 * cover completed, open, and refunded states without invoking Stripe checkout. */
export async function insertSeedOrder(
  ctx: MutationCtx,
  args: InsertSeedOrderArgs,
): Promise<{orderId: Id<'ticket_orders'>}> {
  const event = await ctx.db.get('events', args.eventId);
  if (!event) {
    throw new Error(`Event ${args.eventId} not found`);
  }

  const now = Date.now();
  const orderState =
    args.status === 'pending' ? 'open' : ('completed' as const);
  assertOrderTrustMetadata({
    trustSource: args.trustSource,
    trustViaOrganizerId: args.trustViaOrganizerId,
  });

  // Snapshot the event's connected account onto the order so seed data
  // mirrors the production flow (see `lib/orders/open.ts`
  // `resolveOrderConnectedAccountId`). Refund + settlement code reads
  // this snapshot to route Stripe calls through `{stripeAccount}`.
  const organizer = await ctx.db.get('organizers', event.organizerId);
  const connectedAccountId =
    organizer && !organizer.isPlatformOrganizer
      ? organizer.stripeConnectedAccountId
      : undefined;

  const userId = args.guestSessionId ? undefined : args.userId;
  // Mirror production open: guest orders snapshot the buyer email so
  // completion can anchor the per-email ticket cap.
  const guestSession = args.guestSessionId
    ? await ctx.db.get('guest_sessions', args.guestSessionId)
    : null;
  if (args.guestSessionId && !guestSession) {
    throw new Error(`Guest session ${args.guestSessionId} not found`);
  }
  // Mirrors `lib/orders/open.ts`, which records the tier's pricing kind.
  const tierPricingKind = findEventTicketTier(event, args.tier)?.pricing.kind;
  const orderId = await ctx.db.insert('ticket_orders', {
    userId,
    guestSessionId: args.guestSessionId,
    ...(guestSession
      ? {guestEmailLower: guestSession.email.toLowerCase()}
      : {}),
    eventId: args.eventId,
    kind: 'primary',
    quantity: args.quantity,
    tier: args.tier,
    ...(tierPricingKind !== undefined ? {tierPricingKind} : {}),
    amountCents: args.amount,
    currency: 'USD',
    state: orderState,
    expiresAt: now + ORDER_HOLD_EXPIRATION_MS,
    completedAt: orderState === 'completed' ? now : undefined,
    stripePaymentIntentId: args.stripePaymentIntentId,
    ...(connectedAccountId !== undefined ? {connectedAccountId} : {}),
    trustSource: args.trustSource,
    trustViaOrganizerId: args.trustViaOrganizerId,
  });

  if (orderState === 'open' && event.inventoryId) {
    const inventory = await ctx.db.get('event_inventory', event.inventoryId);
    if (inventory && inventory.eventId === args.eventId) {
      await ctx.db.patch('event_inventory', inventory._id, {
        heldCount: inventory.heldCount + args.quantity,
        tierCounts: withTicketTierCountDelta(inventory, args.tier, {
          held: args.quantity,
        }),
      });
    }
  }

  if (orderState === 'completed') {
    await ctx.db.insert('order_financial_events', {
      orderId,
      eventId: args.eventId,
      currency: 'USD',
      kind: 'payment_captured',
      amountCents: args.amount,
      occurredAt: now,
    });
  }

  if (args.status === 'refunded') {
    await ctx.db.insert('order_financial_events', {
      orderId,
      eventId: args.eventId,
      currency: 'USD',
      kind: 'payment_refunded',
      amountCents: args.amount,
      occurredAt: now,
    });
  }

  return {orderId};
}
/* eslint-enable no-raw-db-mutations/no-raw-db-mutation */

type SeedOrderRow = Pick<
  Doc<'ticket_orders'>,
  'eventId' | 'amountCents' | 'state'
> &
  Partial<WithoutSystemFields<Doc<'ticket_orders'>>>;

/**
 * Inserts one order row and nothing else: no ledger entry, no tickets and no
 * inventory change. For states `insertSeedOrder` cannot produce, such as a
 * released order or a completed order with no captured payment.
 */
export async function insertSeedOrderRow(
  ctx: MutationCtx,
  order: SeedOrderRow,
): Promise<Id<'ticket_orders'>> {
  const now = Date.now();
  // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Test seed helper: order states without the ledger and inventory writes production makes
  return await ctx.db.insert('ticket_orders', {
    kind: 'primary',
    quantity: 1,
    tier: 'regular',
    currency: 'USD',
    expiresAt: now + 60_000,
    trustSource: 'open_access',
    ...(order.state === 'completed' ? {completedAt: now} : {}),
    ...(order.state === 'released' ? {releasedAt: now} : {}),
    ...order,
  });
}

/**
 * Seeds a completed order whose captured payment already has its net amount on
 * the connected account. In production that amount comes from Stripe's balance
 * transaction, and payout math counts only captures that have it.
 */
export async function insertSeedCapturedOrder(
  ctx: MutationCtx,
  args: {
    eventId: Id<'events'>;
    connectedAccountId: string;
    amountCents: number;
    netCents: number;
    processorFeeCents?: number;
    platformFeeCents?: number;
  },
): Promise<Id<'ticket_orders'>> {
  const {eventId, connectedAccountId, amountCents, netCents, ...fees} = args;
  const orderId = await insertSeedOrderRow(ctx, {
    eventId,
    amountCents,
    state: 'completed',
    connectedAccountId,
  });
  await appendFinancialEvent(ctx.db, {
    orderId,
    eventId,
    kind: 'payment_captured',
    amountCents,
    connectedAccountId,
    connectedAccountNetCents: netCents,
    ...fees,
  });
  return orderId;
}

/**
 * Seeds many one-ticket sales, each with its order, capture and ticket. Skips
 * the lookups and inventory counts of the single-row helpers, which are too
 * slow for tests that need thousands of rows.
 */
export async function insertSeedSalesInBulk(
  ctx: MutationCtx,
  args: {
    count: number;
    userId: Id<'users'>;
    eventId: Id<'events'>;
    tier: TicketTierId;
    amountCents: number;
  },
): Promise<void> {
  const {count, ...sale} = args;
  const start = Date.now();
  for (let index = 0; index < count; index += 1) {
    const completedAt = start + index;
    const orderId = await insertSeedOrderRow(ctx, {
      ...sale,
      state: 'completed',
      expiresAt: completedAt + 60_000,
      completedAt,
    });
    /* eslint-disable no-raw-db-mutations/no-raw-db-mutation -- Test seed helper: bulk rows for dataset-size tests */
    await ctx.db.insert('order_financial_events', {
      orderId,
      eventId: sale.eventId,
      currency: 'USD',
      kind: 'payment_captured',
      amountCents: sale.amountCents,
      occurredAt: completedAt,
    });
    await ctx.db.insert('tickets', {
      userId: sale.userId,
      eventId: sale.eventId,
      orderId,
      status: 'valid',
      tier: sale.tier,
    });
    /* eslint-enable no-raw-db-mutations/no-raw-db-mutation */
  }
}

/**
 * Adds many captured payments to one order. The production ledger writer keeps
 * one per order; this is for tests that page through a long ledger.
 */
export async function insertSeedCapturesInBulk(
  ctx: MutationCtx,
  args: {
    count: number;
    orderId: Id<'ticket_orders'>;
    eventId: Id<'events'>;
    amountCents: number;
  },
): Promise<void> {
  const {count, ...capture} = args;
  const start = Date.now();
  for (let index = 0; index < count; index += 1) {
    // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Test seed helper: more ledger rows than production allows
    await ctx.db.insert('order_financial_events', {
      ...capture,
      currency: 'USD',
      kind: 'payment_captured',
      stripePaymentIntentId: `pi_bulk_${index}`,
      stripeChargeId: `ch_bulk_${index}`,
      occurredAt: start + index,
    });
  }
}

/**
 * Parks a refund confirmation email for retry. Production parks one only when
 * queueing the email fails, and always stamps the current time.
 */
export async function insertSeedRefundConfirmationRetry(
  ctx: MutationCtx,
  retry: Pick<
    Doc<'refundConfirmationRetries'>,
    'orderId' | 'dedupKey' | 'recipient' | 'attempts' | 'lastFailedAt'
  >,
): Promise<Id<'refundConfirmationRetries'>> {
  // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Test seed helper: chosen attempt counts and failure times
  return await ctx.db.insert('refundConfirmationRetries', {
    ...retry,
    sourceId: `${retry.orderId}:${retry.dedupKey}`,
    subject: 'Your refund',
    html: '<p>refund</p>',
    lastError: 'scheduler unavailable',
  });
}

/**
 * Overwrites stored order fields that production sets only at checkout or never
 * changes, to simulate time passing, older rows and corrupt rows. Pass `null`
 * for `stripePaymentIntentId` to clear it.
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const overrideOrder = testingMutation({
  args: {
    orderId: v.id('ticket_orders'),
    expiresAt: v.optional(v.number()),
    quantity: v.optional(v.number()),
    connectedAccountId: v.optional(v.string()),
    stripeCheckoutSessionId: v.optional(v.string()),
    stripeCheckoutSessionState: v.optional(v.literal('needs_review')),
    stripePaymentIntentId: v.optional(v.null()),
  },
  returns: v.null(),
  handler: async ({db}, {orderId, stripePaymentIntentId, ...fields}) => {
    // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Order states that production mutations cannot be asked for
    await db.patch('ticket_orders', orderId, {
      ...fields,
      ...(stripePaymentIntentId === null
        ? {stripePaymentIntentId: undefined}
        : {}),
    });
    return null;
  },
});

/**
 * Changes the total of a paid order, and its captured payment to match. Current
 * tier pricing cannot produce a total that does not divide evenly by quantity,
 * but older orders can have one.
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const overridePaidOrderTotal = testingMutation({
  args: {orderId: v.id('ticket_orders'), amountCents: v.number()},
  returns: v.null(),
  handler: async ({db}, {orderId, amountCents}) => {
    const capture = await db
      .query('order_financial_events')
      .withIndex('by_order_and_kind', (q) =>
        q.eq('orderId', orderId).eq('kind', 'payment_captured'),
      )
      .first();
    if (!capture) throw new Error('Test seed error: order has no capture');
    /* eslint-disable no-raw-db-mutations/no-raw-db-mutation -- Legacy total that current pricing cannot produce */
    await db.patch('ticket_orders', orderId, {amountCents});
    await db.patch('order_financial_events', capture._id, {amountCents});
    /* eslint-enable no-raw-db-mutations/no-raw-db-mutation */
    return null;
  },
});

/**
 * Seeds a ticket order for testing.
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const seedPayment = testingMutation({
  args: {
    userId: v.id('users'),
    eventId: v.id('events'),
    amount: v.number(),
    status: seedOrderStatusValidator,
    stripePaymentIntentId: v.optional(v.string()),
    quantity: v.optional(v.number()),
    tier: v.optional(ticketTierIdValidator),
    guestSessionId: v.optional(v.id('guest_sessions')),
    trustSource: callerTrustSourceValidator,
    trustViaOrganizerId: v.optional(v.id('organizers')),
  },
  returns: v.id('ticket_orders'),
  handler: async (ctx, args) => {
    const {orderId} = await insertSeedOrder(ctx, {
      userId: args.userId,
      eventId: args.eventId,
      amount: args.amount,
      quantity: args.quantity ?? 1,
      status: args.status,
      tier: args.tier ?? 'regular',
      guestSessionId: args.guestSessionId,
      stripePaymentIntentId: args.stripePaymentIntentId,
      trustSource: args.trustSource,
      trustViaOrganizerId: args.trustViaOrganizerId,
    });
    return orderId;
  },
});

/**
 * Upserts a shared sandbox-ready organizer + public event fixture used by QA/dev/staging
 * purchase-flow validation. This keeps purchase testing deterministic without weakening
 * runtime payment gates.
 * PROTECTED: Only callable when IS_TEST env var is set.
 */
export const seedSandboxPurchaseFixtureArgsValidator = {
  stripeConnectedAccountId: v.string(),
  organizerSlug: v.optional(v.string()),
  organizerName: v.optional(v.string()),
  organizerEmail: v.optional(v.string()),
  eventTitle: v.optional(v.string()),
  eventDate: v.optional(v.string()),
  eventPrice: v.optional(v.number()),
  totalTickets: v.optional(v.number()),
  visibility: eventVisibilityValidator,
};

export const seedSandboxPurchaseFixtureResultValidator = v.object({
  organizerId: v.id('organizers'),
  eventId: v.id('events'),
  organizerCreated: v.boolean(),
  eventCreated: v.boolean(),
  eventPath: v.string(),
});

interface SeedSandboxPurchaseFixtureArgs {
  stripeConnectedAccountId: string;
  organizerSlug?: string;
  organizerName?: string;
  organizerEmail?: string;
  eventTitle?: string;
  eventDate?: string;
  eventPrice?: number;
  totalTickets?: number;
  visibility?: Doc<'events'>['visibility'];
}

export async function seedSandboxPurchaseFixtureImpl(
  ctx: MutationCtx,
  args: SeedSandboxPurchaseFixtureArgs,
): Promise<{
  organizerId: Id<'organizers'>;
  eventId: Id<'events'>;
  organizerCreated: boolean;
  eventCreated: boolean;
  eventPath: string;
}> {
  const {db} = ctx;
  const organizerSlug = args.organizerSlug ?? 'qa-sandbox-organizer';
  const organizerName = args.organizerName ?? 'QA Sandbox Organizer';
  const organizerEmail = args.organizerEmail ?? 'qa-sandbox@braket.gay';

  const eventTitle = args.eventTitle ?? 'Guest Checkout Test Event';
  const eventDate = normalizeSeedEventDate(
    args.eventDate ??
      new Date(Date.now() + 14 * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10),
  );
  const eventPrice = args.eventPrice ?? 2500;
  const totalTickets = args.totalTickets ?? 99;
  const visibility = args.visibility ?? 'public';

  const existingOrganizer = await db
    .query('organizers')
    .withIndex('by_slug', (q) => q.eq('slug', organizerSlug))
    .first();

  // Sandbox fixture vetting question — mirrors the invariant from
  // validatePublishedCommunityRequirements in backend/convex/lib/communities/writes.ts:
  // published communities must have at least one vetting question.
  const sandboxVettingQuestions: Doc<'organizers'>['vettingQuestions'] = [
    {
      id: 'q1',
      question: 'Are you using this for payment flow testing?',
      type: 'boolean' as const,
      required: true,
    },
  ];

  let organizerId: Id<'organizers'>;
  let organizerCreated = false;
  if (existingOrganizer) {
    organizerId = existingOrganizer._id;
    // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Upsert path: patching existing org, not creating
    await db.patch('organizers', organizerId, {
      name: organizerName,
      email: organizerEmail,
      slug: organizerSlug,
      stripeConnectedAccountId: args.stripeConnectedAccountId,
      stripeOnboardingStatus: 'complete',
      stripeChargesEnabled: true,
      stripePayoutsEnabled: true,
      isPlatformOrganizer: false,
      isPublicDirectory: true,
      status: 'published',
      vettingQuestions: existingOrganizer.vettingQuestions?.length
        ? existingOrganizer.vettingQuestions
        : sandboxVettingQuestions,
    });
  } else {
    organizerCreated = true;
    organizerId = await insertSeedOrganizer(ctx, {
      name: organizerName,
      email: organizerEmail,
      slug: organizerSlug,
      stripeConnectedAccountId: args.stripeConnectedAccountId,
      isPlatformOrganizer: false,
      isPublicDirectory: true,
      status: 'published',
      vettingQuestions: [
        {
          id: 'q1',
          question: 'How did you hear about this event?',
          type: 'text' as const,
          required: true,
        },
      ],
    });
  }

  const statuses: Array<'published' | 'draft' | 'cancelled'> = [
    'published',
    'draft',
    'cancelled',
  ];
  let existingEvent: Doc<'events'> | null = null;
  for (const status of statuses) {
    if (existingEvent) break;
    const batch = await db
      .query('events')
      .withIndex('by_organizer_status', (q) =>
        q.eq('organizerId', organizerId).eq('status', status),
      )
      .take(50);
    existingEvent = batch.find((event) => event.title === eventTitle) ?? null;
  }

  let eventId: Id<'events'>;
  let eventCreated = false;
  if (existingEvent) {
    eventId = existingEvent._id;
    /* eslint-disable no-raw-db-mutations/no-raw-db-mutation -- Upsert path: patching an existing fixture event, not creating a new production event */
    await db.patch('events', eventId, {
      title: eventTitle,
      description: 'Automated Stripe sandbox purchase fixture event.',
      date: eventDate,
      location: 'Sandbox Fixture Venue',
      ticketTiers: deriveLegacyTicketTiers({price: eventPrice}),
      price: undefined,
      slidingScaleEnabled: undefined,
      slidingScaleMin: undefined,
      slidingScaleMax: undefined,
      supporterDefaultPrice: undefined,
      totalTickets,
      status: 'published',
      visibility,
      organizerId,
      ticketSalesStatus: 'active',
      maxTicketsPerUser: 10,
    });
    if (!existingEvent.inventoryId) {
      const inventoryId = await db.insert('event_inventory', {
        eventId,
        soldCount: 0,
        heldCount: 0,
        tierCounts: {},
      });
      await db.patch('events', eventId, {inventoryId});
    }
    /* eslint-enable no-raw-db-mutations/no-raw-db-mutation */
  } else {
    eventCreated = true;
    eventId = await insertSeedEvent(ctx, {
      title: eventTitle,
      description: 'Automated Stripe sandbox purchase fixture event.',
      date: eventDate,
      location: 'Sandbox Fixture Venue',
      price: eventPrice,
      totalTickets,
      status: 'published',
      visibility,
      organizerId,
      ticketSalesStatus: 'active',
      maxTicketsPerUser: 10,
      supporterDefaultPrice: 0,
      slidingScaleEnabled: false,
      slidingScaleMin: 0,
      slidingScaleMax: 0,
      resaleEnabled: false,
    });
  }

  return {
    organizerId,
    eventId,
    organizerCreated,
    eventCreated,
    eventPath: `/events/${eventId}`,
  };
}

export const seedSandboxPurchaseFixture = testingMutation({
  args: seedSandboxPurchaseFixtureArgsValidator,
  returns: seedSandboxPurchaseFixtureResultValidator,
  handler: seedSandboxPurchaseFixtureImpl,
});
