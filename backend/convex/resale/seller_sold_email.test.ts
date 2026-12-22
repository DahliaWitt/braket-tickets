import {afterEach, describe, expect, it, vi} from 'vitest';
import {api, internal} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import {convexTest} from '../setup.testing';
import {guardEmailDedup, hasEmailDedup} from '../lib/email_dedup';
import {enqueueEmailDelivery} from '../lib/email_delivery_wrapper';
import {logger} from '../lib/logger';
import {buildResaleSoldDedupKey} from '../lib/resale/settlement';

// Pass-through wrapper so one test can make the enqueue throw.
vi.mock('../lib/email_delivery_wrapper', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../lib/email_delivery_wrapper')>();
  return {
    ...actual,
    enqueueEmailDelivery: vi.fn(actual.enqueueEmailDelivery),
  };
});

type TestInstance = ReturnType<typeof convexTest>;

const SOLD_SUBJECT = 'Your resale ticket for Sold Email Event sold';

async function createUser(
  t: TestInstance,
  name: string,
  email: string,
): Promise<Id<'users'>> {
  return await t.mutation(api.testing.users.createUserDirectly, {name, email});
}

async function createSoldOutEvent(
  t: TestInstance,
  resaleFeePct?: number,
): Promise<Id<'events'>> {
  const organizerId = await t.mutation(api.testing.communities.seedOrganizer, {
    name: 'Sold Email Organizer',
    isPlatformOrganizer: true,
  });
  return await t.mutation(api.testing.events.seedEvent, {
    title: 'Sold Email Event',
    // A range tier lets the resale buyer pay less than the seller did.
    ticketTiers: [
      {id: 'regular', name: 'Regular', pricing: {kind: 'range', minCents: 500}},
    ],
    totalTickets: 1,
    maxTicketsPerUser: 4,
    date: '2030-12-15',
    visibility: 'public',
    resaleEnabled: true,
    resaleFeePct,
    ticketSalesStatus: 'active',
    organizerId,
  });
}

/** Seller holds a complimentary ticket (no order), so nothing is refunded. */
async function listComplimentaryTicket(
  t: TestInstance,
  sellerId: Id<'users'>,
  eventId: Id<'events'>,
): Promise<Id<'resale_listings'>> {
  const ticketId = await t.mutation(api.testing.tickets.seedTicket, {
    userId: sellerId,
    eventId,
    status: 'valid',
    tier: 'regular',
    trustSource: 'open_access',
  });
  return await t.mutation(api.testing.resale.seedResaleListing, {
    ticketId,
    eventId,
    sellerId,
    status: 'listed',
  });
}

/** Seller paid for the ticket, so the resale queues a Stripe refund. */
async function listPaidTicket(
  t: TestInstance,
  sellerId: Id<'users'>,
  eventId: Id<'events'>,
): Promise<Id<'resale_listings'>> {
  const sellerOrder = await t
    .withIdentity({subject: sellerId})
    .mutation(api.orders.core.open, {
      eventId,
      quantity: 1,
      tier: 'regular',
      totalAmount: 2500,
    });
  await t.action(internal.orders.core.settlePaidOrderFromStripe, {
    orderId: sellerOrder.orderId,
    stripePaymentIntentId: 'pi_sold_email_seller',
    stripeChargeId: 'ch_sold_email_seller',
    note: 'resale_test',
  });
  const ticketId = await t.run(async (ctx) => {
    const ticket = await ctx.db
      .query('tickets')
      .withIndex('by_order', (q) => q.eq('orderId', sellerOrder.orderId))
      .unique();
    return ticket!._id;
  });
  return await t.mutation(api.testing.resale.seedResaleListing, {
    ticketId,
    eventId,
    sellerId,
    status: 'listed',
  });
}

async function buyResaleTicket(
  t: TestInstance,
  buyerId: Id<'users'>,
  eventId: Id<'events'>,
): Promise<void> {
  const order = await t
    .withIdentity({subject: buyerId})
    .mutation(api.orders.core.openResale, {
      eventId,
      tier: 'regular',
      totalAmount: 1000,
    });
  await t.action(internal.orders.core.settlePaidOrderFromStripe, {
    orderId: order.orderId,
    stripePaymentIntentId: 'pi_sold_email_buyer',
    stripeChargeId: 'ch_sold_email_buyer',
    note: 'resale_test',
  });
}

