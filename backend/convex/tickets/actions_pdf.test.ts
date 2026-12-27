import * as QRCode from 'qrcode';
import {describe, expect, it, vi} from 'vitest';
import {api, internal} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import {convexTest, restoreEnv, snapshotEnv} from '../setup.testing';
import {buildOrderTicketPdfArtifacts} from './actions';

describe('ticket PDF action helpers', () => {
  it('builds one PDF artifact per ticket in an order', async () => {
    const event = {
      title: 'Two Ticket Night',
      date: '2026-02-03T04:05:06.000Z',
    };
    const tickets = [
      {_id: 'ticket_one' as Id<'tickets'>, tier: 'regular' as const},
      {_id: 'ticket_two' as Id<'tickets'>, tier: 'supporter' as const},
    ];

    const artifacts = await buildOrderTicketPdfArtifacts({
      event,
      tickets,
      attendeeName: 'Multi Ticket Buyer',
      promoterName: 'Prism Society',
    });

    expect(artifacts).toHaveLength(2);
    expect(artifacts.map((artifact) => artifact.ticketId)).toEqual([
      'ticket_one',
      'ticket_two',
    ]);
    expect(artifacts.map((artifact) => artifact.pdfData.ticketId)).toEqual([
      'ticket_one',
      'ticket_two',
    ]);
    expect(artifacts.every((artifact) => artifact.qrCodeDataUrl)).toBe(true);
  });

  it('uses event-timezone midnight for legacy date-only event dates', async () => {
    const [artifact] = await buildOrderTicketPdfArtifacts({
      event: {
        title: 'Legacy Date Night',
        date: '2026-02-26',
      },
      tickets: [{_id: 'ticket_one' as Id<'tickets'>}],
      attendeeName: 'Legacy Buyer',
      promoterName: 'Prism Society',
    });

    expect(artifact?.pdfData.eventDate).toBe(
      new Date('2026-02-26T08:00:00.000Z').getTime(),
    );
  });
});

describe('sendTicketsAction', () => {
  const ENV_KEYS = [
    'CONVEX_CLOUD_URL',
    'RESEND_API_KEY',
    'EMAIL_FROM',
  ] as const;

  it('emails only the tickets that are still valid, and nothing once all are refunded', async () => {
    const t = convexTest();
    const userId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Buyer',
      email: 'buyer@example.com',
    });
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {name: 'Ticket Email Org'},
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Ticket Email Event',
      date: '2030-01-01',
      price: 100,
      totalTickets: 100,
      status: 'published',
      visibility: 'public',
      organizerId,
    });
    const orderId = await t.mutation(api.testing.orders.seedPayment, {
      userId,
      eventId,
      amount: 200,
      quantity: 2,
      status: 'completed',
      trustSource: 'open_access',
    });
    const seedTicket = () =>
      t.mutation(api.testing.tickets.seedTicket, {
        userId,
        eventId,
        orderId,
        status: 'valid',
        tier: 'regular',
      });
    const first = await seedTicket();
    const second = await seedTicket();
    const refund = (ticketId: Id<'tickets'>) =>
      t.mutation(api.testing.tickets.setTicketStatus, {
        ticketId,
        status: 'refunded',
      });
    const qrPng = async (ticketId: Id<'tickets'>) =>
      (await QRCode.toDataURL(`TICKET:${ticketId}`, {margin: 1})).split(',')[1];

    const env = snapshotEnv(ENV_KEYS);
    // A production-like deployment, so the real provider request is built.
    process.env['CONVEX_CLOUD_URL'] = 'https://prod.example.convex.cloud';
    process.env['RESEND_API_KEY'] = 're_test_key';
    process.env['EMAIL_FROM'] = 'tickets@example.com';
    const realFetch = globalThis.fetch;
    let requests: string[] = [];
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input, init) => {
        // The PDF renderer loads its wasm from a data: URL.
        if (String(input).startsWith('data:')) return realFetch(input, init);
        requests.push(String(init?.body));
        return Response.json({id: 'provider-id'});
      });
    const send = async () => {
      requests = [];
      await t.action(internal.tickets.actions.sendTicketsAction, {orderId});
      return requests.map((body) => {
        const {to, attachments} = JSON.parse(body) as {
          to: string;
          attachments: Array<{filename: string; content: string}>;
        };
        return {
          to,
          pdfCount: attachments.filter((file) => file.filename.endsWith('.pdf'))
            .length,
          qrCode: attachments.find((file) => file.filename === 'qrcode.png')
            ?.content,
        };
      });
    };

    try {
      expect(await send()).toEqual([
        {
          to: 'buyer@example.com',
          pdfCount: 2,
          qrCode: await qrPng(first),
        },
      ]);

      await refund(first);
      expect(await send()).toEqual([
        {
          to: 'buyer@example.com',
          pdfCount: 1,
          qrCode: await qrPng(second),
        },
      ]);

      await refund(second);
      expect(await send()).toEqual([]);
    } finally {
      fetchMock.mockRestore();
      restoreEnv(ENV_KEYS, env);
    }
  });

  it('emails the tier, ticket count, and total paid for the order', async () => {
    const t = convexTest();
    const userId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Buyer',
      email: 'buyer@example.com',
    });
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {name: 'Tier Org'},
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Two Ticket Night',
      ticketTiers: [
        {
          id: 'tier_early',
          name: 'Early <Bird>',
          pricing: {kind: 'fixed', priceCents: 1750},
        },
      ],
      totalTickets: 100,
      date: '2030-01-01T04:00:00.000Z',
      status: 'published',
      visibility: 'public',
      organizerId,
    });
    const orderId = await t.mutation(api.testing.orders.seedPayment, {
      userId,
      eventId,
      amount: 3500,
      quantity: 2,
      status: 'completed',
      tier: 'tier_early',
      trustSource: 'open_access',
    });
    for (let i = 0; i < 2; i++) {
      await t.mutation(api.testing.tickets.seedTicket, {
        userId,
        eventId,
        orderId,
        status: 'valid',
        tier: 'tier_early',
      });
    }

    await t.action(internal.tickets.actions.sendTicketsAction, {orderId});

    const [sent] = await t.query(api.testing.email.getSentEmails, {
      to: 'buyer@example.com',
    });
    expect(sent?.html).toContain(
      '2 × Early &lt;Bird&gt; ticket · $35.00 total',
    );
  });
});
