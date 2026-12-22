import {describe, expect, it} from 'vitest';
import {api, internal} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import {convexTest} from '../setup.testing';
import {
  getRemainingForTicketTier,
  getRemainingPrimaryInventory,
  getSoldOutTicketTierIds,
  getTicketTierCount,
  withTicketTierCountDelta,
} from '../lib/orders/inventory';
import {calculateTicketTierCounts} from '../lib/orders/inventory_reconciliation';
import {getSingleTicketRefundInfo} from '../lib/payments/refund_queries';

const EARLY = 'tier_early';
const GENERAL = 'tier_general';

const ticketTiers = [
  {
    id: EARLY,
    name: 'Early Bird',
    pricing: {kind: 'fixed' as const, priceCents: 1500},
    limit: 2,
  },
  {
    id: GENERAL,
    name: 'General',
    pricing: {kind: 'fixed' as const, priceCents: 2500},
  },
];

describe('ticket tier inventory math', () => {
  it('reads a tier with no entry as zero', () => {
    expect(getTicketTierCount({}, EARLY)).toEqual({soldCount: 0, heldCount: 0});
    expect(
      getTicketTierCount(
        {tierCounts: {[EARLY]: {soldCount: 1, heldCount: 2}}},
        EARLY,
      ),
    ).toEqual({soldCount: 1, heldCount: 2});
  });

  it('does not read inherited object properties as tier counts', () => {
    expect(getTicketTierCount({tierCounts: {}}, 'constructor')).toEqual({
      soldCount: 0,
      heldCount: 0,
    });
  });

  it('applies deltas to one tier, leaves the rest, and clamps at zero', () => {
    const inventory = {
      tierCounts: {
        [EARLY]: {soldCount: 1, heldCount: 1},
        [GENERAL]: {soldCount: 4, heldCount: 0},
      },
    };
    expect(
      withTicketTierCountDelta(inventory, EARLY, {held: -1, sold: 1}),
    ).toEqual({
      [EARLY]: {soldCount: 2, heldCount: 0},
      [GENERAL]: {soldCount: 4, heldCount: 0},
    });
    expect(
      withTicketTierCountDelta(inventory, EARLY, {held: -5})?.[EARLY],
    ).toEqual({soldCount: 1, heldCount: 0});
    expect(
      withTicketTierCountDelta({tierCounts: {}}, GENERAL, {held: 3}),
    ).toEqual({[GENERAL]: {soldCount: 0, heldCount: 3}});
  });

  it('does not start a partial count on a row that predates per-tier counts', () => {
    expect(withTicketTierCountDelta({}, GENERAL, {held: 3})).toBeUndefined();
  });

  it('counts sold and held against a tier limit, and reports no limit as null', () => {
    const inventory = {tierCounts: {[EARLY]: {soldCount: 1, heldCount: 1}}};
    expect(getRemainingForTicketTier(ticketTiers[0], inventory)).toBe(0);
    expect(getRemainingForTicketTier(ticketTiers[0], {})).toBe(2);
    expect(getRemainingForTicketTier(ticketTiers[1], inventory)).toBeNull();
    expect(getSoldOutTicketTierIds({ticketTiers}, inventory)).toEqual([EARLY]);
    expect(getSoldOutTicketTierIds({ticketTiers}, {})).toEqual([]);
  });

  it('keeps event capacity as the only cap while any tier is unlimited', () => {
    expect(
      getRemainingPrimaryInventory(
        {totalTickets: 10, ticketTiers},
        {
          soldCount: 2,
          heldCount: 0,
          tierCounts: {[EARLY]: {soldCount: 2, heldCount: 0}},
        },
      ),
    ).toBe(8);
  });

  it('caps remaining by tier limits when every tier has one', () => {
    const allLimited = [ticketTiers[0], {...ticketTiers[1], limit: 3}];
    const inventory = (earlySold: number, generalSold: number) => ({
      soldCount: earlySold + generalSold,
      heldCount: 0,
      tierCounts: {
        [EARLY]: {soldCount: earlySold, heldCount: 0},
        [GENERAL]: {soldCount: generalSold, heldCount: 0},
      },
    });

    expect(
      getRemainingPrimaryInventory(
        {totalTickets: 100, ticketTiers: allLimited},
        inventory(1, 1),
      ),
    ).toBe(3);
    // Every tier exhausted: sold out with 95 seats of capacity left.
    expect(
      getRemainingPrimaryInventory(
        {totalTickets: 100, ticketTiers: allLimited},
        inventory(2, 3),
      ),
    ).toBe(0);
    // Capacity still wins when it is the tighter bound.
    expect(
      getRemainingPrimaryInventory(
        {totalTickets: 3, ticketTiers: allLimited},
        inventory(1, 1),
      ),
    ).toBe(1);
  });
});

async function createUser(
  t: ReturnType<typeof convexTest>,
  name: string,
): Promise<Id<'users'>> {
  return await t.mutation(api.testing.users.createUserDirectly, {
    name,
    email: `${name.toLowerCase().replaceAll(' ', '-')}@example.com`,
  });
}

async function seedTieredEvent(
  t: ReturnType<typeof convexTest>,
  overrides: {
    totalTickets?: number;
    tiers?: typeof ticketTiers;
    resaleEnabled?: boolean;
  } = {},
): Promise<{eventId: Id<'events'>; inventoryId: Id<'event_inventory'>}> {
  const organizerId = await t.mutation(api.testing.communities.seedOrganizer, {
    name: 'Tier Limit Org',
    isPlatformOrganizer: true,
  });
  const eventId = await t.mutation(api.testing.events.seedEvent, {
    title: 'Tier Limit Event',
    ticketTiers: overrides.tiers ?? ticketTiers,
    totalTickets: overrides.totalTickets ?? 10,
    maxTicketsPerUser: 4,
    date: '2030-12-15',
    visibility: 'public',
    ticketSalesStatus: 'active',
    resaleEnabled: overrides.resaleEnabled,
    organizerId,
  });
  const inventoryId = await t.run(async (ctx) => {
    const event = await ctx.db.get('events', eventId);
    return event!.inventoryId!;
  });
  return {eventId, inventoryId};
}

async function readInventory(
  t: ReturnType<typeof convexTest>,
  inventoryId: Id<'event_inventory'>,
) {
  const inventory = await t.run(async (ctx) =>
    ctx.db.get('event_inventory', inventoryId),
  );
  if (!inventory) throw new Error('inventory missing');
  return inventory;
}

async function openOrder(
  t: ReturnType<typeof convexTest>,
  userId: Id<'users'>,
  args: {
    eventId: Id<'events'>;
    tier: string;
    quantity: number;
    totalAmount: number;
  },
) {
  return await t
    .withIdentity({subject: userId})
    .mutation(api.orders.core.open, args);
}

