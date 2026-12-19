/// <reference types="vite/client" />
import {ConvexError} from 'convex/values';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import type {EventVisibility} from '@shared/domain/event-visibility';
import type {EventTicketTier} from '@shared/domain/ticket-tier';
import {api, internal} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import {convexTest} from '../setup.testing';
import {completePrimaryOrderState} from './orders/complete';
import {rateLimiter} from './rate_limits';
import {authz} from './authz';
import {
  getTicketTierAccess,
  listTicketTiersVisibleToUser,
  resolveEventTicketTierAccess,
} from './access';
import {
  BATCH_RESALE_LISTING_READ_BUDGET,
  getBatchResaleCountLimits,
  LISTED_RESALE_COUNT_LIMIT,
} from '../events/_impl/availability';
import {RESALE_LISTING_SCAN_LIMIT} from './resale/helpers';

type T = ReturnType<typeof convexTest>;

const OPEN = 't_open';
const MEMBERS = 't_members';
const SECRET = 't_secret';
const BOGUS = 't_does_not_exist';
const PRICE = 1000;

/** One tier of each visibility: absent (public), vetted-only, hidden. */
function tiers(priceCents = PRICE): EventTicketTier[] {
  return [
    {id: OPEN, name: 'Open', pricing: {kind: 'fixed', priceCents}},
    {
      id: MEMBERS,
      name: 'Members',
      pricing: {kind: 'fixed', priceCents},
      visibility: 'public_viewable',
    },
    {
      id: SECRET,
      name: 'Secret',
      pricing: {kind: 'fixed', priceCents},
      visibility: 'private',
    },
  ];
}

let counter = 0;
async function createUser(t: T, name: string): Promise<Id<'users'>> {
  counter += 1;
  return t.mutation(api.testing.users.createUserDirectly, {
    name,
    email: `${name.toLowerCase()}.${counter}@tiers.example`,
  });
}

async function createGuestToken(t: T): Promise<string> {
  counter += 1;
  const now = Date.now();
  const sessionToken = `guest-token-${counter}-${now}`;
  await t.mutation(api.testing.guest_sessions.seedGuestSession, {
    email: `guest.${counter}@tiers.example`,
    clientKey: `client-${counter}`,
    sessionToken,
    expiresAt: now + 24 * 60 * 60 * 1000,
    lastActiveAt: now,
  });
  return sessionToken;
}

/**
 * Organizer with a vetting flow, a one-hop trusted community, and one caller
 * of every kind: unvetted, direct member, shared member, community admin.
 */
async function setupWorld() {
  const t = convexTest();
  const organizerId = await t.mutation(api.testing.communities.seedOrganizer, {
    name: 'Tier Org',
    isPlatformOrganizer: true,
    isPublicDirectory: true,
  });
  const trustedOrgId = await t.mutation(api.testing.communities.seedOrganizer, {
    name: 'Trusted Org',
  });
  const adminId = await createUser(t, 'Admin');
  await t.mutation(api.testing.communities.seedCommunityAdmin, {
    userId: adminId,
    organizerId,
    grantedBy: adminId,
  });
  await t.mutation(api.testing.trust_links.seedTrustLink, {
    trustingOrganizerId: organizerId,
    trustedOrganizerId: trustedOrgId,
    createdBy: adminId,
  });
  const unvettedId = await createUser(t, 'Unvetted');
  const directId = await createUser(t, 'Direct');
  await t.mutation(api.testing.applications.seedApprovedApplication, {
    userId: directId,
    organizerId,
  });
  const sharedId = await createUser(t, 'Shared');
  await t.mutation(api.testing.applications.seedApprovedApplication, {
    userId: sharedId,
    organizerId: trustedOrgId,
  });
  return {
    t,
    organizerId,
    trustedOrgId,
    users: {
      unvetted: unvettedId,
      direct: directId,
      shared: sharedId,
      admin: adminId,
    },
  };
}

async function seedTierEvent(
  t: T,
  organizerId: Id<'organizers'>,
  visibility: EventVisibility,
  overrides: {
    ticketTiers?: EventTicketTier[];
    totalTickets?: number;
    resaleEnabled?: boolean;
    title?: string;
  } = {},
): Promise<Id<'events'>> {
  return t.mutation(api.testing.events.seedEvent, {
    title: overrides.title ?? `Tier Event ${visibility}`,
    date: '2030-12-15',
    organizerId,
    visibility,
    status: 'published',
    totalTickets: overrides.totalTickets ?? 100,
    maxTicketsPerUser: 4,
    ticketTiers: overrides.ticketTiers ?? tiers(),
    resaleEnabled: overrides.resaleEnabled,
  });
}

type ErrorShape = {code: string; message: string} | 'ok';

async function outcome(run: () => Promise<unknown>): Promise<ErrorShape> {
  try {
    await run();
    return 'ok';
  } catch (error) {
    if (error instanceof ConvexError) {
      const data = error.data as {code: string; message: string};
      return {code: data.code, message: data.message};
    }
    throw error;
  }
}

function codeOf(result: ErrorShape): string {
  return result === 'ok' ? 'ok' : result.code;
}

const VISIBILITIES: EventVisibility[] = [
  'public',
  'public_viewable',
  'private',
];
type CallerKind = 'anonymous' | 'unvetted' | 'direct' | 'shared' | 'admin';
const VETTED: ReadonlySet<CallerKind> = new Set(['direct', 'shared', 'admin']);

