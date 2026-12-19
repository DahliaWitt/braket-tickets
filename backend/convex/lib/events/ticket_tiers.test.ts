import {describe, expect, it} from 'vitest';
import {ConvexError} from 'convex/values';
import {api, internal} from '../../_generated/api';
import type {Id} from '../../_generated/dataModel';
import {convexTest} from '../../setup.testing';
import {ErrorMessages} from '../errors';
import {
  deriveLegacyTicketTiers,
  findEventTicketTier,
  formatTicketTierLineDescription,
  isUnsetLegacySupporterPricing,
  resolveEventTicketTiers,
} from './ticket_tiers';
import {
  COMMUNITY_TIER_DESCRIPTION,
  MAX_TICKET_PRICE_CENTS,
  REGULAR_TIER_DESCRIPTION,
  SUPPORTER_TIER_DESCRIPTION,
  SUPPORTER_TIER_DETAILS,
  TICKET_TIER_IN_USE_REASON,
  getTicketTierAmountError,
  validateTicketTiers,
} from '@shared/domain/ticket-tier';
import {areEventTicketTiersEqual} from './writes';

describe('deriveLegacyTicketTiers', () => {
  it('always yields regular and supporter, with supporter from its default price', () => {
    expect(
      deriveLegacyTicketTiers({price: 2000, supporterDefaultPrice: 3500}),
    ).toEqual([
      {
        id: 'regular',
        name: 'Regular',
        description: REGULAR_TIER_DESCRIPTION,
        pricing: {kind: 'fixed', priceCents: 2000},
      },
      {
        id: 'supporter',
        name: 'Supporter',
        description: SUPPORTER_TIER_DESCRIPTION,
        details: SUPPORTER_TIER_DETAILS,
        pricing: {kind: 'range', minCents: 3500},
      },
    ]);
  });

  // Old backend (lib/payments/pricing.ts on develop before custom tiers):
  // supporter min = max(supporterDefaultPrice ?? 0, price + 1). The old
  // checkout started the buyer at max(supporterDefaultPrice || 0, price + 100).
  it('accepts supporter from one cent above regular, starting checkout at one dollar above, when its default is unset or too low', () => {
    for (const supporterDefaultPrice of [undefined, 0, 2000]) {
      const supporter = deriveLegacyTicketTiers({
        price: 2000,
        supporterDefaultPrice,
      })[1];
      expect(supporter.pricing).toEqual({
        kind: 'range',
        minCents: 2001,
        defaultCents: 2100,
      });
      expect(getTicketTierAmountError(supporter.pricing, 2001)).toBeNull();
      expect(getTicketTierAmountError(supporter.pricing, 2000)).toBe(
        'below_min',
      );
    }
  });

  it('keeps a configured supporter default that is above regular by any margin as the minimum', () => {
    const supporter = deriveLegacyTicketTiers({
      price: 2000,
      supporterDefaultPrice: 2050,
    })[1];
    expect(supporter.pricing).toEqual({
      kind: 'range',
      minCents: 2050,
      defaultCents: 2100,
    });
    expect(getTicketTierAmountError(supporter.pricing, 2049)).toBe('below_min');
  });

  it('recognizes only the supporter pricing derived from an unset default', () => {
    const unset = deriveLegacyTicketTiers({price: 2000})[1].pricing;
    const configured = deriveLegacyTicketTiers({
      price: 2000,
      supporterDefaultPrice: 2050,
    })[1].pricing;
    expect(isUnsetLegacySupporterPricing(2000, unset)).toBe(true);
    expect(isUnsetLegacySupporterPricing(2500, unset)).toBe(false);
    expect(isUnsetLegacySupporterPricing(2000, configured)).toBe(false);
    expect(
      isUnsetLegacySupporterPricing(2000, {
        kind: 'range',
        minCents: 2001,
        maxCents: 9000,
        defaultCents: 2100,
      }),
    ).toBe(false);
  });

  it('treats a missing price as free and floors supporter one cent above it', () => {
    const tiers = deriveLegacyTicketTiers({});
    expect(tiers[0].pricing).toEqual({kind: 'fixed', priceCents: 0});
    expect(tiers[1].pricing).toEqual({
      kind: 'range',
      minCents: 1,
      defaultCents: 100,
    });
  });

  it('adds the community tier only when sliding scale is enabled', () => {
    const disabled = deriveLegacyTicketTiers({
      price: 2000,
      slidingScaleEnabled: false,
      slidingScaleMin: 500,
      slidingScaleMax: 1500,
    });
    expect(disabled.map((tier) => tier.id)).toEqual(['regular', 'supporter']);

    const enabled = deriveLegacyTicketTiers({
      price: 2000,
      slidingScaleEnabled: true,
      slidingScaleMin: 500,
      slidingScaleMax: 1500,
    });
    expect(enabled[2]).toEqual({
      id: 'notaflof',
      name: 'Community',
      description: COMMUNITY_TIER_DESCRIPTION,
      pricing: {kind: 'range', minCents: 500, maxCents: 1500},
    });
  });

  it('keeps the community tier open-ended when it had no maximum', () => {
    const community = deriveLegacyTicketTiers({
      price: 2000,
      slidingScaleEnabled: true,
    })[2];
    expect(community.pricing).toEqual({kind: 'range', minCents: 0});
  });

  it('turns a community range with max at or below min into a fixed price', () => {
    const community = deriveLegacyTicketTiers({
      price: 2000,
      slidingScaleEnabled: true,
      slidingScaleMin: 1000,
      slidingScaleMax: 1000,
    })[2];
    expect(community.pricing).toEqual({kind: 'fixed', priceCents: 1000});
  });
});