describe('ticket tier limits across the order lifecycle', () => {
  it('holds against the chosen tier and rejects a hold past its limit', async () => {
    const t = convexTest();
    const {eventId, inventoryId} = await seedTieredEvent(t);
    const first = await createUser(t, 'First Buyer');
    const second = await createUser(t, 'Second Buyer');

    await openOrder(t, first, {
      eventId,
      tier: EARLY,
      quantity: 2,
      totalAmount: 3000,
    });

    let inventory = await readInventory(t, inventoryId);
    expect(inventory.heldCount).toBe(2);
    expect(inventory.tierCounts).toEqual({
      [EARLY]: {soldCount: 0, heldCount: 2},
    });

    await expect(
      openOrder(t, second, {
        eventId,
        tier: EARLY,
        quantity: 1,
        totalAmount: 1500,
      }),
    ).rejects.toThrow('The Early Bird tier is sold out');

    // The rejected hold changed nothing, and the unlimited tier still sells.
    inventory = await readInventory(t, inventoryId);
    expect(inventory.heldCount).toBe(2);
    await openOrder(t, second, {
      eventId,
      tier: GENERAL,
      quantity: 1,
      totalAmount: 2500,
    });
    inventory = await readInventory(t, inventoryId);
    expect(inventory.heldCount).toBe(3);
    expect(inventory.tierCounts).toEqual({
      [EARLY]: {soldCount: 0, heldCount: 2},
      [GENERAL]: {soldCount: 0, heldCount: 1},
    });
  });

  it('rejects with TIER_SOLD_OUT and says how many are left when the request is too large', async () => {
    const t = convexTest();
    const {eventId} = await seedTieredEvent(t);
    const first = await createUser(t, 'First Buyer');
    const second = await createUser(t, 'Second Buyer');
    await openOrder(t, first, {
      eventId,
      tier: EARLY,
      quantity: 1,
      totalAmount: 1500,
    });

    let thrown: unknown;
    try {
      await openOrder(t, second, {
        eventId,
        tier: EARLY,
        quantity: 2,
        totalAmount: 3000,
      });
    } catch (error) {
      thrown = error;
    }

    expect(String(thrown)).toContain('TIER_SOLD_OUT');
    expect(String(thrown)).toContain('Only 1 left in the Early Bird tier');
  });

  it('reports event SOLD_OUT, not the tier, when event capacity is what ran out', async () => {
    const t = convexTest();
    const {eventId} = await seedTieredEvent(t, {totalTickets: 1});
    const first = await createUser(t, 'First Buyer');
    const second = await createUser(t, 'Second Buyer');
    await openOrder(t, first, {
      eventId,
      tier: GENERAL,
      quantity: 1,
      totalAmount: 2500,
    });

    await expect(
      openOrder(t, second, {
        eventId,
        tier: EARLY,
        quantity: 1,
        totalAmount: 1500,
      }),
    ).rejects.toThrow('This event is sold out');
  });

  it('frees the tier when a hold is released', async () => {
    const t = convexTest();
    const {eventId, inventoryId} = await seedTieredEvent(t);
    const first = await createUser(t, 'First Buyer');
    const second = await createUser(t, 'Second Buyer');
    const order = await openOrder(t, first, {
      eventId,
      tier: EARLY,
      quantity: 2,
      totalAmount: 3000,
    });

    await t.mutation(internal.orders.core.releaseForPaymentFailure, {
      orderId: order.orderId,
      errorCode: 'card_declined',
      failureStage: 'checkout_session',
    });

    const inventory = await readInventory(t, inventoryId);
    expect(inventory.heldCount).toBe(0);
    expect(inventory.tierCounts).toEqual({
      [EARLY]: {soldCount: 0, heldCount: 0},
    });
    await expect(
      openOrder(t, second, {
        eventId,
        tier: EARLY,
        quantity: 2,
        totalAmount: 3000,
      }),
    ).resolves.toMatchObject({orderId: expect.any(String)});
  });

  it('moves held to sold per tier on payment and keeps the tier closed', async () => {
    const t = convexTest();
    const {eventId, inventoryId} = await seedTieredEvent(t);
    const first = await createUser(t, 'First Buyer');
    const second = await createUser(t, 'Second Buyer');
    const order = await openOrder(t, first, {
      eventId,
      tier: EARLY,
      quantity: 2,
      totalAmount: 3000,
    });

    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: order.orderId,
      stripePaymentIntentId: 'pi_tier_limit',
      stripeChargeId: 'ch_tier_limit',
      note: 'tier_limit_settle',
    });

    const inventory = await readInventory(t, inventoryId);
    expect(inventory.soldCount).toBe(2);
    expect(inventory.heldCount).toBe(0);
    expect(inventory.tierCounts).toEqual({
      [EARLY]: {soldCount: 2, heldCount: 0},
    });
    const tickets = await t.run(async (ctx) =>
      ctx.db
        .query('tickets')
        .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
        .collect(),
    );
    expect(tickets.map((ticket) => ticket.tier)).toEqual([EARLY, EARLY]);

    await expect(
      openOrder(t, second, {
        eventId,
        tier: EARLY,
        quantity: 1,
        totalAmount: 1500,
      }),
    ).rejects.toThrow('The Early Bird tier is sold out');
  });

  it('reopens the tier when its tickets are refunded', async () => {
    const t = convexTest();
    const {eventId, inventoryId} = await seedTieredEvent(t);
    const first = await createUser(t, 'First Buyer');
    const second = await createUser(t, 'Second Buyer');
    const order = await openOrder(t, first, {
      eventId,
      tier: EARLY,
      quantity: 2,
      totalAmount: 3000,
    });
    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: order.orderId,
      stripePaymentIntentId: 'pi_tier_refund',
      stripeChargeId: 'ch_tier_refund',
      note: 'tier_refund_settle',
    });

    await t.mutation(internal.orders.core.applyExternalRefund, {
      orderId: order.orderId,
      refundedAmountCents: 1500,
      stripeRefundId: 're_tier_refund',
    });

    const inventory = await readInventory(t, inventoryId);
    expect(inventory.soldCount).toBe(1);
    expect(inventory.tierCounts).toEqual({
      [EARLY]: {soldCount: 1, heldCount: 0},
    });
    await expect(
      openOrder(t, second, {
        eventId,
        tier: EARLY,
        quantity: 1,
        totalAmount: 1500,
      }),
    ).resolves.toMatchObject({orderId: expect.any(String)});
  });

  it('rejects a tier id the event does not have', async () => {
    const t = convexTest();
    const {eventId, inventoryId} = await seedTieredEvent(t);
    const buyer = await createUser(t, 'First Buyer');

    await expect(
      openOrder(t, buyer, {
        eventId,
        tier: 'regular',
        quantity: 1,
        totalAmount: 2500,
      }),
    ).rejects.toThrow('This ticket tier is not available for this event');
    expect((await readInventory(t, inventoryId)).heldCount).toBe(0);
  });
});

describe('order total limit', () => {
  it('refuses an order whose total exceeds one Stripe charge with ORDER_TOTAL_TOO_HIGH', async () => {
    const t = convexTest();
    const {eventId, inventoryId} = await seedTieredEvent(t, {
      tiers: [
        {
          id: GENERAL,
          name: 'General',
          pricing: {kind: 'fixed', priceCents: 1_000_000},
        },
      ],
    });
    const buyer = await createUser(t, 'Big Spender');

    let thrown: unknown;
    try {
      await openOrder(t, buyer, {
        eventId,
        tier: GENERAL,
        quantity: 100,
        totalAmount: 100_000_000,
      });
    } catch (error) {
      thrown = error;
    }
    expect(String(thrown)).toContain('ORDER_TOTAL_TOO_HIGH');
    expect((await readInventory(t, inventoryId)).heldCount).toBe(0);
  });
});