beforeEach(() => {
  process.env['IS_TEST'] = 'true';
  // Each test opens many orders per caller; the per-minute order limits are
  // covered by their own tests.
  vi.spyOn(rateLimiter, 'limit').mockResolvedValue({
    ok: true,
    retryAfter: undefined,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('getTicketTierAccess (pure rule)', () => {
  const cases: Array<
    [EventVisibility, EventVisibility | undefined, boolean, string]
  > = [
    ['public', undefined, false, 'buyable'],
    ['public', 'public', false, 'buyable'],
    ['public', 'public_viewable', false, 'locked'],
    ['public', 'private', false, 'hidden'],
    ['public_viewable', undefined, false, 'locked'],
    ['public_viewable', 'public_viewable', false, 'locked'],
    ['public_viewable', 'private', false, 'hidden'],
    // Everyone past a private event's gate is vetted; tiers add nothing.
    ['private', undefined, false, 'buyable'],
    ['private', 'private', false, 'buyable'],
  ];
  for (const [eventVisibility, tierVisibility, vetted, expected] of cases) {
    it(`event ${eventVisibility}, tier ${tierVisibility ?? 'absent'}, unvetted -> ${expected}`, () => {
      expect(
        getTicketTierAccess(
          {visibility: eventVisibility},
          tierVisibility === undefined ? {} : {visibility: tierVisibility},
          vetted,
        ),
      ).toBe(expected);
    });
  }

  it('vetted callers can buy every tier on every event', () => {
    for (const eventVisibility of VISIBILITIES) {
      for (const tierVisibility of VISIBILITIES) {
        expect(
          getTicketTierAccess(
            {visibility: eventVisibility},
            {visibility: tierVisibility},
            true,
          ),
        ).toBe('buyable');
      }
    }
  });
});

describe('tier visibility matrix: see and locked', () => {
  for (const visibility of VISIBILITIES) {
    it(`event ${visibility}: detail and availability per caller`, async () => {
      const {t, organizerId, users} = await setupWorld();
      const eventId = await seedTierEvent(t, organizerId, visibility);

      const callers: Array<[CallerKind, T | ReturnType<T['withIdentity']>]> = [
        ['anonymous', t],
        ['unvetted', t.withIdentity({subject: users.unvetted})],
        ['direct', t.withIdentity({subject: users.direct})],
        ['shared', t.withIdentity({subject: users.shared})],
        ['admin', t.withIdentity({subject: users.admin})],
      ];

      for (const [kind, client] of callers) {
        const detail = await client.query(api.events.public.get, {
          id: eventId,
        });
        const availability = await client.query(
          api.events.public.getAvailability,
          {eventId, now: Date.now()},
        );
        const vetted = VETTED.has(kind);

        if (visibility === 'private' && !vetted) {
          expect(detail, kind).toBeNull();
          expect(availability, kind).toBeNull();
          continue;
        }

        const tierIds = detail?.ticketTiers.map((tier) => tier.id);
        if (vetted) {
          expect(tierIds, kind).toEqual([OPEN, MEMBERS, SECRET]);
          expect(availability?.lockedTierIds, kind).toEqual([]);
        } else {
          expect(tierIds, kind).toEqual([OPEN, MEMBERS]);
          // A lock only shows where the tier is the blocker: on a
          // `public_viewable` event the event gate already stops them.
          expect(availability?.lockedTierIds, kind).toEqual(
            visibility === 'public' ? [MEMBERS] : [],
          );
        }
        // Tier `visibility` travels with the tier so the UI can mark
        // vetted-only tiers for buyers who qualify.
        expect(
          detail?.ticketTiers.find((tier) => tier.id === MEMBERS)?.visibility,
        ).toBe('public_viewable');
      }
    });
  }

  it('leaves hidden tiers out of every per-tier availability list', async () => {
    const {t, organizerId, users} = await setupWorld();
    const limited = tiers().map((tier) => ({...tier, limit: 1}));
    const eventId = await seedTierEvent(t, organizerId, 'public', {
      ticketTiers: limited,
    });
    // Sell the hidden tier's only ticket so it is sold out for organizers.
    await t.mutation(api.testing.tickets.seedTicket, {
      userId: users.direct,
      eventId,
      status: 'valid',
      tier: SECRET,
      trustSource: 'direct',
    });

    const unvetted = await t
      .withIdentity({subject: users.unvetted})
      .query(api.events.public.getAvailability, {eventId, now: Date.now()});
    expect(unvetted?.soldOutTierIds).toEqual([]);
    expect(Object.keys(unvetted?.tierRemaining ?? {}).sort()).toEqual(
      [MEMBERS, OPEN].sort(),
    );

    const anonymous = await t.query(api.events.public.getAvailability, {
      eventId,
      now: Date.now(),
    });
    expect(anonymous?.soldOutTierIds).toEqual([]);
    expect(anonymous?.tierRemaining).not.toHaveProperty(SECRET);

    const direct = await t
      .withIdentity({subject: users.direct})
      .query(api.events.public.getAvailability, {eventId, now: Date.now()});
    expect(direct?.soldOutTierIds).toEqual([SECRET]);

    const batch = await t
      .withIdentity({subject: users.unvetted})
      .query(api.events.public.getBatchAvailability, {
        eventIds: [eventId],
        now: Date.now(),
      });
    const batchEntry = batch[eventId];
    expect(batchEntry?.soldOutTierIds).toEqual([]);
    expect(batchEntry?.tierRemaining).not.toHaveProperty(SECRET);
    expect(batchEntry?.lockedTierIds).toEqual([MEMBERS]);

    const directBatch = await t
      .withIdentity({subject: users.direct})
      .query(api.events.public.getBatchAvailability, {
        eventIds: [eventId],
        now: Date.now(),
      });
    expect(directBatch[eventId]?.lockedTierIds).toEqual([]);
    expect(directBatch[eventId]?.soldOutTierIds).toEqual([SECRET]);
  });

  it('filters tiers in buyer lists and the anonymous HTTP card', async () => {
    const {t, organizerId, users} = await setupWorld();
    const limited = tiers().map((tier) =>
      tier.id === SECRET ? {...tier, limit: 1} : tier,
    );
    const eventId = await seedTierEvent(t, organizerId, 'public', {
      ticketTiers: limited,
    });
    await t.mutation(api.testing.tickets.seedTicket, {
      userId: users.direct,
      eventId,
      status: 'valid',
      tier: SECRET,
      trustSource: 'direct',
    });

    const cards = await t.query(
      internal.events.public.listPublicUpcomingInternal,
      {},
    );
    const card = cards.find((entry) => entry._id === eventId);
    expect(card?.ticketTiers.map((tier) => tier.id)).toEqual([OPEN, MEMBERS]);
    expect(card?.soldOutTierIds ?? []).not.toContain(SECRET);

    const unvettedList = await t
      .withIdentity({subject: users.unvetted})
      .query(api.events.public.upcoming, {});
    expect(
      unvettedList
        .find((event) => event._id === eventId)
        ?.ticketTiers.map((tier) => tier.id),
    ).toEqual([OPEN, MEMBERS]);

    const sharedList = await t
      .withIdentity({subject: users.shared})
      .query(api.events.public.list, {});
    expect(
      sharedList
        .find((event) => event._id === eventId)
        ?.ticketTiers.map((tier) => tier.id),
    ).toEqual([OPEN, MEMBERS, SECRET]);

    const byOrganizer = await t.query(api.events.public.listByOrganizer, {
      organizerId,
    });
    expect(
      byOrganizer?.events
        .find((event) => event._id === eventId)
        ?.ticketTiers.map((tier) => tier.id),
    ).toEqual([OPEN, MEMBERS]);
  });

  it('keeps every tier on organizer surfaces', async () => {
    const {t, organizerId, users} = await setupWorld();
    const eventId = await seedTierEvent(t, organizerId, 'public');
    const asAdmin = t.withIdentity({subject: users.admin});

    const editable = await asAdmin.query(api.events.management.getForEdit, {
      id: eventId,
    });
    expect(editable.ticketTiers.map((tier) => tier.id)).toEqual([
      OPEN,
      MEMBERS,
      SECRET,
    ]);
    expect(editable.ticketTiers.map((tier) => tier.visibility)).toEqual([
      undefined,
      'public_viewable',
      'private',
    ]);

    const scannerId = await createUser(t, 'Scanner');
    await t.mutation(api.testing.communities.seedCommunityScanner, {
      userId: scannerId,
      organizerId,
      grantedBy: users.admin,
    });
    const scannerEvents = await t
      .withIdentity({subject: scannerId})
      .query(api.communities.scanners.myScannerEvents, {});
    expect(
      scannerEvents
        .find((event) => event._id === eventId)
        ?.ticketTiers.map((tier) => tier.id),
    ).toEqual([OPEN, MEMBERS, SECRET]);
  });

  it('gives a holder their own hidden tier but not the event’s other hidden tiers', async () => {
    const {t, organizerId, users} = await setupWorld();
    const eventId = await seedTierEvent(t, organizerId, 'public', {
      ticketTiers: [
        ...tiers(),
        {
          id: 't_secret_two',
          name: 'Secret Two',
          pricing: {kind: 'fixed', priceCents: PRICE},
          visibility: 'private',
        },
      ],
    });
    const ticketId = await t.mutation(api.testing.tickets.seedTicket, {
      userId: users.unvetted,
      eventId,
      status: 'valid',
      tier: SECRET,
      trustSource: 'direct',
    });
    const asHolder = t.withIdentity({subject: users.unvetted});

    const mine = await asHolder.query(api.tickets.public.getMyTickets, {});
    const held = mine.find((ticket) => ticket._id === ticketId);
    expect(held?.event?.ticketTiers.map((tier) => tier.id)).toEqual([
      OPEN,
      MEMBERS,
      SECRET,
    ]);

    const single = await asHolder.query(api.tickets.public.get, {
      id: ticketId,
    });
    expect(single?.event?.ticketTiers.map((tier) => tier.id)).toEqual([
      OPEN,
      MEMBERS,
      SECRET,
    ]);

    // Organizers reading the same ticket see every tier.
    const asAdmin = await t
      .withIdentity({subject: users.admin})
      .query(api.tickets.public.get, {id: ticketId});
    expect(asAdmin?.event?.ticketTiers.map((tier) => tier.id)).toEqual([
      OPEN,
      MEMBERS,
      SECRET,
      't_secret_two',
    ]);
  });
});

describe('tier visibility matrix: buy', () => {
  function openFor(
    t: T,
    kind: CallerKind | 'guest',
    userId: Id<'users'> | null,
    guestToken: string,
    eventId: Id<'events'>,
    tier: string,
  ) {
    return outcome(() =>
      kind === 'guest'
        ? t.mutation(api.orders.core.openForGuest, {
            sessionToken: guestToken,
            eventId,
            quantity: 1,
            tier,
            totalAmount: PRICE,
            termsAccepted: true,
          })
        : t.withIdentity({subject: userId!}).mutation(api.orders.core.open, {
            eventId,
            quantity: 1,
            tier,
            totalAmount: PRICE,
          }),
    );
  }

  for (const visibility of VISIBILITIES) {
    it(`event ${visibility}: open per caller and tier`, async () => {
      const {t, organizerId, users} = await setupWorld();
      const eventId = await seedTierEvent(t, organizerId, visibility);
      const guestToken = await createGuestToken(t);

      const callers: Array<[CallerKind | 'guest', Id<'users'> | null]> = [
        ['guest', null],
        ['unvetted', users.unvetted],
        ['direct', users.direct],
        ['shared', users.shared],
        ['admin', users.admin],
      ];

      for (const [kind, userId] of callers) {
        const results = {
          open: codeOf(
            await openFor(t, kind, userId, guestToken, eventId, OPEN),
          ),
          members: codeOf(
            await openFor(t, kind, userId, guestToken, eventId, MEMBERS),
          ),
          secret: codeOf(
            await openFor(t, kind, userId, guestToken, eventId, SECRET),
          ),
        };
        const vetted = kind !== 'guest' && VETTED.has(kind);
        if (vetted) {
          expect(results, kind).toEqual({
            open: 'ok',
            members: 'ok',
            secret: 'ok',
          });
        } else if (visibility === 'public') {
          expect(results, kind).toEqual({
            open: 'ok',
            members: 'TIER_VETTED_ONLY',
            secret: 'PRICE_MISMATCH',
          });
        } else {
          // The event gate refuses first, the same way for every tier.
          expect(results, kind).toEqual({
            open: 'FORBIDDEN',
            members: 'FORBIDDEN',
            secret: 'FORBIDDEN',
          });
        }
      }
    });
  }

  it('fails a hidden tier exactly like an unknown tier id', async () => {
    const {t, organizerId, users} = await setupWorld();
    const eventId = await seedTierEvent(t, organizerId, 'public');
    const guestToken = await createGuestToken(t);

    const hidden = await openFor(
      t,
      'unvetted',
      users.unvetted,
      guestToken,
      eventId,
      SECRET,
    );
    const unknown = await openFor(
      t,
      'unvetted',
      users.unvetted,
      guestToken,
      eventId,
      BOGUS,
    );
    expect(hidden).not.toBe('ok');
    expect(hidden).toEqual(unknown);

    const guestHidden = await openFor(
      t,
      'guest',
      null,
      guestToken,
      eventId,
      SECRET,
    );
    const guestUnknown = await openFor(
      t,
      'guest',
      null,
      guestToken,
      eventId,
      BOGUS,
    );
    expect(guestHidden).toEqual(guestUnknown);
    expect(guestHidden).toEqual(hidden);
  });

  it('returns a stable code and the tier id for a locked tier', async () => {
    const {t, organizerId, users} = await setupWorld();
    const eventId = await seedTierEvent(t, organizerId, 'public');
    const error = await t
      .withIdentity({subject: users.unvetted})
      .mutation(api.orders.core.open, {
        eventId,
        quantity: 1,
        tier: MEMBERS,
        totalAmount: PRICE,
      })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ConvexError);
    expect((error as ConvexError<{code: string}>).data).toMatchObject({
      code: 'TIER_VETTED_ONLY',
      tierId: MEMBERS,
    });
  });

  it('records the vetted source as trust for a vetted-only tier on a public event', async () => {
    const {t, organizerId, trustedOrgId, users} = await setupWorld();
    const eventId = await seedTierEvent(t, organizerId, 'public');

    const openTier = await t
      .withIdentity({subject: users.direct})
      .mutation(api.orders.core.open, {
        eventId,
        quantity: 1,
        tier: OPEN,
        totalAmount: PRICE,
      });
    const directMembers = await t
      .withIdentity({subject: users.direct})
      .mutation(api.orders.core.open, {
        eventId,
        quantity: 1,
        tier: MEMBERS,
        totalAmount: PRICE,
      });
    const sharedSecret = await t
      .withIdentity({subject: users.shared})
      .mutation(api.orders.core.open, {
        eventId,
        quantity: 1,
        tier: SECRET,
        totalAmount: PRICE,
      });

    const orders = await t.run(async (ctx) => ({
      open: await ctx.db.get('ticket_orders', openTier.orderId),
      members: await ctx.db.get('ticket_orders', directMembers.orderId),
      secret: await ctx.db.get('ticket_orders', sharedSecret.orderId),
    }));
    expect(orders.open?.trustSource).toBe('open_access');
    expect(orders.members?.trustSource).toBe('direct');
    expect(orders.members?.trustViaOrganizerId).toBeUndefined();
    expect(orders.secret?.trustSource).toBe('shared');
    expect(orders.secret?.trustViaOrganizerId).toBe(trustedOrgId);
  });

  it('gates free claims for users and guests', async () => {
    const {t, organizerId, users} = await setupWorld();
    const eventId = await seedTierEvent(t, organizerId, 'public', {
      ticketTiers: tiers(0),
    });
    const guestToken = await createGuestToken(t);
    const asUnvetted = t.withIdentity({subject: users.unvetted});

    const claim = (tier: string) =>
      outcome(() =>
        asUnvetted.mutation(api.orders.core.claimFreeTicket, {
          eventId,
          quantity: 1,
          tier,
        }),
      );
    const guestClaim = (tier: string) =>
      outcome(() =>
        t.mutation(api.orders.core.claimFreeTicketAsGuest, {
          sessionToken: guestToken,
          eventId,
          quantity: 1,
          tier,
          termsAccepted: true,
        }),
      );

    expect(codeOf(await claim(MEMBERS))).toBe('TIER_VETTED_ONLY');
    expect(await claim(SECRET)).toEqual(await claim(BOGUS));
    expect(codeOf(await guestClaim(MEMBERS))).toBe('TIER_VETTED_ONLY');
    expect(await guestClaim(SECRET)).toEqual(await guestClaim(BOGUS));
    expect(codeOf(await claim(OPEN))).toBe('ok');

    const directClaim = await outcome(() =>
      t
        .withIdentity({subject: users.direct})
        .mutation(api.orders.core.claimFreeTicket, {
          eventId,
          quantity: 1,
          tier: SECRET,
        }),
    );
    expect(directClaim).toBe('ok');
  });

  it('does not hand back an open hold once its tier is narrowed, but still completes it', async () => {
    const {t, organizerId, users} = await setupWorld();
    const eventId = await seedTierEvent(t, organizerId, 'public');
    const asUnvetted = t.withIdentity({subject: users.unvetted});
    const openArgs = {eventId, quantity: 1, tier: OPEN, totalAmount: PRICE};
    const first = await asUnvetted.mutation(api.orders.core.open, openArgs);

    // The organizer narrows the tier while the buyer is mid-checkout.
    await t
      .withIdentity({subject: users.admin})
      .mutation(api.events.management.update, {
        id: eventId,
        ticketTiers: tiers().map((tier): EventTicketTier =>
          tier.id === OPEN ? {...tier, visibility: 'public_viewable'} : tier,
        ),
      });

    expect(
      codeOf(
        await outcome(() =>
          asUnvetted.mutation(api.orders.core.open, openArgs),
        ),
      ),
    ).toBe('TIER_VETTED_ONLY');

    // A payment that already started is honored, like a stop-sales.
    await t.run((ctx) =>
      completePrimaryOrderState(ctx, {orderId: first.orderId}),
    );
    const order = await t.run((ctx) =>
      ctx.db.get('ticket_orders', first.orderId),
    );
    expect(order?.state).toBe('completed');
  });

  it('stores tier visibility only when it narrows', async () => {
    const {t, organizerId, users} = await setupWorld();
    const eventId = await t
      .withIdentity({subject: users.admin})
      .mutation(api.events.management.create, {
        title: 'Normalized',
        date: '2030-12-15T20:00:00.000Z',
        totalTickets: 50,
        status: 'draft',
        visibility: 'public',
        organizerId,
        ticketTiers: [
          {
            name: 'Plain',
            pricing: {kind: 'fixed', priceCents: PRICE},
            visibility: 'public',
          },
          {
            name: 'Members',
            pricing: {kind: 'fixed', priceCents: PRICE},
            visibility: 'public_viewable',
          },
          {
            name: 'Secret',
            pricing: {kind: 'fixed', priceCents: PRICE},
            visibility: 'private',
          },
        ],
      });
    const stored = await t.run((ctx) => ctx.db.get('events', eventId));
    expect(stored?.ticketTiers?.[0]).not.toHaveProperty('visibility');
    expect(stored?.ticketTiers?.map((tier) => tier.visibility)).toEqual([
      undefined,
      'public_viewable',
      'private',
    ]);
  });
});

describe('tier visibility: resale', () => {
  async function setupResale() {
    const world = await setupWorld();
    const {t, organizerId} = world;
    const eventId = await seedTierEvent(t, organizerId, 'public', {
      totalTickets: 3,
      resaleEnabled: true,
    });
    const sellerId = await createUser(t, 'Seller');
    for (const tier of [OPEN, MEMBERS, SECRET]) {
      const ticketId = await t.mutation(api.testing.tickets.seedTicket, {
        userId: sellerId,
        eventId,
        status: 'valid',
        tier,
        trustSource: 'direct',
      });
      await t.mutation(api.testing.resale.seedResaleListing, {
        ticketId,
        eventId,
        sellerId,
        status: 'listed',
      });
    }
    return {...world, eventId, sellerId};
  }

  it('advertises only resale tickets the caller can buy', async () => {
    const {t, eventId, users} = await setupResale();

    const unvetted = await t
      .withIdentity({subject: users.unvetted})
      .query(api.events.public.getAvailability, {eventId, now: Date.now()});
    expect(unvetted?.resaleAvailable).toBe(1);
    expect(unvetted?.resaleTierIds).toEqual([OPEN]);

    const unvettedBatch = await t
      .withIdentity({subject: users.unvetted})
      .query(api.events.public.getBatchAvailability, {
        eventIds: [eventId],
        now: Date.now(),
      });
    expect(unvettedBatch[eventId]?.resaleAvailable).toBe(1);

    const direct = await t
      .withIdentity({subject: users.direct})
      .query(api.events.public.getAvailability, {eventId, now: Date.now()});
    expect(direct?.resaleAvailable).toBe(3);
    expect(direct?.resaleTierIds?.slice().sort()).toEqual(
      [OPEN, MEMBERS, SECRET].sort(),
    );
  });

  it('gates resale checkout per tier with the same errors as primary', async () => {
    const {t, eventId, users} = await setupResale();
    const asUnvetted = t.withIdentity({subject: users.unvetted});
    const resale = (tier: string) =>
      outcome(() =>
        asUnvetted.mutation(api.orders.core.openResale, {
          eventId,
          tier,
          totalAmount: PRICE,
        }),
      );

    expect(codeOf(await resale(MEMBERS))).toBe('TIER_VETTED_ONLY');
    expect(await resale(SECRET)).toEqual(await resale(BOGUS));
    expect(codeOf(await resale(SECRET))).toBe('PRICE_MISMATCH');
    expect(await resale(OPEN)).toBe('ok');

    const direct = await t
      .withIdentity({subject: users.direct})
      .mutation(api.orders.core.openResale, {
        eventId,
        tier: SECRET,
        totalAmount: PRICE,
      });
    const order = await t.run((ctx) =>
      ctx.db.get('ticket_orders', direct.orderId),
    );
    expect(order?.trustSource).toBe('direct');
  });
});

describe('tier visibility: lookup cost', () => {
  it('skips vetted lookups for events without narrowing tiers', async () => {
    const {t, organizerId, users} = await setupWorld();
    const eventId = await seedTierEvent(t, organizerId, 'public', {
      ticketTiers: [
        {id: OPEN, name: 'Open', pricing: {kind: 'fixed', priceCents: PRICE}},
      ],
    });
    const canSpy = vi.spyOn(authz, 'can');
    const result = await t.run(async (ctx) => {
      const event = (await ctx.db.get('events', eventId))!;
      const access = await resolveEventTicketTierAccess(
        ctx,
        users.unvetted,
        event,
        {eventPurchaseAccess: {allowed: true, source: 'open_access'}},
      );
      const visible = await listTicketTiersVisibleToUser(
        ctx,
        users.unvetted,
        event,
      );
      return {
        vettedAccess: access.vettedAccess,
        visible: visible.map((tier) => tier.id),
      };
    });
    expect(result).toEqual({vettedAccess: null, visible: [OPEN]});
    expect(canSpy).not.toHaveBeenCalled();
  });

  it('resolves vetted status once per organizer across a batch', async () => {
    const {t, organizerId, users} = await setupWorld();
    const eventIds = [
      await seedTierEvent(t, organizerId, 'public', {title: 'One'}),
      await seedTierEvent(t, organizerId, 'public', {title: 'Two'}),
      await seedTierEvent(t, organizerId, 'public', {title: 'Three'}),
    ];
    const asUnvetted = t.withIdentity({subject: users.unvetted});
    const canSpy = vi.spyOn(authz, 'can');

    await asUnvetted.query(api.events.public.getBatchAvailability, {
      eventIds: eventIds.slice(0, 1),
      now: Date.now(),
    });
    const singleEventCalls = canSpy.mock.calls.length;
    // The spy sees real lookups, so the equality below is meaningful.
    expect(singleEventCalls).toBeGreaterThan(0);
    canSpy.mockClear();

    const batch = await asUnvetted.query(
      api.events.public.getBatchAvailability,
      {eventIds, now: Date.now()},
    );
    expect(canSpy.mock.calls.length).toBe(singleEventCalls);
    for (const eventId of eventIds) {
      expect(batch[eventId]?.lockedTierIds).toEqual([MEMBERS]);
    }
  });
});

describe('tier visibility: per-viewer sold out and locks', () => {
  type ViewerKind = 'anonymous' | 'unvetted' | 'direct' | 'admin';
  const VIEWERS: ViewerKind[] = ['anonymous', 'unvetted', 'direct', 'admin'];

  function clientFor(
    world: Awaited<ReturnType<typeof setupWorld>>,
    kind: ViewerKind,
  ) {
    return kind === 'anonymous'
      ? world.t
      : world.t.withIdentity({subject: world.users[kind]});
  }

  /**
   * What one caller is told about one event: single availability, batch
   * availability (signed-in callers only; anonymous batch is empty), the
   * community event list, and the anonymous landing card.
   */
  async function viewFor(
    world: Awaited<ReturnType<typeof setupWorld>>,
    kind: ViewerKind,
    eventId: Id<'events'>,
  ) {
    const client = clientFor(world, kind);
    const single = await client.query(api.events.public.getAvailability, {
      eventId,
      now: Date.now(),
    });
    const batch =
      kind === 'anonymous'
        ? null
        : (
            await client.query(api.events.public.getBatchAvailability, {
              eventIds: [eventId],
              now: Date.now(),
            })
          )[eventId];
    const listed = (
      await client.query(api.events.public.listByOrganizer, {
        organizerId: world.organizerId,
      })
    )?.events.find((event) => event._id === eventId);
    return {single, batch, listed};
  }

  async function publicCard(
    world: Awaited<ReturnType<typeof setupWorld>>,
    eventId: Id<'events'>,
  ) {
    const cards = await world.t.query(
      internal.events.public.listPublicUpcomingInternal,
      {},
    );
    return cards.find((card) => card._id === eventId);
  }

  async function sell(
    world: Awaited<ReturnType<typeof setupWorld>>,
    eventId: Id<'events'>,
    tier: string,
    userId: Id<'users'> = world.users.direct,
  ): Promise<Id<'tickets'>> {
    return world.t.mutation(api.testing.tickets.seedTicket, {
      userId,
      eventId,
      status: 'valid',
      tier,
      trustSource: 'direct',
    });
  }

  it('opens resale to a caller for whom only hidden stock is left (D4 example 1)', async () => {
    const world = await setupWorld();
    const {t, organizerId, users} = world;
    const eventId = await seedTierEvent(t, organizerId, 'public', {
      resaleEnabled: true,
      ticketTiers: [
        {
          id: OPEN,
          name: 'Open',
          pricing: {kind: 'fixed', priceCents: PRICE},
          limit: 1,
        },
        {
          id: SECRET,
          name: 'Secret',
          pricing: {kind: 'fixed', priceCents: PRICE},
          visibility: 'private',
          limit: 5,
        },
      ],
    });
    const sellerId = await createUser(t, 'Seller');
    const ticketId = await sell(world, eventId, OPEN, sellerId);
    await t.mutation(api.testing.resale.seedResaleListing, {
      ticketId,
      eventId,
      sellerId,
      status: 'listed',
    });

    // Anonymous callers are told it is sold out but get no resale.
    const anonymous = await viewFor(world, 'anonymous', eventId);
    expect(anonymous.single).toMatchObject({
      isSoldOut: true,
      soldOutTierIds: [OPEN],
      lockedTierIds: [],
      resaleAvailable: 0,
      resaleTierIds: [],
    });
    expect(anonymous.listed?.isSoldOut).toBe(true);
    expect((await publicCard(world, eventId))?.isSoldOut).toBe(true);

    // Unvetted: sold out for them, and the Open listing is theirs to buy.
    const unvetted = await viewFor(world, 'unvetted', eventId);
    expect(unvetted.single).toMatchObject({
      isSoldOut: true,
      soldOutTierIds: [OPEN],
      lockedTierIds: [],
      resaleAvailable: 1,
      resaleTierIds: [OPEN],
    });
    expect(unvetted.single?.resaleAvailableCapped).toBeUndefined();
    expect(unvetted.batch).toMatchObject({
      isSoldOut: true,
      lockedTierIds: [],
      resaleAvailable: 1,
    });
    expect(unvetted.listed?.isSoldOut).toBe(true);

    // Vetted callers and organizers keep the event-wide answer: not sold
    // out. The listing still counts, as before; clients offer resale only
    // once `isSoldOut` is true.
    for (const kind of ['direct', 'admin'] as const) {
      const {single, batch, listed} = await viewFor(world, kind, eventId);
      expect(single, kind).toMatchObject({
        isSoldOut: false,
        soldOutTierIds: [OPEN],
        lockedTierIds: [],
        resaleAvailable: 1,
        resaleTierIds: [OPEN],
      });
      expect(batch, kind).toMatchObject({isSoldOut: false, resaleAvailable: 1});
      expect(listed?.isSoldOut, kind).toBe(false);
    }

    // Checkout agrees with availability for every caller.
    const openResaleAs = (userId: Id<'users'>) =>
      outcome(() =>
        t.withIdentity({subject: userId}).mutation(api.orders.core.openResale, {
          eventId,
          tier: OPEN,
          totalAmount: PRICE,
        }),
      );
    for (const userId of [users.direct, users.shared, users.admin]) {
      expect(await openResaleAs(userId)).toEqual({
        code: 'LISTING_UNAVAILABLE',
        message: 'Resale tickets are only available when the event is sold out',
      });
    }
    expect(await openResaleAs(users.unvetted)).toBe('ok');
  });

  it('keeps resale closed while a locked tier is on sale (D4 example 2)', async () => {
    const world = await setupWorld();
    const {t, organizerId, users} = world;
    const eventId = await seedTierEvent(t, organizerId, 'public', {
      resaleEnabled: true,
      ticketTiers: [
        {
          id: OPEN,
          name: 'Open',
          pricing: {kind: 'fixed', priceCents: PRICE},
          limit: 1,
        },
        {
          id: MEMBERS,
          name: 'Members',
          pricing: {kind: 'fixed', priceCents: PRICE},
          visibility: 'public_viewable',
          limit: 5,
        },
      ],
    });
    const sellerId = await createUser(t, 'Seller');
    const ticketId = await sell(world, eventId, OPEN, sellerId);
    await t.mutation(api.testing.resale.seedResaleListing, {
      ticketId,
      eventId,
      sellerId,
      status: 'listed',
    });

    const unvetted = await viewFor(world, 'unvetted', eventId);
    expect(unvetted.single).toMatchObject({
      isSoldOut: false,
      soldOutTierIds: [OPEN],
      lockedTierIds: [MEMBERS],
    });
    expect(unvetted.batch).toMatchObject({
      isSoldOut: false,
      lockedTierIds: [MEMBERS],
    });

    for (const userId of [users.unvetted, users.direct]) {
      const result = await outcome(() =>
        t.withIdentity({subject: userId}).mutation(api.orders.core.openResale, {
          eventId,
          tier: OPEN,
          totalAmount: PRICE,
        }),
      );
      expect(codeOf(result)).toBe('LISTING_UNAVAILABLE');
    }
  });

  it('is not sold out while a locked tier is still on sale', async () => {
    const world = await setupWorld();
    const eventId = await seedTierEvent(world.t, world.organizerId, 'public', {
      ticketTiers: [
        {
          id: OPEN,
          name: 'Open',
          pricing: {kind: 'fixed', priceCents: PRICE},
          limit: 1,
        },
        {
          id: MEMBERS,
          name: 'Members',
          pricing: {kind: 'fixed', priceCents: PRICE},
          visibility: 'public_viewable',
          limit: 5,
        },
      ],
    });
    await sell(world, eventId, OPEN);

    for (const kind of VIEWERS) {
      const vetted = kind === 'direct' || kind === 'admin';
      const {single, batch, listed} = await viewFor(world, kind, eventId);
      const expected = {
        isSoldOut: false,
        soldOutTierIds: [OPEN],
        lockedTierIds: vetted ? [] : [MEMBERS],
      };
      expect(single, kind).toMatchObject(expected);
      if (batch !== null) expect(batch, kind).toMatchObject(expected);
      expect(listed?.isSoldOut, kind).toBe(false);
    }
    expect((await publicCard(world, eventId))?.isSoldOut).toBe(false);

    // Once the locked tier is gone too, everyone sees it sold out.
    for (let i = 0; i < 5; i += 1) {
      await sell(world, eventId, MEMBERS);
    }
    for (const kind of VIEWERS) {
      const {single, listed} = await viewFor(world, kind, eventId);
      expect(single?.isSoldOut, kind).toBe(true);
      expect(listed?.isSoldOut, kind).toBe(true);
    }
    expect((await publicCard(world, eventId))?.isSoldOut).toBe(true);
  });

  it('shows no locks on a public_viewable event and keeps its sold-out answer', async () => {
    const world = await setupWorld();
    const eventId = await seedTierEvent(
      world.t,
      world.organizerId,
      'public_viewable',
      {
        ticketTiers: [
          {
            id: OPEN,
            name: 'Open',
            pricing: {kind: 'fixed', priceCents: PRICE},
            limit: 1,
          },
          {
            id: MEMBERS,
            name: 'Members',
            pricing: {kind: 'fixed', priceCents: PRICE},
            visibility: 'public_viewable',
            limit: 1,
          },
        ],
      },
    );
    await sell(world, eventId, OPEN);

    for (const kind of VIEWERS) {
      const {single, batch, listed} = await viewFor(world, kind, eventId);
      const expected = {
        isSoldOut: false,
        soldOutTierIds: [OPEN],
        lockedTierIds: [],
      };
      expect(single, kind).toMatchObject(expected);
      if (batch !== null) expect(batch, kind).toMatchObject(expected);
      expect(listed?.isSoldOut, kind).toBe(false);
    }
    expect((await publicCard(world, eventId))?.isSoldOut).toBe(false);

    await sell(world, eventId, MEMBERS);
    for (const kind of VIEWERS) {
      const {single, batch, listed} = await viewFor(world, kind, eventId);
      expect(single, kind).toMatchObject({isSoldOut: true, lockedTierIds: []});
      if (batch !== null) expect(batch?.isSoldOut, kind).toBe(true);
      expect(listed?.isSoldOut, kind).toBe(true);
    }
    expect((await publicCard(world, eventId))?.isSoldOut).toBe(true);
  });

  it('leaves events without narrowing tiers unchanged and skips vetted lookups', async () => {
    const world = await setupWorld();
    const {t, organizerId} = world;
    const eventId = await seedTierEvent(t, organizerId, 'public', {
      ticketTiers: [
        {
          id: OPEN,
          name: 'Open',
          pricing: {kind: 'fixed', priceCents: PRICE},
          limit: 2,
        },
        {
          id: 't_late',
          name: 'Late',
          pricing: {kind: 'fixed', priceCents: PRICE},
          limit: 1,
        },
      ],
    });
    await sell(world, eventId, OPEN);
    await sell(world, eventId, OPEN);

    const canSpy = vi.spyOn(authz, 'can');
    const views = new Map<ViewerKind, Awaited<ReturnType<typeof viewFor>>>();
    for (const kind of ['anonymous', 'unvetted'] as const) {
      views.set(kind, await viewFor(world, kind, eventId));
    }
    const card = await publicCard(world, eventId);
    const purchaseLookups = canSpy.mock.calls.filter((call) =>
      call.includes('event:purchase'),
    );
    expect(purchaseLookups).toEqual([]);

    for (const kind of VIEWERS) {
      const view = views.get(kind) ?? (await viewFor(world, kind, eventId));
      expect(view.single, kind).toMatchObject({
        isSoldOut: false,
        soldOutTierIds: [OPEN],
        lockedTierIds: [],
      });
      expect(view.listed?.isSoldOut, kind).toBe(false);
    }
    expect(card?.isSoldOut).toBe(false);

    await sell(world, eventId, 't_late');
    for (const kind of VIEWERS) {
      const {single, batch, listed} = await viewFor(world, kind, eventId);
      expect(single?.isSoldOut, kind).toBe(true);
      if (batch !== null) expect(batch?.isSoldOut, kind).toBe(true);
      expect(listed?.isSoldOut, kind).toBe(true);
    }
    expect((await publicCard(world, eventId))?.isSoldOut).toBe(true);
  });

  it('still looks up vetted status when an event has a narrowing tier', async () => {
    const world = await setupWorld();
    const eventId = await seedTierEvent(world.t, world.organizerId, 'public');
    const canSpy = vi.spyOn(authz, 'can');
    await viewFor(world, 'unvetted', eventId);
    expect(
      canSpy.mock.calls.some((call) => call.includes('event:purchase')),
    ).toBe(true);
  });
});

describe('tier visibility: resale opens when sold out for the caller', () => {
  /**
   * Public event, resale on: Open (limit 1) and Members (vetted-only, limit 1)
   * both sold out with one listing each, Secret (hidden, limit 5) with one
   * listing and stock left. Sold out for unvetted callers only.
   */
  async function setupSoldOutForUnvetted() {
    const world = await setupWorld();
    const {t, organizerId} = world;
    const eventId = await seedTierEvent(t, organizerId, 'public', {
      resaleEnabled: true,
      ticketTiers: [
        {
          id: OPEN,
          name: 'Open',
          pricing: {kind: 'fixed', priceCents: PRICE},
          limit: 1,
        },
        {
          id: MEMBERS,
          name: 'Members',
          pricing: {kind: 'fixed', priceCents: PRICE},
          visibility: 'public_viewable',
          limit: 1,
        },
        {
          id: SECRET,
          name: 'Secret',
          pricing: {kind: 'fixed', priceCents: PRICE},
          visibility: 'private',
          limit: 5,
        },
      ],
    });
    const sellerId = await createUser(t, 'Seller');
    for (const tier of [OPEN, MEMBERS, SECRET]) {
      const ticketId = await t.mutation(api.testing.tickets.seedTicket, {
        userId: sellerId,
        eventId,
        status: 'valid',
        tier,
        trustSource: 'direct',
      });
      await t.mutation(api.testing.resale.seedResaleListing, {
        ticketId,
        eventId,
        sellerId,
        status: 'listed',
      });
    }
    return {...world, eventId};
  }

  async function resaleState(t: T, eventId: Id<'events'>) {
    return t.run(async (ctx) => ({
      orders: (await ctx.db.query('ticket_orders').collect())
        .filter((order) => order.eventId === eventId)
        .map((order) => ({id: order._id, state: order.state})),
      listings: (
        await ctx.db
          .query('resale_listings')
          .withIndex('by_event_status', (q) => q.eq('eventId', eventId))
          .collect()
      ).map((listing) => ({id: listing._id, status: listing.status})),
    }));
  }

  function openResaleAs(
    t: T,
    userId: Id<'users'> | null,
    eventId: Id<'events'>,
    tier: string,
  ) {
    const client = userId === null ? t : t.withIdentity({subject: userId});
    return outcome(() =>
      client.mutation(api.orders.core.openResale, {
        eventId,
        tier,
        totalAmount: PRICE,
      }),
    );
  }

  it('lets an unvetted caller buy only tiers they may buy, and probes stay indistinguishable', async () => {
    const {t, eventId, users} = await setupSoldOutForUnvetted();
    const before = await resaleState(t, eventId);

    expect(
      codeOf(await openResaleAs(t, users.unvetted, eventId, MEMBERS)),
    ).toBe('TIER_VETTED_ONLY');
    const hidden = await openResaleAs(t, users.unvetted, eventId, SECRET);
    const unknown = await openResaleAs(t, users.unvetted, eventId, BOGUS);
    expect(codeOf(hidden)).toBe('PRICE_MISMATCH');
    expect(hidden).toEqual(unknown);
    const [hiddenError, unknownError] = await Promise.all(
      [SECRET, BOGUS].map((tier) =>
        t
          .withIdentity({subject: users.unvetted})
          .mutation(api.orders.core.openResale, {
            eventId,
            tier,
            totalAmount: PRICE,
          })
          .catch(
            (caught: unknown) =>
              (caught as ConvexError<Record<string, string>>).data,
          ),
      ),
    );
    expect(hiddenError).toEqual(unknownError);
    // No order opened and no listing touched by any refused request.
    expect(await resaleState(t, eventId)).toEqual(before);

    expect(await openResaleAs(t, users.unvetted, eventId, OPEN)).toBe('ok');
  });

  it('keeps vetted callers on the event-wide rule while hidden stock is left', async () => {
    const {t, eventId, users} = await setupSoldOutForUnvetted();
    for (const userId of [users.direct, users.shared, users.admin]) {
      for (const tier of [OPEN, MEMBERS, SECRET]) {
        expect(codeOf(await openResaleAs(t, userId, eventId, tier))).toBe(
          'LISTING_UNAVAILABLE',
        );
      }
    }
  });

  it('refuses anonymous callers as before', async () => {
    // Guests have no resale entry point; anonymous callers stop at sign-in.
    const {t, eventId} = await setupSoldOutForUnvetted();
    expect(codeOf(await openResaleAs(t, null, eventId, OPEN))).toBe(
      'UNAUTHENTICATED',
    );
  });

  it('keeps resale closed to an unvetted caller while a buyable tier has stock', async () => {
    const world = await setupWorld();
    const {t, organizerId, users} = world;
    const eventId = await seedTierEvent(t, organizerId, 'public', {
      resaleEnabled: true,
      ticketTiers: [
        {
          id: OPEN,
          name: 'Open',
          pricing: {kind: 'fixed', priceCents: PRICE},
          limit: 2,
        },
        {
          id: SECRET,
          name: 'Secret',
          pricing: {kind: 'fixed', priceCents: PRICE},
          visibility: 'private',
          limit: 1,
        },
      ],
    });
    const sellerId = await createUser(t, 'Seller');
    for (const tier of [OPEN, SECRET]) {
      const ticketId = await t.mutation(api.testing.tickets.seedTicket, {
        userId: sellerId,
        eventId,
        status: 'valid',
        tier,
        trustSource: 'direct',
      });
      await t.mutation(api.testing.resale.seedResaleListing, {
        ticketId,
        eventId,
        sellerId,
        status: 'listed',
      });
    }
    const view = await t
      .withIdentity({subject: users.unvetted})
      .query(api.events.public.getAvailability, {eventId, now: Date.now()});
    expect(view?.isSoldOut).toBe(false);
    expect(codeOf(await openResaleAs(t, users.unvetted, eventId, OPEN))).toBe(
      'LISTING_UNAVAILABLE',
    );
  });

  it('resumes an open resale hold', async () => {
    const {t, eventId, users} = await setupSoldOutForUnvetted();
    const asUnvetted = t.withIdentity({subject: users.unvetted});
    const args = {eventId, tier: OPEN, totalAmount: PRICE};
    const first = await asUnvetted.mutation(api.orders.core.openResale, args);
    const second = await asUnvetted.mutation(api.orders.core.openResale, args);
    expect(second.orderId).toBe(first.orderId);
  });
});

describe('batch availability read budget', () => {
  it('keeps the single-event caps for small batches', () => {
    expect(getBatchResaleCountLimits(1)).toEqual({
      listingLimit: LISTED_RESALE_COUNT_LIMIT,
      ticketReadLimit: RESALE_LISTING_SCAN_LIMIT,
    });
  });

  it('splits the listing budget across a full batch', () => {
    const {listingLimit, ticketReadLimit} = getBatchResaleCountLimits(50);
    expect(listingLimit * 50).toBeLessThanOrEqual(
      BATCH_RESALE_LISTING_READ_BUDGET,
    );
    expect(ticketReadLimit).toBeLessThanOrEqual(RESALE_LISTING_SCAN_LIMIT);
    // Convex: 32,000 documents scanned and 4,096 get/query calls per query.
    // Each event reads at most `listingLimit + 1` listings, or
    // `ticketReadLimit + 1` listings plus one ticket each.
    expect(50 * (listingLimit + 1)).toBeLessThan(32_000 / 2);
    expect(50 * (ticketReadLimit + 1)).toBeLessThan(4_096 * 0.75);
  });

  it('reports a capped lower bound when an event has more listings than its share', async () => {
    const world = await setupWorld();
    const {t, organizerId, users} = world;
    const eventId = await seedTierEvent(t, organizerId, 'public', {
      totalTickets: RESALE_LISTING_SCAN_LIMIT + 1,
      resaleEnabled: true,
      ticketTiers: tiers(),
    });
    const sellerId = await createUser(t, 'Seller');
    for (let i = 0; i <= RESALE_LISTING_SCAN_LIMIT; i += 1) {
      const ticketId = await t.mutation(api.testing.tickets.seedTicket, {
        userId: sellerId,
        eventId,
        status: 'valid',
        tier: OPEN,
        trustSource: 'direct',
      });
      await t.mutation(api.testing.resale.seedResaleListing, {
        ticketId,
        eventId,
        sellerId,
        status: 'listed',
      });
    }

    // Unvetted: some tiers are not buyable, so each listing's ticket is read,
    // within the resale checkout window.
    const batch = await t
      .withIdentity({subject: users.unvetted})
      .query(api.events.public.getBatchAvailability, {
        eventIds: [eventId],
        now: Date.now(),
      });
    expect(batch[eventId]).toMatchObject({
      isSoldOut: true,
      resaleAvailable: RESALE_LISTING_SCAN_LIMIT,
      resaleAvailableCapped: true,
    });

    // Vetted: every tier is buyable, so the plain count runs to its cap.
    const directBatch = await t
      .withIdentity({subject: users.direct})
      .query(api.events.public.getBatchAvailability, {
        eventIds: [eventId],
        now: Date.now(),
      });
    expect(directBatch[eventId]?.resaleAvailable).toBe(
      RESALE_LISTING_SCAN_LIMIT + 1,
    );
    expect(directBatch[eventId]?.resaleAvailableCapped).toBeUndefined();
  });
});