describe('formatTicketTierLineDescription', () => {
  it('appends ticket to a plain tier name', () => {
    expect(formatTicketTierLineDescription('Regular', 'primary')).toBe(
      'Regular ticket',
    );
    expect(formatTicketTierLineDescription('Regular', 'resale')).toBe(
      'Regular resale ticket',
    );
  });

  it('does not repeat ticket when the name already ends with it', () => {
    for (const name of ['VIP Ticket', 'vip ticket', 'Group Tickets']) {
      expect(formatTicketTierLineDescription(name, 'primary')).toBe(name);
      expect(formatTicketTierLineDescription(name, 'resale')).toBe(
        `${name} (resale)`,
      );
    }
  });

  it('still appends ticket when the word is only part of the last word', () => {
    expect(formatTicketTierLineDescription('Eticket', 'primary')).toBe(
      'Eticket ticket',
    );
  });
});

describe('resolveEventTicketTiers', () => {
  it('prefers stored tiers over legacy columns', () => {
    const ticketTiers = [
      {
        id: 'tier_a',
        name: 'Early Bird',
        pricing: {kind: 'fixed' as const, priceCents: 1000},
      },
    ];
    const event = {ticketTiers, price: 9999, slidingScaleEnabled: true};
    expect(resolveEventTicketTiers(event)).toBe(ticketTiers);
    expect(findEventTicketTier(event, 'tier_a')?.name).toBe('Early Bird');
    expect(findEventTicketTier(event, 'regular')).toBeUndefined();
  });
});

async function setupOrganizerAdmin(t: ReturnType<typeof convexTest>) {
  const adminId = await t.mutation(api.testing.users.createUserDirectly, {
    name: 'Tier Admin',
    email: 'tier-admin@example.com',
    isRootAdmin: true,
  });
  const organizerId = await t.mutation(api.testing.communities.seedOrganizer, {
    name: 'Tier Org',
    isPlatformOrganizer: true,
  });
  return {adminId, organizerId, asAdmin: t.withIdentity({subject: adminId})};
}

async function createTieredEvent(t: ReturnType<typeof convexTest>): Promise<{
  eventId: Id<'events'>;
  asAdmin: ReturnType<ReturnType<typeof convexTest>['withIdentity']>;
  tiers: Array<{id: string; name: string}>;
}> {
  const {asAdmin, organizerId} = await setupOrganizerAdmin(t);
  const eventId = await asAdmin.mutation(api.events.management.create, {
    title: 'Tiered Event',
    date: '2030-12-15T20:00:00.000Z',
    ticketTiers: [
      {
        name: '  Early Bird  ',
        description: '  First fifty  ',
        details: '  Cheaper while they last.  ',
        pricing: {kind: 'fixed', priceCents: 1500},
        limit: 50,
      },
      {name: 'General', pricing: {kind: 'fixed', priceCents: 2500}},
      {name: 'Patron', pricing: {kind: 'range', minCents: 5000}},
    ],
    totalTickets: 100,
    status: 'published',
    visibility: 'public',
    organizerId,
  });
  const event = await t.run(async (ctx) => ctx.db.get('events', eventId));
  return {eventId, asAdmin, tiers: event?.ticketTiers ?? []};
}

async function storedTiers(
  t: ReturnType<typeof convexTest>,
  eventId: Id<'events'>,
) {
  const event = await t.run(async (ctx) => ctx.db.get('events', eventId));
  return event?.ticketTiers ?? [];
}