describe('rebuilding per-tier counts from tickets and orders', () => {
  type TieredOrderArgs = Parameters<typeof openOrder>[2];

  async function buyTickets(
    t: ReturnType<typeof convexTest>,
    userId: Id<'users'>,
    args: TieredOrderArgs,
    ref: string,
  ): Promise<Id<'ticket_orders'>> {
    const order = await openOrder(t, userId, args);
    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: order.orderId,
      stripePaymentIntentId: `pi_${ref}`,
      stripeChargeId: `ch_${ref}`,
      note: ref,
    });
    return order.orderId;
  }

  async function ticketIdsOfOrder(
    t: ReturnType<typeof convexTest>,
    orderId: Id<'ticket_orders'>,
  ): Promise<Id<'tickets'>[]> {
    const tickets = await t.run(async (ctx) =>
      ctx.db
        .query('tickets')
        .withIndex('by_order', (q) => q.eq('orderId', orderId))
        .collect(),
    );
    return tickets.map((ticket) => ticket._id);
  }

  /** The seller lists one ticket and the buyer pays for it through resale. */
  async function resellTicket(
    t: ReturnType<typeof convexTest>,
    args: {
      eventId: Id<'events'>;
      sellerId: Id<'users'>;
      ticketId: Id<'tickets'>;
      buyerId: Id<'users'>;
      ref: string;
    },
  ): Promise<Id<'ticket_orders'>> {
    await t
      .withIdentity({subject: args.sellerId})
      .mutation(api.resale.listings.listTicketForResale, {
        ticketId: args.ticketId,
      });
    const order = await t
      .withIdentity({subject: args.buyerId})
      .mutation(api.orders.core.openResale, {
        eventId: args.eventId,
        tier: EARLY,
        totalAmount: 1500,
      });
    const result = await t.mutation(
      internal.orders.core.prepareStripeOrderSettlement,
      {
        orderId: order.orderId,
        stripePaymentIntentId: `pi_${args.ref}`,
        stripeChargeId: `ch_${args.ref}`,
      },
    );
    expect(result.outcome).toBe('completed');
    return order.orderId;
  }

  async function refundOrder(
    t: ReturnType<typeof convexTest>,
    orderId: Id<'ticket_orders'>,
    refundedAmountCents: number,
    ref: string,
  ): Promise<void> {
    await t.mutation(internal.orders.core.applyExternalRefund, {
      orderId,
      refundedAmountCents,
      stripeRefundId: `re_${ref}`,
    });
  }

  async function rebuildCounts(
    t: ReturnType<typeof convexTest>,
    eventId: Id<'events'>,
  ) {
    return await t.run(async (ctx) => calculateTicketTierCounts(ctx, eventId));
  }

  it('counts a seat once when a resold ticket is resold again and that buyer is refunded', async () => {
    const t = convexTest();
    const {eventId, inventoryId} = await seedTieredEvent(t, {
      totalTickets: 1,
      resaleEnabled: true,
    });
    const sellerId = await createUser(t, 'First Seller');
    const middleId = await createUser(t, 'Middle Owner');
    const lastId = await createUser(t, 'Last Buyer');
    const sellerOrderId = await buyTickets(
      t,
      sellerId,
      {eventId, tier: EARLY, quantity: 1, totalAmount: 1500},
      'rebuild_chain_seller',
    );
    const [sellerTicketId] = await ticketIdsOfOrder(t, sellerOrderId);
    const middleOrderId = await resellTicket(t, {
      eventId,
      sellerId,
      ticketId: sellerTicketId,
      buyerId: middleId,
      ref: 'rebuild_chain_middle',
    });
    const [middleTicketId] = await ticketIdsOfOrder(t, middleOrderId);
    const lastOrderId = await resellTicket(t, {
      eventId,
      sellerId: middleId,
      ticketId: middleTicketId,
      buyerId: lastId,
      ref: 'rebuild_chain_last',
    });

    await refundOrder(t, lastOrderId, 1500, 'rebuild_chain_last');

    const inventory = await readInventory(t, inventoryId);
    expect(inventory.tierCounts).toEqual({
      [EARLY]: {soldCount: 1, heldCount: 0},
    });
    expect(await rebuildCounts(t, eventId)).toEqual(inventory.tierCounts);
  });

  it('rebuilds exactly what the live counters hold after sales, refunds, resales, and an open hold', async () => {
    const t = convexTest();
    const {eventId, inventoryId} = await seedTieredEvent(t, {
      totalTickets: 4,
      resaleEnabled: true,
    });
    const sellerId = await createUser(t, 'Early Seller');
    const generalBuyerId = await createUser(t, 'General Buyer');
    const holderId = await createUser(t, 'Open Holder');
    const keeperId = await createUser(t, 'Resale Keeper');
    const refundedBuyerId = await createUser(t, 'Refunded Resale Buyer');

    const sellerOrderId = await buyTickets(
      t,
      sellerId,
      {eventId, tier: EARLY, quantity: 2, totalAmount: 3000},
      'equiv_early',
    );
    const generalOrderId = await buyTickets(
      t,
      generalBuyerId,
      {eventId, tier: GENERAL, quantity: 2, totalAmount: 5000},
      'equiv_general',
    );
    // One of the two General tickets goes back on sale.
    await refundOrder(t, generalOrderId, 2500, 'equiv_general');
    // An open checkout takes that seat, which also sells the event out so
    // resale can open.
    await openOrder(t, holderId, {
      eventId,
      tier: GENERAL,
      quantity: 1,
      totalAmount: 2500,
    });
    const [keptTicketId, refundedTicketId] = await ticketIdsOfOrder(
      t,
      sellerOrderId,
    );
    await resellTicket(t, {
      eventId,
      sellerId,
      ticketId: keptTicketId,
      buyerId: keeperId,
      ref: 'equiv_resale_kept',
    });
    const refundedResaleOrderId = await resellTicket(t, {
      eventId,
      sellerId,
      ticketId: refundedTicketId,
      buyerId: refundedBuyerId,
      ref: 'equiv_resale_refunded',
    });
    await refundOrder(t, refundedResaleOrderId, 1500, 'equiv_resale_refunded');

    const inventory = await readInventory(t, inventoryId);
    expect(inventory.soldCount).toBe(3);
    expect(inventory.heldCount).toBe(1);
    expect(inventory.tierCounts).toEqual({
      [EARLY]: {soldCount: 2, heldCount: 0},
      [GENERAL]: {soldCount: 1, heldCount: 1},
    });
    const rebuilt = await rebuildCounts(t, eventId);
    expect(rebuilt).toEqual(inventory.tierCounts);
    const tierTotals = Object.values(rebuilt);
    expect(tierTotals.reduce((sum, tier) => sum + tier.soldCount, 0)).toBe(
      inventory.soldCount,
    );
    expect(tierTotals.reduce((sum, tier) => sum + tier.heldCount, 0)).toBe(
      inventory.heldCount,
    );
  });
});

describe('late payment for a tier the organizer has removed', () => {
  it('refunds instead of issuing tickets for a tier the event no longer has', async () => {
    const t = convexTest();
    const {eventId, inventoryId} = await seedTieredEvent(t);
    const adminId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Late Admin',
      email: 'late-tier-admin@example.com',
      isRootAdmin: true,
    });
    const buyer = await createUser(t, 'Late Buyer');
    const order = await openOrder(t, buyer, {
      eventId,
      tier: EARLY,
      quantity: 1,
      totalAmount: 1500,
    });
    // The hold expires, which frees the tier, and the organizer removes it.
    await t.mutation(internal.orders.core.expire, {
      orderId: order.orderId,
      force: true,
    });
    await t
      .withIdentity({subject: adminId})
      .mutation(api.events.management.update, {
        id: eventId,
        ticketTiers: [
          {
            id: GENERAL,
            name: 'General',
            pricing: {kind: 'fixed', priceCents: 2500},
          },
        ],
      });

    const result = await t.mutation(
      internal.orders.core.prepareStripeOrderSettlement,
      {
        orderId: order.orderId,
        stripePaymentIntentId: 'pi_late_removed_tier',
        stripeChargeId: 'ch_late_removed_tier',
      },
    );

    expect(result.outcome).toBe('refund_required');
    const tickets = await t.run(async (ctx) =>
      ctx.db
        .query('tickets')
        .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
        .collect(),
    );
    expect(tickets).toHaveLength(0);
    expect((await readInventory(t, inventoryId)).soldCount).toBe(0);
  });
});