// Strip tags and collapse whitespace so a breakdown row reads "label amount".
function text(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function getSoldEmails(t: TestInstance, to: string) {
  const emails = await t.query(api.testing.email.getSentEmails, {to});
  return emails.filter((email) => email.subject === SOLD_SUBJECT);
}

/** Sold emails to any recipient, so a send to a bad address is still seen. */
async function countAllSoldEmails(t: TestInstance): Promise<number> {
  return await t.run(async (ctx) => {
    const emails = await ctx.db.query('testEmails').collect();
    return emails.filter((email) => email.subject === SOLD_SUBJECT).length;
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('resale seller sold email', () => {
  it('shows the fee breakdown and refund when a Stripe refund is queued', async () => {
    const t = convexTest();
    const sellerId = await createUser(
      t,
      'Paid Seller',
      'sold-paid-seller@example.com',
    );
    const buyerId = await createUser(
      t,
      'Resale Buyer',
      'sold-paid-buyer@example.com',
    );
    const eventId = await createSoldOutEvent(t, 4.2);
    const listingId = await listPaidTicket(t, sellerId, eventId);

    await buyResaleTicket(t, buyerId, eventId);

    const listing = await t.run(async (ctx) =>
      ctx.db.get('resale_listings', listingId),
    );
    expect(listing?.status).toBe('completed');
    expect(listing?.sellerRefundState).toBe('pending');
    // Seller paid $25.00 and the buyer $10.00: the refund still comes from
    // the seller's $25.00. A 4.2% fee rounds to $1.05, so $23.95 back.
    expect(listing?.resaleFeeCents).toBe(105);
    expect(listing?.sellerRefundAmountCents).toBe(2395);

    const emails = await getSoldEmails(t, 'sold-paid-seller@example.com');
    expect(emails).toHaveLength(1);
    const body = text(emails[0]?.html ?? '');
    expect(body).toContain('You paid $25.00');
    expect(body).toContain('Resale fee (4.2%) -$1.05');
    expect(body).toContain('Your refund $23.95');
    expect(body).toContain('A refund of $23.95 is on its way back');
    expect(body).toContain('it can take several days to show up');
    expect(body).not.toContain('No refund is owed');

    expect(await getSoldEmails(t, 'sold-paid-buyer@example.com')).toHaveLength(
      0,
    );
    const dedupClaimed = await t.run(async (ctx) =>
      hasEmailDedup(ctx, buildResaleSoldDedupKey(listingId)),
    );
    expect(dedupClaimed).toBe(true);
  });

  it('shows the breakdown without refund promises when the fee eats the whole amount', async () => {
    const t = convexTest();
    const sellerId = await createUser(
      t,
      'Full Fee Seller',
      'sold-fullfee-seller@example.com',
    );
    const buyerId = await createUser(
      t,
      'Resale Buyer',
      'sold-fullfee-buyer@example.com',
    );
    const eventId = await createSoldOutEvent(t, 100);
    const listingId = await listPaidTicket(t, sellerId, eventId);

    await buyResaleTicket(t, buyerId, eventId);

    const listing = await t.run(async (ctx) =>
      ctx.db.get('resale_listings', listingId),
    );
    expect(listing?.status).toBe('completed');
    expect(listing?.sellerRefundAmountCents).toBe(0);

    const emails = await getSoldEmails(t, 'sold-fullfee-seller@example.com');
    expect(emails).toHaveLength(1);
    const body = text(emails[0]?.html ?? '');
    expect(body).toContain('You paid $25.00');
    expect(body).toContain('Resale fee (100%) -$25.00');
    expect(body).toContain('Your refund $0.00');
    expect(body).toContain('The resale fee covered the full amount you paid');
    expect(body).not.toContain('on its way');
    expect(body).not.toContain('No refund is owed');
  });

  it('skips the breakdown when no resale fee was taken', async () => {
    const t = convexTest();
    const sellerId = await createUser(
      t,
      'Zero Rate Seller',
      'sold-nofee-seller@example.com',
    );
    const buyerId = await createUser(
      t,
      'Resale Buyer',
      'sold-nofee-buyer@example.com',
    );
    const eventId = await createSoldOutEvent(t, 0);
    const listingId = await listPaidTicket(t, sellerId, eventId);

    await buyResaleTicket(t, buyerId, eventId);

    const listing = await t.run(async (ctx) =>
      ctx.db.get('resale_listings', listingId),
    );
    expect(listing?.sellerRefundAmountCents).toBe(2500);

    const emails = await getSoldEmails(t, 'sold-nofee-seller@example.com');
    expect(emails).toHaveLength(1);
    const body = text(emails[0]?.html ?? '');
    expect(body).toContain('A refund of $25.00 is on its way back');
    expect(body).not.toContain('REFUND BREAKDOWN');
    expect(body).not.toMatch(/\bfees?\b/i);
  });

  it('sends the sold email without refund copy when nothing is owed', async () => {
    const t = convexTest();
    const sellerId = await createUser(
      t,
      'Comp Seller',
      'sold-comp-seller@example.com',
    );
    const buyerId = await createUser(
      t,
      'Resale Buyer',
      'sold-comp-buyer@example.com',
    );
    const eventId = await createSoldOutEvent(t);
    const listingId = await listComplimentaryTicket(t, sellerId, eventId);

    await buyResaleTicket(t, buyerId, eventId);

    const listing = await t.run(async (ctx) =>
      ctx.db.get('resale_listings', listingId),
    );
    expect(listing?.status).toBe('completed');
    expect(listing?.sellerRefundAmountCents).toBe(0);

    const emails = await getSoldEmails(t, 'sold-comp-seller@example.com');
    expect(emails).toHaveLength(1);
    expect(emails[0]?.html).toContain('No refund is owed');
    expect(emails[0]?.html).not.toContain('refund of');
    expect(emails[0]?.html).not.toContain('REFUND BREAKDOWN');
  });

  it('skips the email when the dedup slot is already claimed', async () => {
    const t = convexTest();
    const sellerId = await createUser(
      t,
      'Retry Seller',
      'sold-retry-seller@example.com',
    );
    const buyerId = await createUser(
      t,
      'Resale Buyer',
      'sold-retry-buyer@example.com',
    );
    const eventId = await createSoldOutEvent(t);
    const listingId = await listComplimentaryTicket(t, sellerId, eventId);
    await t.run(async (ctx) =>
      guardEmailDedup(ctx, buildResaleSoldDedupKey(listingId)),
    );

    await buyResaleTicket(t, buyerId, eventId);

    const listing = await t.run(async (ctx) =>
      ctx.db.get('resale_listings', listingId),
    );
    expect(listing?.status).toBe('completed');
    expect(
      await getSoldEmails(t, 'sold-retry-seller@example.com'),
    ).toHaveLength(0);
  });

  it('warns and skips without claiming the dedup slot when the seller has no email', async () => {
    const t = convexTest();
    const sellerId: Id<'users'> = await t.run(async (ctx) =>
      // eslint-disable-next-line no-raw-db-mutations/no-raw-db-mutation -- no production seed path creates a user without an email
      ctx.db.insert('users', {name: 'No Email Seller'}),
    );
    const buyerId = await createUser(
      t,
      'Resale Buyer',
      'sold-noemail-buyer@example.com',
    );
    const eventId = await createSoldOutEvent(t);
    const listingId = await listComplimentaryTicket(t, sellerId, eventId);
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});

    await buyResaleTicket(t, buyerId, eventId);

    const listing = await t.run(async (ctx) =>
      ctx.db.get('resale_listings', listingId),
    );
    expect(listing?.status).toBe('completed');
    expect(warnSpy).toHaveBeenCalledWith(
      'resale',
      expect.stringContaining(`listing ${listingId}`),
    );
    const dedupClaimed = await t.run(async (ctx) =>
      hasEmailDedup(ctx, buildResaleSoldDedupKey(listingId)),
    );
    expect(dedupClaimed).toBe(false);
    expect(await countAllSoldEmails(t)).toBe(0);
  });

  it('completes the sale when the seller email cannot be enqueued', async () => {
    const t = convexTest();
    const sellerId = await createUser(
      t,
      'Unlucky Seller',
      'sold-throw-seller@example.com',
    );
    const buyerId = await createUser(
      t,
      'Resale Buyer',
      'sold-throw-buyer@example.com',
    );
    const eventId = await createSoldOutEvent(t);
    const listingId = await listPaidTicket(t, sellerId, eventId);
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});
    vi.mocked(enqueueEmailDelivery).mockRejectedValueOnce(
      new Error('API key is not set'),
    );

    await buyResaleTicket(t, buyerId, eventId);

    const {listing, buyerTickets} = await t.run(async (ctx) => ({
      listing: await ctx.db.get('resale_listings', listingId),
      buyerTickets: await ctx.db
        .query('tickets')
        .withIndex('by_user_event', (q) =>
          q.eq('userId', buyerId).eq('eventId', eventId),
        )
        .collect(),
    }));
    expect(listing?.status).toBe('completed');
    expect(listing?.sellerRefundState).toBe('pending');
    expect(buyerTickets.map((ticket) => ticket.status)).toEqual(['valid']);
    expect(errorSpy).toHaveBeenCalledWith(
      'resale',
      expect.stringContaining(`listing ${listingId}`),
      'API key is not set',
    );
    expect(await countAllSoldEmails(t)).toBe(0);
  });
});