describe('event ticket tier writes', () => {
  it('stores created tiers trimmed, in order, with distinct server-generated ids', async () => {
    const t = convexTest();
    const {eventId} = await createTieredEvent(t);
    const event = await t.run(async (ctx) => ctx.db.get('events', eventId));

    expect(event?.ticketTiers).toEqual([
      {
        id: expect.stringMatching(/^tier_[0-9a-f]{12}$/),
        name: 'Early Bird',
        description: 'First fifty',
        details: 'Cheaper while they last.',
        pricing: {kind: 'fixed', priceCents: 1500},
        limit: 50,
      },
      {
        id: expect.stringMatching(/^tier_[0-9a-f]{12}$/),
        name: 'General',
        pricing: {kind: 'fixed', priceCents: 2500},
      },
      {
        id: expect.stringMatching(/^tier_[0-9a-f]{12}$/),
        name: 'Patron',
        pricing: {kind: 'range', minCents: 5000},
      },
    ]);
    expect(new Set(event?.ticketTiers?.map((tier) => tier.id)).size).toBe(3);
    // New events never get the legacy pricing columns.
    expect(event).not.toHaveProperty('price');
    expect(event).not.toHaveProperty('supporterDefaultPrice');
  });

  it('stores a range default', async () => {
    const t = convexTest();
    const {asAdmin, organizerId} = await setupOrganizerAdmin(t);
    const eventId = await asAdmin.mutation(api.events.management.create, {
      title: 'Default Amount Event',
      date: '2030-12-15T20:00:00.000Z',
      ticketTiers: [
        {
          name: 'Scale',
          pricing: {
            kind: 'range',
            minCents: 1000,
            maxCents: 5000,
            defaultCents: 2500,
          },
        },
      ],
      totalTickets: 10,
      status: 'draft',
      visibility: 'private',
      organizerId,
    });

    expect((await storedTiers(t, eventId))[0]?.pricing).toEqual({
      kind: 'range',
      minCents: 1000,
      maxCents: 5000,
      defaultCents: 2500,
    });
  });

  it('rejects a client-chosen tier id on create', async () => {
    const t = convexTest();
    const {asAdmin, organizerId} = await setupOrganizerAdmin(t);

    await expect(
      asAdmin.mutation(api.events.management.create, {
        title: 'Chosen Id Event',
        date: '2030-12-15T20:00:00.000Z',
        ticketTiers: [
          {
            id: 'regular',
            name: 'General',
            pricing: {kind: 'fixed', priceCents: 1000},
          },
        ],
        totalTickets: 10,
        status: 'draft',
        visibility: 'private',
        organizerId,
      }),
    ).rejects.toThrow('Ticket tier does not exist on this event');
  });

  it('rejects an invalid tier list with the shared validation message', async () => {
    const t = convexTest();
    const {asAdmin, organizerId} = await setupOrganizerAdmin(t);

    await expect(
      asAdmin.mutation(api.events.management.create, {
        title: 'Invalid Tier Event',
        date: '2030-12-15T20:00:00.000Z',
        totalTickets: 10,
        status: 'draft',
        visibility: 'private',
        organizerId,
        ticketTiers: [
          {name: 'General', pricing: {kind: 'fixed', priceCents: 1000}},
          {name: 'general', pricing: {kind: 'fixed', priceCents: 2000}},
        ],
      }),
    ).rejects.toThrow('Tier names must be unique');
  });

  it('edits kept tiers in place, adds new ones, and follows the submitted order', async () => {
    const t = convexTest();
    const {eventId, asAdmin, tiers} = await createTieredEvent(t);
    const [earlyBird, general, patron] = tiers;

    await asAdmin.mutation(api.events.management.update, {
      id: eventId,
      ticketTiers: [
        {
          id: general.id,
          name: 'Standard',
          pricing: {kind: 'fixed', priceCents: 3000},
        },
        {
          name: 'Student',
          pricing: {kind: 'range', minCents: 500, maxCents: 1500},
        },
        {
          id: earlyBird.id,
          name: 'Early Bird',
          pricing: {kind: 'fixed', priceCents: 1500},
        },
        {
          id: patron.id,
          name: 'Patron',
          pricing: {kind: 'range', minCents: 5000},
        },
      ],
    });

    const next = await storedTiers(t, eventId);
    expect(next.map((tier) => tier.name)).toEqual([
      'Standard',
      'Student',
      'Early Bird',
      'Patron',
    ]);
    expect(next[0]).toEqual({
      id: general.id,
      name: 'Standard',
      pricing: {kind: 'fixed', priceCents: 3000},
    });
    expect(next[2].id).toBe(earlyBird.id);
    // Dropping the optional fields from the submission removes them.
    expect(next[2]).not.toHaveProperty('limit');
    expect(next[2]).not.toHaveProperty('description');
    expect(tiers.map((tier) => tier.id)).not.toContain(next[1].id);
  });

  it('rejects an id that is not on the event, and the same id twice', async () => {
    const t = convexTest();
    const {eventId, asAdmin, tiers} = await createTieredEvent(t);
    const general = tiers[1];

    await expect(
      asAdmin.mutation(api.events.management.update, {
        id: eventId,
        ticketTiers: [
          {
            id: 'tier_made_up',
            name: 'Fake',
            pricing: {kind: 'fixed', priceCents: 1},
          },
        ],
      }),
    ).rejects.toThrow('Ticket tier does not exist on this event');
    await expect(
      asAdmin.mutation(api.events.management.update, {
        id: eventId,
        ticketTiers: [
          {
            id: general.id,
            name: 'One',
            pricing: {kind: 'fixed', priceCents: 1},
          },
          {
            id: general.id,
            name: 'Two',
            pricing: {kind: 'fixed', priceCents: 2},
          },
        ],
      }),
    ).rejects.toThrow('Tier IDs must be unique');

    expect((await storedTiers(t, eventId)).map((tier) => tier.id)).toEqual(
      tiers.map((tier) => tier.id),
    );
  });

  it.each(['valid', 'refunded'] as const)(
    'refuses to remove a tier that has a %s ticket',
    async (status) => {
      const t = convexTest();
      const {eventId, asAdmin, tiers} = await createTieredEvent(t);
      const [earlyBird, general] = tiers;
      const buyerId = await t.mutation(api.testing.users.createUserDirectly, {
        name: 'Buyer',
        email: 'tier-buyer@example.com',
      });
      await t.mutation(api.testing.tickets.seedTicket, {
        userId: buyerId,
        eventId,
        status,
        tier: earlyBird.id,
        trustSource: 'open_access',
      });

      await expect(
        asAdmin.mutation(api.events.management.update, {
          id: eventId,
          ticketTiers: [
            {
              id: general.id,
              name: 'General',
              pricing: {kind: 'fixed', priceCents: 2500},
            },
          ],
        }),
      ).rejects.toThrow(
        /Early Bird.* tier has tickets or checkouts in progress and cannot be removed/,
      );
      expect(await storedTiers(t, eventId)).toHaveLength(3);
    },
  );

  it('names every refused tier in the error data, with reason tier_in_use', async () => {
    const t = convexTest();
    const {eventId, asAdmin, tiers} = await createTieredEvent(t);
    const [earlyBird, general, patron] = tiers;
    const buyerId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Buyer',
      email: 'tier-refused@example.com',
    });
    for (const tier of [earlyBird, patron]) {
      await t.mutation(api.testing.tickets.seedTicket, {
        userId: buyerId,
        eventId,
        status: 'valid',
        tier: tier.id,
        trustSource: 'open_access',
      });
    }

    const error: unknown = await asAdmin
      .mutation(api.events.management.update, {
        id: eventId,
        ticketTiers: [
          {
            id: general.id,
            name: 'General',
            pricing: {kind: 'fixed', priceCents: 2500},
          },
        ],
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ConvexError);
    expect(error).toHaveProperty('data', {
      code: 'INVALID_INPUT',
      message:
        'The "Early Bird" tier has tickets or checkouts in progress and cannot be removed. Stop its sales instead.',
      field: 'ticketTiers',
      reason: TICKET_TIER_IN_USE_REASON,
      tierIds: [earlyBird.id, patron.id],
    });
  });

  it('refuses to remove a tier with a checkout in progress, and allows it once released', async () => {
    const t = convexTest();
    const {eventId, asAdmin, tiers} = await createTieredEvent(t);
    const [earlyBird, general] = tiers;
    const buyerId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Buyer',
      email: 'tier-holder@example.com',
    });
    const order = await t
      .withIdentity({subject: buyerId})
      .mutation(api.orders.core.open, {
        eventId,
        quantity: 1,
        tier: earlyBird.id,
        totalAmount: 1500,
      });
    const removeEarlyBird = () =>
      asAdmin.mutation(api.events.management.update, {
        id: eventId,
        ticketTiers: [
          {
            id: general.id,
            name: 'General',
            pricing: {kind: 'fixed', priceCents: 2500},
          },
        ],
      });

    await expect(removeEarlyBird()).rejects.toThrow('cannot be removed');

    await t.mutation(internal.orders.core.releaseForPaymentFailure, {
      orderId: order.orderId,
      errorCode: 'card_declined',
      failureStage: 'checkout_session',
    });
    await removeEarlyBird();
    expect((await storedTiers(t, eventId)).map((tier) => tier.id)).toEqual([
      general.id,
    ]);
  });

  it('lets a tier with tickets be renamed and repriced', async () => {
    const t = convexTest();
    const {eventId, asAdmin, tiers} = await createTieredEvent(t);
    const buyerId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Buyer',
      email: 'tier-rename@example.com',
    });
    await t.mutation(api.testing.tickets.seedTicket, {
      userId: buyerId,
      eventId,
      status: 'valid',
      tier: tiers[0].id,
      trustSource: 'open_access',
    });

    await asAdmin.mutation(api.events.management.update, {
      id: eventId,
      ticketTiers: [
        {
          id: tiers[0].id,
          name: 'Super Early Bird',
          pricing: {kind: 'fixed', priceCents: 1200},
          limit: 1,
        },
        {
          id: tiers[1].id,
          name: 'General',
          pricing: {kind: 'fixed', priceCents: 2500},
        },
        {
          id: tiers[2].id,
          name: 'Patron',
          pricing: {kind: 'range', minCents: 5000},
        },
      ],
    });

    expect((await storedTiers(t, eventId))[0]).toMatchObject({
      id: tiers[0].id,
      name: 'Super Early Bird',
      pricing: {kind: 'fixed', priceCents: 1200},
      limit: 1,
    });
  });
});