describe('events that sold tickets before per-tier counting', () => {
  async function seedLegacyEventWithSales(t: ReturnType<typeof convexTest>) {
    const adminId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Legacy Admin',
      email: 'legacy-tier-admin@example.com',
      isRootAdmin: true,
    });
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {name: 'Legacy Limit Org', isPlatformOrganizer: true},
    );
    const eventId = await t.mutation(api.testing.events.seedLegacyPricedEvent, {
      organizerId,
      title: 'Legacy Limit Event',
      price: 2000,
      supporterDefaultPrice: 3000,
      totalTickets: 50,
    });
    const earlierBuyer = await createUser(t, 'Earlier Buyer');
    for (let i = 0; i < 2; i++) {
      await t.mutation(api.testing.tickets.seedTicket, {
        userId: earlierBuyer,
        eventId,
        status: 'valid',
        tier: 'regular',
        trustSource: 'open_access',
      });
    }
    const inventoryId = await t.run(async (ctx) => {
      const event = await ctx.db.get('events', eventId);
      return event!.inventoryId!;
    });
    return {
      eventId,
      inventoryId,
      asAdmin: t.withIdentity({subject: adminId}),
    };
  }

  const classicTiers = (regularLimit?: number) => [
    {
      id: 'regular',
      name: 'Regular',
      pricing: {kind: 'fixed' as const, priceCents: 2000},
      ...(regularLimit !== undefined ? {limit: regularLimit} : {}),
    },
    {
      id: 'supporter',
      name: 'Supporter',
      pricing: {kind: 'range' as const, minCents: 3000},
    },
  ];

  it('counts earlier sales and open holds against a limit set before the backfill', async () => {
    const t = convexTest();
    const {eventId, inventoryId, asAdmin} = await seedLegacyEventWithSales(t);
    const holder = await createUser(t, 'Window Holder');
    const next = await createUser(t, 'Next Buyer');
    await openOrder(t, holder, {
      eventId,
      tier: 'regular',
      quantity: 1,
      totalAmount: 2000,
    });

    // Two sold earlier plus one held now: a limit of 3 is already reached.
    await asAdmin.mutation(api.events.management.update, {
      id: eventId,
      ticketTiers: classicTiers(3),
    });

    expect((await readInventory(t, inventoryId)).tierCounts).toEqual({
      regular: {soldCount: 2, heldCount: 1},
    });
    await expect(
      openOrder(t, next, {
        eventId,
        tier: 'regular',
        quantity: 1,
        totalAmount: 2000,
      }),
    ).rejects.toThrow('The Regular tier is sold out');
  });

  it('refuses to remove a tier held only by a checkout opened before counts existed', async () => {
    const t = convexTest();
    const {eventId, asAdmin} = await seedLegacyEventWithSales(t);
    const holder = await createUser(t, 'Supporter Holder');
    await openOrder(t, holder, {
      eventId,
      tier: 'supporter',
      quantity: 1,
      totalAmount: 3000,
    });

    await expect(
      asAdmin.mutation(api.events.management.update, {
        id: eventId,
        ticketTiers: [classicTiers()[0]],
      }),
    ).rejects.toThrow('cannot be removed');
  });
});

describe('tier limits in buyer and organizer read models', () => {
  it('reports what each limited tier has left, capped at the per-person maximum', async () => {
    const t = convexTest();
    const {eventId} = await seedTieredEvent(t, {
      totalTickets: 50,
      tiers: [
        {...ticketTiers[0], limit: 10},
        ticketTiers[1],
        {
          id: 'tier_patron',
          name: 'Patron',
          pricing: {kind: 'fixed' as const, priceCents: 5000},
          limit: 20,
        },
      ],
    });
    const buyer = await createUser(t, 'Pace Buyer');
    const viewer = await createUser(t, 'Pace Viewer');
    for (let i = 0; i < 3; i++) {
      await openOrder(t, await createUser(t, `Pace Holder ${i}`), {
        eventId,
        tier: EARLY,
        quantity: 2,
        totalAmount: 3000,
      });
    }
    await openOrder(t, buyer, {
      eventId,
      tier: EARLY,
      quantity: 1,
      totalAmount: 1500,
    });
    const availabilityFor = (userId: Id<'users'> | null) =>
      (userId ? t.withIdentity({subject: userId}) : t).query(
        api.events.public.getAvailability,
        {eventId, now: Date.now()},
      );

    // Early Bird: 10 - 7 held = 3, below the cap of 4. Patron: 20 left,
    // reported as the cap. General has no limit and no entry.
    for (const userId of [viewer, null]) {
      expect((await availabilityFor(userId))?.tierRemaining).toEqual({
        [EARLY]: 3,
        tier_patron: 4,
      });
    }

    // The hold path enforces the same number.
    await expect(
      openOrder(t, viewer, {
        eventId,
        tier: EARLY,
        quantity: 4,
        totalAmount: 6000,
      }),
    ).rejects.toThrow('Only 3 left in the Early Bird tier');
  });

  it('marks the event sold out once every limited tier is exhausted', async () => {
    const t = convexTest();
    const {eventId} = await seedTieredEvent(t, {
      totalTickets: 50,
      tiers: [ticketTiers[0], {...ticketTiers[1], limit: 1}],
    });
    const first = await createUser(t, 'First Buyer');
    const second = await createUser(t, 'Second Buyer');
    await openOrder(t, first, {
      eventId,
      tier: EARLY,
      quantity: 2,
      totalAmount: 3000,
    });
    await openOrder(t, second, {
      eventId,
      tier: GENERAL,
      quantity: 1,
      totalAmount: 2500,
    });

    // Read as someone else: each holder's own view counts their hold as
    // released.
    const viewer = await createUser(t, 'Sold Out Viewer');
    const availability = await t
      .withIdentity({subject: viewer})
      .query(api.events.public.getAvailability, {eventId, now: Date.now()});

    expect(availability?.isSoldOut).toBe(true);
    expect(availability?.soldOutTierIds).toEqual([EARLY, GENERAL]);
  });

  it('reports each tier with its limit, ticket count, and revenue in the management summary', async () => {
    const t = convexTest();
    const {eventId} = await seedTieredEvent(t);
    const adminId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Summary Admin',
      email: 'tier-summary-admin@example.com',
      isRootAdmin: true,
    });
    const buyer = await createUser(t, 'First Buyer');
    const order = await openOrder(t, buyer, {
      eventId,
      tier: EARLY,
      quantity: 2,
      totalAmount: 3000,
    });
    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: order.orderId,
      stripePaymentIntentId: 'pi_tier_summary',
      stripeChargeId: 'ch_tier_summary',
      note: 'tier_summary_settle',
    });

    const summary = await t
      .withIdentity({subject: adminId})
      .query(internal.events.management.getManagementSummaryInternal, {
        eventId,
        requestUserId: adminId,
      });
    const purchases = await t
      .withIdentity({subject: adminId})
      .query(internal.events.management.getManagementPurchasesInternal, {
        eventId,
        requestUserId: adminId,
      });

    expect(summary.tierBreakdown).toEqual([
      {
        tierId: EARLY,
        name: 'Early Bird',
        limit: 2,
        ticketCount: 2,
        grossCents: 3000,
        netCents: expect.any(Number),
        quantity: 2,
      },
      {
        tierId: GENERAL,
        name: 'General',
        ticketCount: 0,
        grossCents: 0,
        netCents: 0,
        quantity: 0,
      },
    ]);
    expect(purchases.purchases[0]).toMatchObject({
      tier: EARLY,
      tierName: 'Early Bird',
      tickets: [
        {tier: EARLY, tierName: 'Early Bird'},
        {tier: EARLY, tierName: 'Early Bird'},
      ],
    });
  });
});

describe('stopped tiers in inventory math', () => {
  const stoppedGeneral = [
    ticketTiers[0],
    {...ticketTiers[1], salesStopped: true},
  ];

  it('counts a stopped tier as nothing left, even when it has no limit', () => {
    const inventory = {
      soldCount: 1,
      heldCount: 0,
      tierCounts: {[EARLY]: {soldCount: 1, heldCount: 0}},
    };
    // Only Early Bird is on sale, with one of its two left.
    expect(
      getRemainingPrimaryInventory(
        {totalTickets: 100, ticketTiers: stoppedGeneral},
        inventory,
      ),
    ).toBe(1);
    expect(
      getRemainingPrimaryInventory(
        {
          totalTickets: 100,
          ticketTiers: stoppedGeneral.map((tier) => ({
            ...tier,
            salesStopped: true,
          })),
        },
        inventory,
      ),
    ).toBe(0);
  });

  it('never lists a stopped tier as sold out', () => {
    const inventory = {tierCounts: {[EARLY]: {soldCount: 2, heldCount: 0}}};
    expect(getSoldOutTicketTierIds({ticketTiers}, inventory)).toEqual([EARLY]);
    expect(
      getSoldOutTicketTierIds(
        {
          ticketTiers: [
            {...ticketTiers[0], salesStopped: true},
            ticketTiers[1],
          ],
        },
        inventory,
      ),
    ).toEqual([]);
  });
});

describe('stopping and resuming sales of a tier', () => {
  async function seedWithAdmin(
    t: ReturnType<typeof convexTest>,
    overrides: Parameters<typeof seedTieredEvent>[1] = {},
  ) {
    const seeded = await seedTieredEvent(t, overrides);
    const adminId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Stop Admin',
      email: 'tier-stop-admin@example.com',
      isRootAdmin: true,
    });
    const asAdmin = t.withIdentity({subject: adminId});
    const setGeneralStopped = (salesStopped: boolean) =>
      asAdmin.mutation(api.events.management.update, {
        id: seeded.eventId,
        ticketTiers: [
          ticketTiers[0],
          {...(overrides.tiers ?? ticketTiers)[1], salesStopped},
        ],
      });
    return {...seeded, setGeneralStopped};
  }

  it('refuses a new purchase of a stopped tier with TIER_NOT_ON_SALE, and sells again once resumed', async () => {
    const t = convexTest();
    const {eventId, inventoryId, setGeneralStopped} = await seedWithAdmin(t);
    const buyer = await createUser(t, 'Stopped Buyer');
    const buyGeneral = () =>
      openOrder(t, buyer, {
        eventId,
        tier: GENERAL,
        quantity: 1,
        totalAmount: 2500,
      });

    await setGeneralStopped(true);
    let thrown: unknown;
    try {
      await buyGeneral();
    } catch (error) {
      thrown = error;
    }
    expect(String(thrown)).toContain('TIER_NOT_ON_SALE');
    expect(String(thrown)).toContain('The General tier is not on sale');
    expect((await readInventory(t, inventoryId)).heldCount).toBe(0);

    // Other tiers keep selling while one is stopped.
    await expect(
      openOrder(t, buyer, {
        eventId,
        tier: EARLY,
        quantity: 1,
        totalAmount: 1500,
      }),
    ).resolves.toMatchObject({orderId: expect.any(String)});

    await setGeneralStopped(false);
    await expect(buyGeneral()).resolves.toMatchObject({
      orderId: expect.any(String),
    });
  });

  it('completes a checkout that was already open when sales stopped', async () => {
    const t = convexTest();
    const {eventId, inventoryId, setGeneralStopped} = await seedWithAdmin(t);
    const buyer = await createUser(t, 'In Flight Buyer');
    const order = await openOrder(t, buyer, {
      eventId,
      tier: GENERAL,
      quantity: 2,
      totalAmount: 5000,
    });

    await setGeneralStopped(true);
    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: order.orderId,
      stripePaymentIntentId: 'pi_stopped_in_flight',
      stripeChargeId: 'ch_stopped_in_flight',
      note: 'stopped_in_flight_settle',
    });

    const inventory = await readInventory(t, inventoryId);
    expect(inventory.soldCount).toBe(2);
    expect(inventory.heldCount).toBe(0);
    expect(inventory.tierCounts?.[GENERAL]).toEqual({
      soldCount: 2,
      heldCount: 0,
    });
    const tickets = await t.run(async (ctx) =>
      ctx.db
        .query('tickets')
        .withIndex('by_order', (q) => q.eq('orderId', order.orderId))
        .collect(),
    );
    expect(tickets.map((ticket) => ticket.status)).toEqual(['valid', 'valid']);
  });

  it('honours a late payment for a hold that expired before the stop', async () => {
    const t = convexTest();
    const {eventId, inventoryId, setGeneralStopped} = await seedWithAdmin(t);
    const buyer = await createUser(t, 'Late Stopped Buyer');
    const order = await openOrder(t, buyer, {
      eventId,
      tier: GENERAL,
      quantity: 1,
      totalAmount: 2500,
    });
    await t.mutation(internal.orders.core.expire, {
      orderId: order.orderId,
      force: true,
    });
    await setGeneralStopped(true);

    const result = await t.mutation(
      internal.orders.core.prepareStripeOrderSettlement,
      {
        orderId: order.orderId,
        stripePaymentIntentId: 'pi_late_stopped',
        stripeChargeId: 'ch_late_stopped',
      },
    );

    expect(result.outcome).toBe('completed');
    expect((await readInventory(t, inventoryId)).tierCounts?.[GENERAL]).toEqual(
      {soldCount: 1, heldCount: 0},
    );
  });

  it('marks the event sold out once the tiers still on sale are exhausted, without calling the stopped tier sold out', async () => {
    const t = convexTest();
    const {eventId, setGeneralStopped} = await seedWithAdmin(t, {
      totalTickets: 50,
    });
    const buyer = await createUser(t, 'Exhausting Buyer');
    // The holder's own view counts their hold as released, so read the event
    // as someone else.
    const viewer = await createUser(t, 'Exhaustion Viewer');
    await openOrder(t, buyer, {
      eventId,
      tier: EARLY,
      quantity: 2,
      totalAmount: 3000,
    });
    const availability = () =>
      t
        .withIdentity({subject: viewer})
        .query(api.events.public.getAvailability, {eventId, now: Date.now()});

    // General has no limit, so the event still has tickets to sell.
    expect(await availability()).toMatchObject({
      isSoldOut: false,
      soldOutTierIds: [EARLY],
    });

    await setGeneralStopped(true);
    const stopped = await availability();
    expect(stopped?.isSoldOut).toBe(true);
    expect(stopped?.soldOutTierIds).toEqual([EARLY]);

    await setGeneralStopped(false);
    expect((await availability())?.isSoldOut).toBe(false);
  });
});