describe('events still on legacy pricing columns', () => {
  async function seedLegacyEvent(t: ReturnType<typeof convexTest>) {
    const {asAdmin, organizerId} = await setupOrganizerAdmin(t);
    const eventId = await t.mutation(api.testing.events.seedLegacyPricedEvent, {
      organizerId,
      title: 'Legacy Event',
      price: 2000,
      supporterDefaultPrice: 3000,
      slidingScaleEnabled: true,
      slidingScaleMin: 500,
      slidingScaleMax: 1500,
    });
    return {eventId, asAdmin};
  }

  it('reads as the three classic tiers before any migration', async () => {
    const t = convexTest();
    const {eventId, asAdmin} = await seedLegacyEvent(t);

    const event = await asAdmin.query(api.events.public.get, {id: eventId});

    expect(event?.ticketTiers).toEqual([
      {
        id: 'regular',
        name: 'Regular',
        description: REGULAR_TIER_DESCRIPTION,
        pricing: {kind: 'fixed', priceCents: 2000},
      },
      {
        id: 'supporter',
        name: 'Supporter',
        description: SUPPORTER_TIER_DESCRIPTION,
        details: SUPPORTER_TIER_DETAILS,
        pricing: {kind: 'range', minCents: 3000},
      },
      {
        id: 'notaflof',
        name: 'Community',
        description: COMMUNITY_TIER_DESCRIPTION,
        pricing: {kind: 'range', minCents: 500, maxCents: 1500},
      },
    ]);
    // Temporary legacy `price` bridge stays populated until the event editor PR removes it.
    expect(event?.price).toBe(2000);
  });

  it('leaves the legacy columns alone on an update that does not touch tiers', async () => {
    const t = convexTest();
    const {eventId, asAdmin} = await seedLegacyEvent(t);

    await asAdmin.mutation(api.events.management.update, {
      id: eventId,
      title: 'Legacy Event Renamed',
    });

    const event = await t.run(async (ctx) => ctx.db.get('events', eventId));
    expect(event?.title).toBe('Legacy Event Renamed');
    expect(event?.price).toBe(2000);
    expect(event?.ticketTiers).toBeUndefined();
  });

  it('moves to stored tiers, keeping legacy ids, the first time tiers are saved', async () => {
    const t = convexTest();
    const {eventId, asAdmin} = await seedLegacyEvent(t);

    await asAdmin.mutation(api.events.management.update, {
      id: eventId,
      ticketTiers: [
        {
          id: 'regular',
          name: 'General',
          pricing: {kind: 'fixed', priceCents: 2200},
        },
        {
          id: 'supporter',
          name: 'Supporter',
          pricing: {kind: 'range', minCents: 3000},
        },
        {
          id: 'notaflof',
          name: 'Community',
          pricing: {kind: 'range', minCents: 500, maxCents: 1500},
        },
      ],
    });

    const event = await t.run(async (ctx) => ctx.db.get('events', eventId));
    expect(event?.ticketTiers?.map((tier) => [tier.id, tier.name])).toEqual([
      ['regular', 'General'],
      ['supporter', 'Supporter'],
      ['notaflof', 'Community'],
    ]);
    for (const legacyField of [
      'price',
      'slidingScaleEnabled',
      'slidingScaleMin',
      'slidingScaleMax',
      'supporterDefaultPrice',
    ]) {
      expect(event).not.toHaveProperty(legacyField);
    }
  });
});