describe('vetted-only tiers on a public event', () => {
  it('sells the tier only to vetted buyers, records why they were let in, and shows it locked to the rest', async () => {
    const t = convexTest();
    const {eventId} = await seedTieredEvent(t, {resaleEnabled: true});
    const organizerId = await t.run(
      async (ctx) => (await ctx.db.get('events', eventId))!.organizerId,
    );
    const adminId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Vetted Tier Admin',
      email: 'vetted-tier-admin@example.com',
      isRootAdmin: true,
    });
    // Narrowed through the organizer save path, as the editor will do it.
    await t
      .withIdentity({subject: adminId})
      .mutation(api.events.management.update, {
        id: eventId,
        ticketTiers: [
          ticketTiers[0],
          {...ticketTiers[1], visibility: 'public_viewable'},
        ],
      });

    const unvettedId = await createUser(t, 'Unvetted Buyer');
    const memberId = await createUser(t, 'Member Buyer');
    await t.mutation(api.testing.users.makeUserVetted, {
      userId: memberId,
      organizerId,
    });
    const guestToken = 'vetted-tier-guest-token';
    await t.mutation(api.testing.guest_sessions.seedGuestSession, {
      email: 'vetted-tier-guest@example.com',
      clientKey: 'vetted-tier-guest-client',
      sessionToken: guestToken,
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      lastActiveAt: Date.now(),
    });

    const unvettedBuyers = {
      'signed-in user': (tier: string, totalAmount: number) =>
        openOrder(t, unvettedId, {eventId, tier, quantity: 1, totalAmount}),
      guest: (tier: string, totalAmount: number) =>
        t.mutation(api.orders.core.openForGuest, {
          sessionToken: guestToken,
          eventId,
          tier,
          quantity: 1,
          totalAmount,
          termsAccepted: true,
        }),
    };
    for (const [buyer, open] of Object.entries(unvettedBuyers)) {
      await expect(open(GENERAL, 2500), buyer).rejects.toThrow(
        'TIER_VETTED_ONLY',
      );
      await expect(open(EARLY, 1500), buyer).resolves.toMatchObject({
        orderId: expect.any(String),
      });
    }
    // Refused before any listing lookup, so no listing is needed.
    await expect(
      t
        .withIdentity({subject: unvettedId})
        .mutation(api.orders.core.openResale, {
          eventId,
          tier: GENERAL,
          totalAmount: 2500,
        }),
    ).rejects.toThrow('TIER_VETTED_ONLY');

    const memberOrder = await openOrder(t, memberId, {
      eventId,
      tier: GENERAL,
      quantity: 1,
      totalAmount: 2500,
    });
    const stored = await t.run(async (ctx) =>
      ctx.db.get('ticket_orders', memberOrder.orderId),
    );
    expect(stored?.trustSource).toBe('direct');

    // The event page shows the tier locked to exactly the callers checkout
    // refuses, anonymous visitors included.
    const lockedTierIds = async (userId?: Id<'users'>) => {
      const caller = userId ? t.withIdentity({subject: userId}) : t;
      const availability = await caller.query(
        api.events.public.getAvailability,
        {eventId, now: Date.now()},
      );
      return availability?.lockedTierIds;
    };
    expect(await lockedTierIds()).toEqual([GENERAL]);
    expect(await lockedTierIds(unvettedId)).toEqual([GENERAL]);
    expect(await lockedTierIds(memberId)).toEqual([]);

    // On a gated event the event gate already refuses the unvetted buyer, so
    // no tier is locked on top of it.
    await t
      .withIdentity({subject: adminId})
      .mutation(api.events.management.update, {
        id: eventId,
        visibility: 'public_viewable',
      });
    expect(await lockedTierIds(unvettedId)).toEqual([]);
  });

  it('keeps resale on every tier for vetted buyers once one tier is vetted-only', async () => {
    const t = convexTest();
    // Capacity 2, so the seller's two Early Bird tickets sell the event out.
    const {eventId} = await seedTieredEvent(t, {
      resaleEnabled: true,
      totalTickets: 2,
    });
    const organizerId = await t.run(
      async (ctx) => (await ctx.db.get('events', eventId))!.organizerId,
    );
    const adminId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Vetted Resale Admin',
      email: 'vetted-resale-admin@example.com',
      isRootAdmin: true,
    });
    const sellerId = await createUser(t, 'Vetted Resale Seller');
    const unvettedId = await createUser(t, 'Vetted Resale Outsider');
    const memberId = await createUser(t, 'Vetted Resale Member');
    await t.mutation(api.testing.users.makeUserVetted, {
      userId: memberId,
      organizerId,
    });

    const sellerOrder = await openOrder(t, sellerId, {
      eventId,
      tier: EARLY,
      quantity: 2,
      totalAmount: 3000,
    });
    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: sellerOrder.orderId,
      stripePaymentIntentId: 'pi_vetted_resale_seller',
      stripeChargeId: 'ch_vetted_resale_seller',
      note: 'vetted_resale_seller_settle',
    });
    const sellerTicketId = await t.run(async (ctx) => {
      const ticket = await ctx.db
        .query('tickets')
        .withIndex('by_order', (q) => q.eq('orderId', sellerOrder.orderId))
        .first();
      return ticket!._id;
    });
    await t.mutation(api.testing.resale.seedResaleListing, {
      ticketId: sellerTicketId,
      eventId,
      sellerId,
      status: 'listed',
    });

    // Both sign up for alerts while every tier is public. Then General goes
    // vetted-only, and Early Bird, the tier on resale, stays public.
    const subscribe = (userId: Id<'users'>) =>
      t
        .withIdentity({subject: userId})
        .mutation(api.resale.listings.subscribeToResaleNotifications, {
          eventId,
        });
    await subscribe(unvettedId);
    await subscribe(memberId);
    await t
      .withIdentity({subject: adminId})
      .mutation(api.events.management.update, {
        id: eventId,
        ticketTiers: [
          ticketTiers[0],
          {...ticketTiers[1], visibility: 'public_viewable'},
        ],
      });

    // The event page offers resale, and the alert sign-up, only to callers
    // who can buy it.
    const resaleView = async (userId?: Id<'users'>) => {
      const caller = userId ? t.withIdentity({subject: userId}) : t;
      const availability = await caller.query(
        api.events.public.getAvailability,
        {eventId, now: Date.now()},
      );
      return {
        resaleEnabled: availability?.resaleEnabled,
        resaleAvailable: availability?.resaleAvailable,
        resaleTierIds: availability?.resaleTierIds,
        isSubscribed: availability?.isSubscribedToResaleNotifications,
      };
    };
    expect(await resaleView(memberId)).toEqual({
      resaleEnabled: true,
      resaleAvailable: 1,
      resaleTierIds: [EARLY],
      isSubscribed: true,
    });
    expect(await resaleView(unvettedId)).toEqual({
      resaleEnabled: false,
      resaleAvailable: 0,
      resaleTierIds: [],
      isSubscribed: false,
    });
    expect((await resaleView()).resaleEnabled).toBe(false);

    await t.mutation(
      internal.resale.listings.notifySubscribersForListedTicket,
      {
        eventId,
        sellerId,
      },
    );
    const alertCount = async (name: string) =>
      (
        await t.query(api.testing.email.getSentEmails, {
          to: `${name.toLowerCase().replaceAll(' ', '-')}@example.com`,
        })
      ).length;
    expect(await alertCount('Vetted Resale Member')).toBe(1);
    expect(await alertCount('Vetted Resale Outsider')).toBe(0);
    await expect(subscribe(unvettedId)).rejects.toThrow(
      'Not authorized to subscribe',
    );

    const openResale = (userId: Id<'users'>) =>
      t.withIdentity({subject: userId}).mutation(api.orders.core.openResale, {
        eventId,
        tier: EARLY,
        totalAmount: 1500,
      });
    await expect(openResale(unvettedId)).rejects.toThrow('RESALE_VETTED_ONLY');
    await expect(openResale(memberId)).resolves.toMatchObject({
      orderId: expect.any(String),
    });
  });
});