describe('stopping sales of a tier', () => {
  it('stores salesStopped only while it is true', async () => {
    const t = convexTest();
    const {eventId, asAdmin, tiers} = await createTieredEvent(t);
    const [earlyBird, general, patron] = tiers;
    const submit = (salesStopped: boolean) =>
      asAdmin.mutation(api.events.management.update, {
        id: eventId,
        ticketTiers: [
          {
            id: earlyBird.id,
            name: 'Early Bird',
            pricing: {kind: 'fixed', priceCents: 1500},
            salesStopped,
          },
          {
            id: general.id,
            name: 'General',
            pricing: {kind: 'fixed', priceCents: 2500},
          },
          {
            id: patron.id,
            name: 'Patron',
            pricing: {kind: 'range', minCents: 5000},
          },
        ],
      });

    await submit(true);
    let stored = await storedTiers(t, eventId);
    expect(stored[0]).toMatchObject({id: earlyBird.id, salesStopped: true});
    expect(stored[1]).not.toHaveProperty('salesStopped');

    await submit(false);
    stored = await storedTiers(t, eventId);
    expect(stored[0].id).toBe(earlyBird.id);
    expect(stored[0]).not.toHaveProperty('salesStopped');
  });
});

describe('ticketTierStats on getForEdit', () => {
  async function createUser(t: ReturnType<typeof convexTest>, email: string) {
    return await t.mutation(api.testing.users.createUserDirectly, {
      name: email,
      email,
    });
  }

  it('reports sold count and removability per tier', async () => {
    const t = convexTest();
    const {eventId, asAdmin, tiers} = await createTieredEvent(t);
    const [earlyBird, general, patron] = tiers;
    const buyer = t.withIdentity({
      subject: await createUser(t, 'stats-buyer@example.com'),
    });
    const holder = t.withIdentity({
      subject: await createUser(t, 'stats-holder@example.com'),
    });
    const sold = await buyer.mutation(api.orders.core.open, {
      eventId,
      quantity: 2,
      tier: earlyBird.id,
      totalAmount: 3000,
    });
    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: sold.orderId,
      stripePaymentIntentId: 'pi_tier_stats',
      stripeChargeId: 'ch_tier_stats',
      note: 'tier_stats_settle',
    });
    await holder.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: general.id,
      totalAmount: 2500,
    });

    const editable = await asAdmin.query(api.events.management.getForEdit, {
      id: eventId,
    });

    expect(editable.ticketTierStats).toEqual({
      [earlyBird.id]: {soldCount: 2, canRemove: false},
      [general.id]: {soldCount: 0, canRemove: false},
      [patron.id]: {soldCount: 0, canRemove: true},
    });
  });

  it('keeps a refunded tier unremovable while its sold count drops', async () => {
    const t = convexTest();
    const {eventId, asAdmin, tiers} = await createTieredEvent(t);
    const [earlyBird] = tiers;
    const buyer = t.withIdentity({
      subject: await createUser(t, 'stats-refund@example.com'),
    });
    const order = await buyer.mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: earlyBird.id,
      totalAmount: 1500,
    });
    await t.action(internal.orders.core.settlePaidOrderFromStripe, {
      orderId: order.orderId,
      stripePaymentIntentId: 'pi_tier_stats_refund',
      stripeChargeId: 'ch_tier_stats_refund',
      note: 'tier_stats_refund_settle',
    });
    await t.mutation(internal.orders.core.applyExternalRefund, {
      orderId: order.orderId,
      refundedAmountCents: 1500,
      stripeRefundId: 're_tier_stats',
    });

    const editable = await asAdmin.query(api.events.management.getForEdit, {
      id: eventId,
    });

    expect(editable.ticketTierStats[earlyBird.id]).toEqual({
      soldCount: 0,
      canRemove: false,
    });
  });

  it('reports an unused only tier as removable, since a save may replace it', async () => {
    const t = convexTest();
    const {asAdmin, organizerId} = await setupOrganizerAdmin(t);
    const eventId = await asAdmin.mutation(api.events.management.create, {
      title: 'Single Tier Event',
      date: '2030-12-15T20:00:00.000Z',
      ticketTiers: [{name: 'General', pricing: {kind: 'fixed', priceCents: 0}}],
      totalTickets: 10,
      status: 'draft',
      visibility: 'private',
      organizerId,
    });

    const editable = await asAdmin.query(api.events.management.getForEdit, {
      id: eventId,
    });
    expect(Object.values(editable.ticketTierStats)).toEqual([
      {soldCount: 0, canRemove: true},
    ]);

    await asAdmin.mutation(api.events.management.update, {
      id: eventId,
      ticketTiers: [{name: 'Door', pricing: {kind: 'fixed', priceCents: 0}}],
    });
    const replaced = await asAdmin.query(api.events.management.getForEdit, {
      id: eventId,
    });
    expect(replaced.ticketTiers?.map((tier) => tier.name)).toEqual(['Door']);
  });

  it('reports counts as unknown before per-tier counts exist, without rebuilding them in the query', async () => {
    const t = convexTest();
    const {asAdmin, organizerId} = await setupOrganizerAdmin(t);
    const eventId = await t.mutation(api.testing.events.seedLegacyPricedEvent, {
      organizerId,
      title: 'Legacy Stats Event',
      price: 2000,
      supporterDefaultPrice: 3000,
      slidingScaleEnabled: true,
      slidingScaleMin: 500,
      slidingScaleMax: 1500,
    });
    const buyerId = await createUser(t, 'legacy-stats-buyer@example.com');
    for (let i = 0; i < 2; i++) {
      await t.mutation(api.testing.tickets.seedTicket, {
        userId: buyerId,
        eventId,
        status: 'valid',
        tier: 'regular',
        trustSource: 'open_access',
      });
    }
    await t
      .withIdentity({subject: await createUser(t, 'legacy-holder@example.com')})
      .mutation(api.orders.core.open, {
        eventId,
        quantity: 1,
        tier: 'supporter',
        totalAmount: 3000,
      });

    const editable = await asAdmin.query(api.events.management.getForEdit, {
      id: eventId,
    });

    // Not counted in the query: the editor shows these as unknown.
    expect(editable.ticketTierStats).toEqual({
      regular: {soldCount: null, canRemove: false},
      supporter: {soldCount: null, canRemove: false},
      notaflof: {soldCount: null, canRemove: false},
    });

    // The first tier save builds the counts from the source rows.
    await asAdmin.mutation(api.events.management.update, {
      id: eventId,
      ticketTiers: editable.ticketTiers,
    });
    const counted = await asAdmin.query(api.events.management.getForEdit, {
      id: eventId,
    });
    expect(counted.ticketTierStats).toEqual({
      regular: {soldCount: 2, canRemove: false},
      supporter: {soldCount: 0, canRemove: false},
      notaflof: {soldCount: 0, canRemove: true},
    });
  });

  it('is refused to a non-editor and absent from the public event', async () => {
    const t = convexTest();
    const {eventId} = await createTieredEvent(t);
    const outsider = t.withIdentity({
      subject: await createUser(t, 'stats-outsider@example.com'),
    });

    await expect(
      outsider.query(api.events.management.getForEdit, {id: eventId}),
    ).rejects.toThrow(ErrorMessages.UNAUTHORIZED);
    const publicEvent = await outsider.query(api.events.public.get, {
      id: eventId,
    });
    expect(publicEvent).not.toBeNull();
    expect(publicEvent).not.toHaveProperty('ticketTierStats');
  });

  it('clamps extreme or invalid legacy prices so derived tiers always validate', () => {
    const nearCap = deriveLegacyTicketTiers({
      price: MAX_TICKET_PRICE_CENTS - 50,
      supporterDefaultPrice: MAX_TICKET_PRICE_CENTS + 500,
    });
    expect(validateTicketTiers(nearCap)).toBeNull();

    const atCap = deriveLegacyTicketTiers({
      price: MAX_TICKET_PRICE_CENTS + 5_000,
      slidingScaleEnabled: true,
      slidingScaleMin: -200,
      slidingScaleMax: MAX_TICKET_PRICE_CENTS + 10_000,
    });
    expect(validateTicketTiers(atCap)).toBeNull();
    expect(atCap.find((t) => t.id === 'supporter')?.pricing).toEqual({
      kind: 'fixed',
      priceCents: MAX_TICKET_PRICE_CENTS,
    });
  });

  it('compares ticketTiers independently of object property insertion order', () => {
    const a = [
      {
        id: 'vip',
        name: 'VIP',
        description: 'Front row',
        pricing: {
          kind: 'range' as const,
          minCents: 1000,
          maxCents: 2000,
          defaultCents: 1500,
        },
        limit: 10,
      },
    ];
    const b = [
      {
        limit: 10,
        pricing: {
          defaultCents: 1500,
          maxCents: 2000,
          minCents: 1000,
          kind: 'range' as const,
        },
        description: 'Front row',
        name: 'VIP',
        id: 'vip',
      },
    ];
    expect(areEventTicketTiersEqual(a, b)).toBe(true);
    expect(areEventTicketTiersEqual(a, [{...b[0], salesStopped: true}])).toBe(
      false,
    );
  });

  it('projects a supporter tier derived from no default as unset, so the legacy editor can raise the regular price', async () => {
    const t = convexTest();
    const {organizerId, asAdmin} = await setupOrganizerAdmin(t);
    const eventId = await asAdmin.mutation(api.events.management.create, {
      title: 'Unset Supporter Event',
      date: '2030-11-10T20:00:00.000Z',
      price: 3000,
      totalTickets: 50,
      status: 'draft',
      organizerId,
      visibility: 'private',
    });

    // The stored supporter floor is regular + 1 cent, but no default was ever
    // configured, so the edit form must see a blank field, not 30.01.
    const editBefore = await asAdmin.query(api.events.management.getForEdit, {
      id: eventId,
    });
    expect(editBefore?.price).toBe(3000);
    expect(editBefore).not.toHaveProperty('supporterDefaultPrice');

    // The legacy editor sends a blank supporter field as null.
    await asAdmin.mutation(api.events.management.update, {
      id: eventId,
      price: 3500,
      supporterDefaultPrice: null,
    });
    expect(
      (await storedTiers(t, eventId)).find((tier) => tier.id === 'supporter')
        ?.pricing,
    ).toEqual({kind: 'range', minCents: 3501, defaultCents: 3600});
    const editAfter = await asAdmin.query(api.events.management.getForEdit, {
      id: eventId,
    });
    expect(editAfter?.price).toBe(3500);
    expect(editAfter).not.toHaveProperty('supporterDefaultPrice');
  });

  it('supports legacy create/update pricing adapters without breaking ids, defaults, or tier controls', async () => {
    const t = convexTest();
    const {organizerId, asAdmin} = await setupOrganizerAdmin(t);

    // Creating an event via legacy pricing args preserves derived legacy IDs.
    const eventId = await asAdmin.mutation(api.events.management.create, {
      title: 'Legacy Bridge Event',
      date: '2030-11-10T20:00:00.000Z',
      price: 2000,
      supporterDefaultPrice: 2050,
      totalTickets: 50,
      status: 'published',
      organizerId,
      visibility: 'public',
    });

    // getForEdit projects supporter minimum (2050), not defaultCents (2100).
    const editBefore = await asAdmin.query(api.events.management.getForEdit, {
      id: eventId,
    });
    expect(editBefore?.supporterDefaultPrice).toBe(2050);

    // Add per-tier limit & stop-sales on regular, then send partial legacy update.
    const initialTiers = await storedTiers(t, eventId);
    await asAdmin.mutation(api.events.management.update, {
      id: eventId,
      ticketTiers: initialTiers.map((tier) =>
        tier.id === 'regular' ? {...tier, limit: 25, salesStopped: true} : tier,
      ),
    });

    // Partial legacy pricing update preserves regular price, limit, and salesStopped,
    // and enabling sliding scale (new notaflof id) succeeds.
    await asAdmin.mutation(api.events.management.update, {
      id: eventId,
      supporterDefaultPrice: 3500,
      slidingScaleEnabled: true,
      slidingScaleMin: 1000,
      slidingScaleMax: 1000,
    });

    const afterLegacyUpdate = await storedTiers(t, eventId);
    const regularAfter = afterLegacyUpdate.find(
      (tier) => tier.id === 'regular',
    );
    expect(regularAfter).toMatchObject({
      pricing: {kind: 'fixed', priceCents: 2000},
      limit: 25,
      salesStopped: true,
    });
    expect(
      afterLegacyUpdate.find((tier) => tier.id === 'supporter')?.pricing,
    ).toMatchObject({kind: 'range', minCents: 3500});
    expect(
      afterLegacyUpdate.find((tier) => tier.id === 'notaflof')?.pricing,
    ).toEqual({kind: 'fixed', priceCents: 1000});

    // Fixed Community tier projects its priceCents as both slidingScaleMin and Max.
    const editAfterFixedCommunity = await asAdmin.query(
      api.events.management.getForEdit,
      {id: eventId},
    );
    expect(editAfterFixedCommunity?.slidingScaleEnabled).toBe(true);
    expect(editAfterFixedCommunity?.slidingScaleMin).toBe(1000);
    expect(editAfterFixedCommunity?.slidingScaleMax).toBe(1000);

    // Negative legacy price is rejected rather than silently sanitized to 0.
    await expect(
      asAdmin.mutation(api.events.management.update, {
        id: eventId,
        price: -1,
      }),
    ).rejects.toThrow('whole number of cents');

    // Legacy pricing updates are rejected on events with custom tier ids.
    const {eventId: customEventId, asAdmin: customAdmin} =
      await createTieredEvent(t);
    await expect(
      customAdmin.mutation(api.events.management.update, {
        id: customEventId,
        price: 1500,
      }),
    ).rejects.toThrow('custom ticket tiers');

    // Editing only Community pricing preserves custom Supporter maxCents/defaultCents.
    const tiersBeforeSupporterCustomize = await storedTiers(t, eventId);
    await asAdmin.mutation(api.events.management.update, {
      id: eventId,
      ticketTiers: tiersBeforeSupporterCustomize.map((tier) =>
        tier.id === 'supporter'
          ? {
              ...tier,
              pricing: {
                kind: 'range' as const,
                minCents: 2400,
                maxCents: 3500,
                defaultCents: 3000,
              },
            }
          : tier,
      ),
    });
    await asAdmin.mutation(api.events.management.update, {
      id: eventId,
      slidingScaleEnabled: true,
      slidingScaleMin: 500,
      slidingScaleMax: 1500,
    });
    const afterCommunityOnly = await storedTiers(t, eventId);
    expect(
      afterCommunityOnly.find((tier) => tier.id === 'supporter')?.pricing,
    ).toEqual({
      kind: 'range',
      minCents: 2400,
      maxCents: 3500,
      defaultCents: 3000,
    });

    // Disabling then re-enabling sliding scale without explicit min is rejected
    // (cannot silently reset to free); explicit 0 succeeds.
    await asAdmin.mutation(api.events.management.update, {
      id: eventId,
      slidingScaleEnabled: false,
    });
    await expect(
      asAdmin.mutation(api.events.management.update, {
        id: eventId,
        slidingScaleEnabled: true,
      }),
    ).rejects.toThrow('Sliding scale minimum is required');
    await asAdmin.mutation(api.events.management.update, {
      id: eventId,
      slidingScaleEnabled: true,
      slidingScaleMin: 0,
    });
    expect(
      (await storedTiers(t, eventId)).find((tier) => tier.id === 'notaflof')
        ?.pricing,
    ).toEqual({kind: 'range', minCents: 0});

    // Inverted legacy Community bounds keep sales stopped; equal bounds stay active.
    const inverted = deriveLegacyTicketTiers({
      price: 2000,
      slidingScaleEnabled: true,
      slidingScaleMin: 1500,
      slidingScaleMax: 1000,
    });
    expect(inverted.find((tier) => tier.id === 'notaflof')).toMatchObject({
      pricing: {kind: 'fixed', priceCents: 1500},
      salesStopped: true,
    });
    const equalBounds = deriveLegacyTicketTiers({
      price: 2000,
      slidingScaleEnabled: true,
      slidingScaleMin: 1000,
      slidingScaleMax: 1000,
    });
    expect(
      equalBounds.find((tier) => tier.id === 'notaflof')?.salesStopped,
    ).toBeUndefined();
  });

  it('reconciles counts before legacy update removes sliding scale and rejects unreachable paid tiers', async () => {
    const t = convexTest();
    const {organizerId, asAdmin} = await setupOrganizerAdmin(t);

    // Reject a paid tier whose maximum permitted quantity cannot reach $0.50.
    await expect(
      asAdmin.mutation(api.events.management.create, {
        title: 'Unreachable Paid Tier',
        date: '2030-11-11T20:00:00.000Z',
        totalTickets: 10,
        maxTicketsPerUser: 1,
        status: 'published',
        organizerId,
        visibility: 'public',
        ticketTiers: [
          {name: 'Quarter', pricing: {kind: 'fixed', priceCents: 25}},
        ],
      }),
    ).rejects.toThrow('$0.50 minimum checkout amount');

    // Allow a 25c tier when buyers can purchase 2 tickets (50c total).
    const okId = await asAdmin.mutation(api.events.management.create, {
      title: 'Reachable Quarter Tier',
      date: '2030-11-12T20:00:00.000Z',
      totalTickets: 10,
      maxTicketsPerUser: 2,
      status: 'published',
      organizerId,
      visibility: 'public',
      ticketTiers: [
        {name: 'Quarter', pricing: {kind: 'fixed', priceCents: 25}},
      ],
    });
    expect(okId).toBeDefined();

    // Seed a legacy event with no tierCounts and an open notaflof order;
    // disabling sliding scale via legacy args must reconcile and refuse removal.
    const buyerId = await createUser(t, 'legacy-open-order@example.com');
    const legacyEventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Legacy Open Order',
      date: '2030-11-13',
      price: 2000,
      slidingScaleEnabled: true,
      slidingScaleMin: 500,
      slidingScaleMax: 1500,
      totalTickets: 20,
      status: 'published',
      organizerId,
      visibility: 'public',
    });
    await t.run(async (ctx) => {
      const ev = await ctx.db.get('events', legacyEventId);
      if (ev?.inventoryId) {
        // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Test seed: simulate pre-backfill inventory missing tierCounts.
        await ctx.db.patch('event_inventory', ev.inventoryId, {
          heldCount: 1,
          tierCounts: undefined,
        });
      }
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- Test seed: insert open notaflof order before tierCounts backfill.
      await ctx.db.insert('ticket_orders', {
        userId: buyerId,
        eventId: legacyEventId,
        kind: 'primary',
        quantity: 1,
        tier: 'notaflof',
        amountCents: 1000,
        currency: 'USD',
        state: 'open',
        expiresAt: Date.now() + 600_000,
        trustSource: 'open_access',
      });
    });

    await expect(
      asAdmin.mutation(api.events.management.update, {
        id: legacyEventId,
        slidingScaleEnabled: false,
      }),
    ).rejects.toThrow('cannot be removed');

    // Phantom ticket seeding without sliding scale allocates only resolved tiers (no notaflof).
    const phantomEventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'No Sliding Phantom Event',
      date: '2030-11-14',
      price: 2000,
      totalTickets: 50,
      soldCount: 10,
      status: 'published',
      organizerId,
      visibility: 'public',
    });
    const phantomTickets = await t.run(async (ctx) =>
      ctx.db
        .query('tickets')
        .withIndex('by_event_and_tier', (q) => q.eq('eventId', phantomEventId))
        .collect(),
    );
    expect(phantomTickets.length).toBe(10);
    expect(phantomTickets.some((ticket) => ticket.tier === 'notaflof')).toBe(
      false,
    );
  });
});