describe('resale holds when the organizer resumes primary sales', () => {
  // Early Bird sells out to the seller, General is stopped, so resale opens.
  // The buyer then holds the seller's listing before General is resumed.
  async function seedResaleHeldThenResumed(t: ReturnType<typeof convexTest>) {
    const {eventId} = await seedTieredEvent(t, {resaleEnabled: true});
    const adminId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Resume Admin',
      email: 'tier-resume-admin@example.com',
      isRootAdmin: true,
    });
    const setGeneralStopped = (salesStopped: boolean) =>
      t
        .withIdentity({subject: adminId})
        .mutation(api.events.management.update, {
          id: eventId,
          ticketTiers: [ticketTiers[0], {...ticketTiers[1], salesStopped}],
        });
    const sellerId = await createUser(t, 'Resale Seller');
    const buyerId = await createUser(t, 'Resale Buyer');

    const sellerOrder = await openOrder(t, sellerId, {
      eventId,
      tier: EARLY,
      quantity: 2,
      totalAmount: 3000,
    });
    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: sellerOrder.orderId,
      stripePaymentIntentId: 'pi_resale_seller',
      stripeChargeId: 'ch_resale_seller',
      note: 'resale_seller_settle',
    });
    await setGeneralStopped(true);

    const sellerTicketId = await t.run(async (ctx) => {
      const ticket = await ctx.db
        .query('tickets')
        .withIndex('by_order', (q) => q.eq('orderId', sellerOrder.orderId))
        .first();
      return ticket!._id;
    });
    await t.mutation(api.testing.resale.seedResaleListing, {
      ticketId: sellerTicketId,
      eventId,
      sellerId,
      status: 'listed',
    });

    const openResale = () =>
      t.withIdentity({subject: buyerId}).mutation(api.orders.core.openResale, {
        eventId,
        tier: EARLY,
        totalAmount: 1500,
      });
    const resaleOrder = await openResale();
    await setGeneralStopped(false);

    return {eventId, resaleOrder, openResale};
  }

  it('resumes the buyer own resale hold on re-entry after a tier resumes', async () => {
    const t = convexTest();
    const {resaleOrder, openResale} = await seedResaleHeldThenResumed(t);

    const again = await openResale();

    expect(again.orderId).toBe(resaleOrder.orderId);
  });

  it('still refuses a new resale checkout once primary tickets are back on sale', async () => {
    const t = convexTest();
    const {eventId} = await seedResaleHeldThenResumed(t);
    const otherBuyer = await createUser(t, 'Other Resale Buyer');

    await expect(
      t
        .withIdentity({subject: otherBuyer})
        .mutation(api.orders.core.openResale, {
          eventId,
          tier: EARLY,
          totalAmount: 1500,
        }),
    ).rejects.toThrow('only available when the event is sold out');
  });

  // Settlement no longer re-runs the sold-out gate (#424), so a resumed tier
  // does not turn a paid resale hold into a refund.
  it('delivers a late resale payment on an expired hold after primary tickets are back on sale', async () => {
    const t = convexTest();
    const {resaleOrder} = await seedResaleHeldThenResumed(t);
    await t.mutation(internal.orders.core.expire, {
      orderId: resaleOrder.orderId,
      force: true,
    });

    const result = await t.mutation(
      internal.orders.core.prepareStripeOrderSettlement,
      {
        orderId: resaleOrder.orderId,
        stripePaymentIntentId: 'pi_resale_late_resumed',
        stripeChargeId: 'ch_resale_late_resumed',
      },
    );

    expect(result.outcome).toBe('completed');
  });

  it('rejects listing tickets from removed or free tiers for resale', async () => {
    const t = convexTest();
    const {eventId} = await seedTieredEvent(t, {
      resaleEnabled: true,
      tiers: [
        {
          id: EARLY,
          name: 'Early Bird',
          pricing: {kind: 'fixed', priceCents: 1500},
        },
        {id: 'comp', name: 'Comp', pricing: {kind: 'fixed', priceCents: 0}},
      ],
    });
    const sellerId = await createUser(t, 'Resale Guard Seller');
    const freeTicketId = await t.mutation(api.testing.tickets.seedTicket, {
      userId: sellerId,
      eventId,
      status: 'valid',
      tier: 'comp',
      trustSource: 'open_access',
    });
    const removedTicketId = await t.mutation(api.testing.tickets.seedTicket, {
      userId: sellerId,
      eventId,
      status: 'valid',
      tier: 'legacy_deleted',
      trustSource: 'open_access',
    });

    await expect(
      t
        .withIdentity({subject: sellerId})
        .mutation(api.resale.listings.listTicketForResale, {
          ticketId: freeTicketId,
        }),
    ).rejects.toThrow('Free tickets cannot be listed for resale');
    await expect(
      t
        .withIdentity({subject: sellerId})
        .mutation(api.resale.listings.listTicketForResale, {
          ticketId: removedTicketId,
        }),
    ).rejects.toThrow('no longer available for resale');
  });

  it('rejects sub-50-cent paid checkouts and blocks refunds while a resale listing is pending', async () => {
    const t = convexTest();
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Min Charge Org',
        isPlatformOrganizer: true,
      },
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Min Charge Event',
      date: '2030-12-15',
      visibility: 'public',
      ticketSalesStatus: 'active',
      resaleEnabled: true,
      totalTickets: 2,
      organizerId,
      ticketTiers: [
        {
          id: EARLY,
          name: 'Sliding',
          pricing: {kind: 'range', minCents: 0, maxCents: 2000},
        },
      ],
    });
    const buyerId = await createUser(t, 'Min Charge Buyer');

    await expect(
      t.withIdentity({subject: buyerId}).mutation(api.orders.core.open, {
        eventId,
        quantity: 1,
        tier: EARLY,
        totalAmount: 25,
      }),
    ).rejects.toThrow('at least $0.50');

    // Seed a completed paid order + ticket with a pending resale listing.
    const sellerId = await createUser(t, 'Pending Refund Seller');
    const sellerOrderId = await t.mutation(api.testing.orders.seedPayment, {
      userId: sellerId,
      eventId,
      amount: 1500,
      quantity: 1,
      status: 'completed',
      tier: EARLY,
      stripePaymentIntentId: 'pi_pending_resale_refund',
      trustSource: 'open_access',
    });
    const ticketId = await t.mutation(api.testing.tickets.seedTicket, {
      userId: sellerId,
      eventId,
      orderId: sellerOrderId,
      status: 'valid',
      tier: EARLY,
      trustSource: 'open_access',
    });
    await t.mutation(api.testing.resale.seedResaleListing, {
      ticketId,
      eventId,
      sellerId,
      status: 'pending',
    });

    const refundInfo = await t.run((ctx) =>
      getSingleTicketRefundInfo(ctx, ticketId),
    );
    expect(refundInfo).toEqual({
      canRefund: false,
      refundAmount: 0,
      reason: 'Ticket has a resale checkout in progress',
    });
  });

  it('cancels listed resale listings when an external refund settles', async () => {
    const t = convexTest();
    const {eventId} = await seedTieredEvent(t, {
      resaleEnabled: true,
      tiers: [
        {
          id: EARLY,
          name: 'Early Bird',
          pricing: {kind: 'fixed', priceCents: 1500},
        },
      ],
    });
    const sellerId = await createUser(t, 'Ext Refund Seller');
    const orderId = await t.mutation(api.testing.orders.seedPayment, {
      userId: sellerId,
      eventId,
      amount: 1500,
      quantity: 1,
      status: 'completed',
      tier: EARLY,
      stripePaymentIntentId: 'pi_ext_refund_resale',
      trustSource: 'open_access',
    });
    const ticketId = await t.mutation(api.testing.tickets.seedTicket, {
      userId: sellerId,
      eventId,
      orderId,
      status: 'valid',
      tier: EARLY,
      trustSource: 'open_access',
    });
    const listingId = await t.mutation(api.testing.resale.seedResaleListing, {
      ticketId,
      eventId,
      sellerId,
      status: 'listed',
    });

    await t.mutation(internal.orders.core.applyExternalRefund, {
      orderId,
      stripeRefundId: 're_ext_cancel_1',
      refundedAmountCents: 1500,
    });

    const listing = await t.run(async (ctx) =>
      ctx.db.get('resale_listings', listingId),
    );
    expect(listing?.status).toBe('cancelled');
  });

  it('excludes sub-$0.50 resale tiers from listing creation and availability, and marks unpurchasable 1-left 25c tier sold out', async () => {
    const t = convexTest();
    const {eventId} = await seedTieredEvent(t, {
      resaleEnabled: true,
      totalTickets: 2,
      tiers: [
        {
          id: EARLY,
          name: 'Quarter',
          pricing: {kind: 'fixed', priceCents: 50},
          limit: 2,
        },
        {
          id: GENERAL,
          name: 'Standard',
          pricing: {kind: 'fixed', priceCents: 2000},
        },
      ],
    });
    // Saves refuse a 25c tier, but one stored before that rule can still exist.
    await t.run(async (ctx) => {
      const event = await ctx.db.get('events', eventId);
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Test seed: a tier the current save rules refuse.
      await ctx.db.patch('events', eventId, {
        ticketTiers: event?.ticketTiers?.map((tier) =>
          tier.id === EARLY
            ? {...tier, pricing: {kind: 'fixed' as const, priceCents: 25}}
            : tier,
        ),
      });
    });
    const sellerId = await createUser(t, 'Quarter Seller');
    const buyerId = await createUser(t, 'Quarter Buyer');
    const ticketId = await t.mutation(api.testing.tickets.seedTicket, {
      userId: sellerId,
      eventId,
      status: 'valid',
      tier: EARLY,
      trustSource: 'open_access',
    });

    // Listing a 25c ticket for resale fails (single resale ticket cannot reach $0.50).
    await expect(
      t
        .withIdentity({subject: sellerId})
        .mutation(api.resale.listings.listTicketForResale, {ticketId}),
    ).rejects.toThrow('$0.50 minimum');

    // Even if a listing already existed before repricing to 25c, resaleTierIds omits it.
    await t.mutation(api.testing.resale.seedResaleListing, {
      ticketId,
      eventId,
      sellerId,
      status: 'listed',
    });
    // Mark 1 of 2 Quarter tickets sold so only 1 remains (25c < 50c -> unpurchasable).
    await t.run(async (ctx) => {
      const ev = await ctx.db.get('events', eventId);
      if (ev?.inventoryId) {
        // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Test seed: leave 1 ticket remaining in 25c tier.
        await ctx.db.patch('event_inventory', ev.inventoryId, {
          soldCount: 1,
          tierCounts: {[EARLY]: {soldCount: 1, heldCount: 0}},
        });
      }
    });

    const availability = await t
      .withIdentity({subject: buyerId})
      .query(api.events.public.getAvailability, {eventId, now: Date.now()});
    expect(availability?.soldOutTierIds).toContain(EARLY);
    expect(availability?.tierRemaining[EARLY]).toBe(0);
    expect(availability?.resaleTierIds).not.toContain(EARLY);

    // When 1 event seat remains and a 25c tier still has 2 of its own limit left,
    // both soldOutTierIds and tierRemaining agree it is unpurchasable (0 left).
    await t.run(async (ctx) => {
      const ev = await ctx.db.get('events', eventId);
      if (ev?.inventoryId) {
        // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Test seed: 1 event seat remaining overall while Quarter tier has 2 left.
        await ctx.db.patch('event_inventory', ev.inventoryId, {
          soldCount: 1,
          tierCounts: {[GENERAL]: {soldCount: 1, heldCount: 0}},
        });
      }
    });
    const oneEventSeatLeft = await t
      .withIdentity({subject: buyerId})
      .query(api.events.public.getAvailability, {eventId, now: Date.now()});
    expect(oneEventSeatLeft?.soldOutTierIds).toContain(EARLY);
    expect(oneEventSeatLeft?.tierRemaining[EARLY]).toBe(0);

    // When the entire event is sold out (capacityRemaining === 0), unlimited
    // tiers (GENERAL) are NOT marked in per-tier soldOutTierIds.
    await t.run(async (ctx) => {
      const ev = await ctx.db.get('events', eventId);
      if (ev?.inventoryId) {
        // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Test seed: exhaust event capacity via GENERAL tier.
        await ctx.db.patch('event_inventory', ev.inventoryId, {
          soldCount: 2,
          tierCounts: {[GENERAL]: {soldCount: 2, heldCount: 0}},
        });
      }
    });
    const fullEvent = await t
      .withIdentity({subject: buyerId})
      .query(api.events.public.getAvailability, {eventId, now: Date.now()});
    expect(fullEvent?.isSoldOut).toBe(true);
    expect(fullEvent?.soldOutTierIds).not.toContain(GENERAL);
  });

  it('atomically cancels listed listings before Stripe refund and releases concurrent pending buyer orders on applyExternalRefund', async () => {
    const t = convexTest();
    const {eventId} = await seedTieredEvent(t, {
      resaleEnabled: true,
      tiers: [
        {
          id: EARLY,
          name: 'Early Bird',
          pricing: {kind: 'fixed', priceCents: 1500},
        },
      ],
    });
    const sellerId = await createUser(t, 'Coord Refund Seller');
    const buyerId = await createUser(t, 'Coord Resale Buyer');
    const orderId = await t.mutation(api.testing.orders.seedPayment, {
      userId: sellerId,
      eventId,
      amount: 1500,
      quantity: 1,
      status: 'completed',
      tier: EARLY,
      stripePaymentIntentId: 'pi_coord_refund',
      trustSource: 'open_access',
    });
    const ticketId = await t.mutation(api.testing.tickets.seedTicket, {
      userId: sellerId,
      eventId,
      orderId,
      status: 'valid',
      tier: EARLY,
      trustSource: 'open_access',
    });
    const listedId = await t.mutation(api.testing.resale.seedResaleListing, {
      ticketId,
      eventId,
      sellerId,
      status: 'listed',
    });

    // _prepareTicketsForRefund cancels `listed` rows before Stripe call.
    await t.mutation(internal.payments.refunds._prepareTicketsForRefund, {
      ticketIds: [ticketId],
    });
    expect(
      (await t.run((ctx) => ctx.db.get('resale_listings', listedId)))?.status,
    ).toBe('cancelled');

    // Simulate a concurrent pending listing + open buyer order when an external
    // refund arrives via webhook: applyExternalRefund releases buyer order & cancels listing.
    const buyerOrderId = await t.run(async (ctx) => {
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Test seed: insert open buyer resale order + pending listing.
      const pendingListingId = await ctx.db.insert('resale_listings', {
        ticketId,
        eventId,
        sellerId,
        status: 'pending',
        buyerId,
      });
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Test seed: insert open buyer resale order.
      const bOrderId = await ctx.db.insert('ticket_orders', {
        userId: buyerId,
        eventId,
        kind: 'resale',
        quantity: 1,
        tier: EARLY,
        amountCents: 1500,
        currency: 'USD',
        state: 'open',
        expiresAt: Date.now() + 600_000,
        resaleListingId: pendingListingId,
        trustSource: 'open_access',
      });
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Test seed: link pendingOrderId on pending listing.
      await ctx.db.patch('resale_listings', pendingListingId, {
        pendingOrderId: bOrderId,
      });
      return {bOrderId, pendingListingId};
    });

    // _prepareTicketsForRefund rejects while a pending listing exists.
    await expect(
      t.mutation(internal.payments.refunds._prepareTicketsForRefund, {
        ticketIds: [ticketId],
      }),
    ).rejects.toThrow('resale checkout in progress');

    await t.mutation(internal.orders.core.applyExternalRefund, {
      orderId,
      stripeRefundId: 're_ext_pending_cancel',
      refundedAmountCents: 1500,
    });

    const [afterListing, afterBuyerOrder] = await t.run(async (ctx) => [
      await ctx.db.get('resale_listings', buyerOrderId.pendingListingId),
      await ctx.db.get('ticket_orders', buyerOrderId.bOrderId),
    ]);
    expect(afterListing?.status).toBe('cancelled');
    expect(afterBuyerOrder?.state).toBe('released');
    expect(afterBuyerOrder?.releaseReason).toBe('cancelled');
  });
});
