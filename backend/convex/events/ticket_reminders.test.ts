import {describe, expect, it, vi} from 'vitest';
import {
  createAutoDrainConvexTest,
  finishAllScheduledFunctions,
  restoreEnv,
  snapshotEnv,
  type ConvexTestInstance,
} from '../setup.testing';
import {api} from '../_generated/api';
import {auditLog} from '../lib/audit_log';
import * as applicationLoaders from '../lib/applications/loaders';
import * as emailDelivery from '../lib/email_delivery_wrapper';
import {upsertMarketingPreference} from '../lib/marketing_emails/preferences';
import {insertSeedApplicationsOnly} from '../testing/applications';
import {insertSeedUsers} from '../testing/users';

const convexTest = createAutoDrainConvexTest();

async function emailedAddresses(t: ConvexTestInstance): Promise<string[]> {
  return await t.run(async (ctx) =>
    (await ctx.db.query('testEmails').collect()).map((email) => email.to),
  );
}

/**
 * Seeds the common send-path setup shared by the rich-body reminder tests: a
 * root admin sender, an organizer community, a recipient user with an approved
 * application (so they qualify as an `approved_no_ticket` recipient), and a
 * published public event. Returns the seeded ids plus an admin-identity handle.
 * Each test supplies its own unique emails/title/date and asserts its own
 * body/persistence behavior.
 */
async function seedApprovedRecipientFixture(
  t: ReturnType<typeof convexTest>,
  opts: {
    adminEmail: string;
    recipientEmail: string;
    eventTitle: string;
    eventDate: string;
    communityEmail?: string;
  },
) {
  const adminId = await t.mutation(api.testing.users.createUserDirectly, {
    name: 'Admin',
    email: opts.adminEmail,
    isRootAdmin: true,
  });
  const organizerId = await t.mutation(api.testing.communities.seedOrganizer, {
    name: 'Community',
    ...(opts.communityEmail !== undefined ? {email: opts.communityEmail} : {}),
  });
  const recipientUserId = await t.mutation(
    api.testing.users.createUserDirectly,
    {name: 'Recipient User', email: opts.recipientEmail},
  );
  const eventId = await t.mutation(api.testing.events.seedEvent, {
    title: opts.eventTitle,
    date: opts.eventDate,
    price: 3000,
    totalTickets: 80,
    status: 'published',
    visibility: 'public',
    organizerId,
  });
  await t.mutation(api.testing.applications.seedApplication, {
    userId: recipientUserId,
    organizerId,
    status: 'approved',
    answers: {},
  });
  const asAdmin = t.withIdentity({subject: adminId});
  return {adminId, organizerId, recipientUserId, eventId, asAdmin};
}

describe('Event Ticket Reminder Audience', () => {
  it('returns all approved community members without completed purchases for selected event', async () => {
    const t = convexTest();

    const adminId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Admin',
      email: 'admin-reminder@test-reminders.com',
      isRootAdmin: true,
    });
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Main Community',
      },
    );
    const otherOrganizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Other Community',
      },
    );

    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Reminder Event',
      date: '2026-06-01T02:00:00.000Z',
      price: 1500,
      totalTickets: 100,
      status: 'published',
      visibility: 'public',
      organizerId,
    });

    const includedUserId = await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Included User',
        email: 'included@example.com',
      },
    );
    const completedUserId = await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Completed User',
        email: 'completed@example.com',
      },
    );
    const wrongOrganizerUserId = await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Wrong Organizer User',
        email: 'wrong-organizer@example.com',
      },
    );
    const pendingUserId = await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Pending User',
        email: 'pending@example.com',
      },
    );

    const missingEmailUserId = await t.mutation(
      api.testing.users.seedEmaillessUser,
      {name: 'No Email User'},
    );

    for (const application of [
      {userId: includedUserId, organizerId, status: 'approved' as const},
      {userId: completedUserId, organizerId, status: 'approved' as const},
      {
        userId: wrongOrganizerUserId,
        organizerId: otherOrganizerId,
        status: 'approved' as const,
      },
      {userId: missingEmailUserId, organizerId, status: 'approved' as const},
      {userId: pendingUserId, organizerId, status: 'pending' as const},
    ]) {
      await t.mutation(api.testing.applications.seedApplication, application);
    }

    await t.mutation(api.testing.orders.seedPayment, {
      userId: completedUserId,
      eventId,
      amount: 1500,
      status: 'completed',
      trustSource: 'open_access',
    });

    const asAdmin = t.withIdentity({subject: adminId});
    const audience = await asAdmin.action(
      api.events.reminders.getTicketReminderAudience,
      {
        eventId,
      },
    );

    expect(audience.segment).toBe('approved_no_ticket');
    expect(audience.recipientCount).toBe(1);
    expect(audience.missingOrganizer).toBe(false);
  });

  it('rejects non-admin users for audience query', async () => {
    const t = convexTest();

    const userId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Regular User',
      email: 'regular-audience-q@test-reminders.com',
    });
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Community',
      },
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Unauthorized Event',
      date: '2026-06-03T02:00:00.000Z',
      price: 1000,
      totalTickets: 20,
      status: 'published',
      visibility: 'public',
      organizerId,
    });

    const asUser = t.withIdentity({subject: userId});
    await expect(
      asUser.action(api.events.reminders.getTicketReminderAudience, {eventId}),
    ).rejects.toThrow('Unauthorized');
  });

  it('rejects non-admin users for send mutation', async () => {
    const t = convexTest();

    const userId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Regular User',
      email: 'regular-send-rem@test-reminders.com',
    });
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Community',
      },
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Unauthorized Send Event',
      date: '2026-06-03T02:00:00.000Z',
      price: 1000,
      totalTickets: 20,
      status: 'published',
      visibility: 'public',
      organizerId,
    });

    const asUser = t.withIdentity({subject: userId});
    await expect(
      asUser.mutation(api.events.reminders.sendTicketPurchaseReminder, {
        eventId,
        subject: 'Reminder subject',
        message: 'Reminder message',
      }),
    ).rejects.toThrow('Unauthorized');
  });

  it('sends reminder and writes audit log entry', async () => {
    const t = convexTest();

    const adminId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Admin',
      email: 'admin-send-audit@test-reminders.com',
      isRootAdmin: true,
    });
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Community',
      },
    );
    const recipientUserId = await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Recipient User',
        email: 'recipient@example.com',
      },
    );

    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Send Reminder Event',
      date: '2026-06-04T02:00:00.000Z',
      price: 3000,
      totalTickets: 80,
      status: 'published',
      visibility: 'public',
      organizerId,
    });

    await t.mutation(api.testing.applications.seedApplication, {
      userId: recipientUserId,
      organizerId,
      status: 'approved',
      answers: {},
    });

    const asAdmin = t.withIdentity({subject: adminId});
    const result = await asAdmin.mutation(
      api.events.reminders.sendTicketPurchaseReminder,
      {
        eventId,
        subject: 'Last call for tickets',
        message: 'You were approved and can now purchase your ticket.',
      },
    );

    expect(result).toEqual({
      segment: 'approved_no_ticket',
      outcome: 'started',
    });
    await finishAllScheduledFunctions(t);

    const entries = await t.run((ctx) => auditLog.list(ctx, organizerId));
    expect(entries).toMatchObject([
      {
        type: 'event.reminder-email.send.approved_no_ticket',
        actorRef: adminId,
        metadata: {
          summary:
            'Emailed a ticket reminder for "Send Reminder Event" to 1 member(s)',
        },
      },
    ]);
  });

  it('sends the reminder with the community Reply-To, falling back to the platform address', async () => {
    const replyEnvKeys = ['EMAIL_REPLY_TO'] as const;
    const env = snapshotEnv(replyEnvKeys);
    process.env['EMAIL_REPLY_TO'] = 'contact@braket.example';
    try {
      const cases = [
        ['tickets@community.example', 'tickets@community.example'],
        [undefined, 'contact@braket.example'],
        ['Community <tickets@community.example>', 'contact@braket.example'],
      ] as const;
      for (const [index, [communityEmail, expected]] of cases.entries()) {
        const t = convexTest();
        const recipientEmail = `reply-reminder-${index}@example.com`;
        const {asAdmin, eventId} = await seedApprovedRecipientFixture(t, {
          adminEmail: `admin-reply-reminder-${index}@test-reminders.com`,
          recipientEmail,
          eventTitle: `Reply Reminder Event ${index}`,
          eventDate: '2026-06-04T02:00:00.000Z',
          communityEmail,
        });

        await asAdmin.mutation(
          api.events.reminders.sendTicketPurchaseReminder,
          {
            eventId,
            subject: 'Last call for tickets',
            message: 'You were approved and can now purchase your ticket.',
          },
        );
        await finishAllScheduledFunctions(t);

        const captured = await t.query(api.testing.email.getSentEmails, {
          to: recipientEmail,
        });
        expect(captured).toHaveLength(1);
        expect(captured[0]?.replyTo).toBe(expected);
      }
    } finally {
      restoreEnv(replyEnvKeys, env);
    }
  });

  it('validates + renders bodyJson, stores it, derives plain text, and sends rich HTML', async () => {
    const t = convexTest();

    const {eventId, asAdmin} = await seedApprovedRecipientFixture(t, {
      adminEmail: 'admin-send-rich@test-reminders.com',
      recipientEmail: 'rich-recipient@example.com',
      eventTitle: 'Rich Reminder Event',
      eventDate: '2026-06-04T02:00:00.000Z',
    });

    const bodyJson = JSON.stringify({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {type: 'text', text: 'Last ', marks: [{type: 'italic'}]},
            {type: 'text', text: 'call'},
          ],
        },
      ],
    });

    await asAdmin.mutation(api.events.reminders.sendTicketPurchaseReminder, {
      eventId,
      subject: 'Last call for tickets',
      message: 'client-supplied-should-be-ignored',
      bodyJson,
    });
    await finishAllScheduledFunctions(t);

    const send = await t.run(async (ctx) =>
      ctx.db
        .query('ticketReminderSends')
        .withIndex('by_event_and_sentAt', (q) => q.eq('eventId', eventId))
        .first(),
    );
    // Stored bodyJson is the SANITIZED document (structurally equal for a
    // clean input; raw client strings are never persisted).
    expect(JSON.parse(send?.bodyJson ?? 'null')).toEqual(JSON.parse(bodyJson));
    expect(send?.message).toContain('Last call');
    expect(send?.message).not.toContain('client-supplied-should-be-ignored');

    const capturedPayloads = await t.query(api.testing.email.getSentEmails, {
      to: 'rich-recipient@example.com',
    });
    const payload = capturedPayloads[0] as {
      html?: string;
      text?: string;
    } | null;
    expect(payload?.html).toContain('<em');
    expect(payload?.text).toContain('Last call');
  });

  it('throws for an image whose storageId is not a confirmed upload', async () => {
    const t = convexTest();

    const {eventId, asAdmin} = await seedApprovedRecipientFixture(t, {
      adminEmail: 'admin-send-unconfirmed@test-reminders.com',
      recipientEmail: 'unconfirmed-recipient@example.com',
      eventTitle: 'Unconfirmed Image Event',
      eventDate: '2026-06-06T02:00:00.000Z',
    });

    // A stored-but-never-confirmed storage id must be rejected.
    const unconfirmed = await t.mutation(api.testing.images.seedImage, {});

    await expect(
      asAdmin.mutation(api.events.reminders.sendTicketPurchaseReminder, {
        eventId,
        subject: 'Forged id',
        message: 'fallback',
        bodyJson: JSON.stringify({
          type: 'doc',
          content: [{type: 'image', attrs: {storageId: unconfirmed, alt: 'x'}}],
        }),
      }),
    ).rejects.toThrow('not a confirmed upload');
  });

  it('renders a confirmed image through the durable /api/images route', async () => {
    const t = convexTest();

    const {adminId, eventId, asAdmin} = await seedApprovedRecipientFixture(t, {
      adminEmail: 'admin-send-confirmed@test-reminders.com',
      recipientEmail: 'confirmed-recipient@example.com',
      eventTitle: 'Confirmed Image Event',
      eventDate: '2026-06-07T02:00:00.000Z',
    });

    const storageId = await t.mutation(api.testing.images.seedImage, {
      uploaderUserId: adminId,
    });

    await asAdmin.mutation(api.events.reminders.sendTicketPurchaseReminder, {
      eventId,
      subject: 'Confirmed image',
      message: 'fallback',
      // Smuggle preview-only / hostile extra attrs alongside the storageId:
      // the validator ignores them for rendering, and persistence must strip
      // them from the stored bodyJson.
      bodyJson: JSON.stringify({
        type: 'doc',
        content: [
          {
            type: 'image',
            attrs: {
              storageId,
              alt: 'flyer',
              src: 'https://signed.example/preview?sig=SECRET',
              onerror: 'alert(1)',
            },
          },
        ],
      }),
    });
    await finishAllScheduledFunctions(t);

    const capturedPayloads = await t.query(api.testing.email.getSentEmails, {
      to: 'confirmed-recipient@example.com',
    });
    const payload = capturedPayloads[0] as {html?: string} | null;
    expect(payload?.html).toContain(
      `/api/images/${encodeURIComponent(storageId)}`,
    );
    expect(payload?.html).not.toContain('signed.example');
    expect(payload?.html).not.toContain('onerror');
    const signedPreviewUrl = await t.run((ctx) =>
      ctx.storage.getUrl(storageId),
    );
    expect(signedPreviewUrl).toBeTruthy();
    expect(payload?.html).not.toContain(signedPreviewUrl as string);

    // Persistence regression: the stored bodyJson is the SANITIZED document —
    // the smuggled signed preview src and onerror attrs must not survive.
    const storedSend = await t.run(async (ctx) =>
      ctx.db
        .query('ticketReminderSends')
        .withIndex('by_event_and_sentAt', (q) => q.eq('eventId', eventId))
        .first(),
    );
    expect(storedSend?.bodyJson).toContain(storageId);
    expect(storedSend?.bodyJson).not.toContain('signed.example');
    expect(storedSend?.bodyJson).not.toContain('onerror');
    expect(storedSend?.bodyJson).not.toContain('"src"');
  });

  it('throws for an image confirmed by a different user (ownership)', async () => {
    const t = convexTest();

    const {eventId, asAdmin} = await seedApprovedRecipientFixture(t, {
      adminEmail: 'admin-send-owned@test-reminders.com',
      recipientEmail: 'owned-recipient@example.com',
      eventTitle: 'Owned Image Event',
      eventDate: '2026-06-08T02:00:00.000Z',
    });

    // A DIFFERENT user confirms the upload; the admin sender does not own it.
    const otherId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Other Uploader',
      email: 'other-uploader@test-reminders.com',
    });
    const storageId = await t.mutation(api.testing.images.seedImage, {
      uploaderUserId: otherId,
    });

    await expect(
      asAdmin.mutation(api.events.reminders.sendTicketPurchaseReminder, {
        eventId,
        subject: 'Not my image',
        message: 'fallback',
        bodyJson: JSON.stringify({
          type: 'doc',
          content: [{type: 'image', attrs: {storageId, alt: 'x'}}],
        }),
      }),
    ).rejects.toThrow('not a confirmed upload');
  });

  it('excludes users who have opted out of marketing emails', async () => {
    const t = convexTest();

    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Opt-Out Community',
      },
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Opt-Out Reminder Event',
      date: '2026-06-10T02:00:00.000Z',
      price: 1500,
      totalTickets: 100,
      status: 'published',
      visibility: 'public',
      organizerId,
    });

    const baselineUserId = await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Baseline User',
        email: 'baseline@example.com',
      },
    );
    const globalOptOutUserId = await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Global Opt-Out User',
        email: 'global-optout@example.com',
      },
    );
    const perOrganizerOptOutUserId = await t.mutation(
      api.testing.users.createUserDirectly,
      {name: 'Per-Organizer Opt-Out User', email: 'per-org-optout@example.com'},
    );
    const addressOptOutUserId = await t.mutation(
      api.testing.users.createUserDirectly,
      {name: 'Address Opt-Out User', email: 'address-optout@example.com'},
    );
    // User whose address pref is opted-in but whose user pref is opted-out.
    // Verifies user-level opt-out still excludes when address pref is positive —
    // i.e., a positive address pref does NOT override a negative user pref.
    const userOptOutWithAddressInUserId = await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'User Opt-Out With Address Opt-In User',
        email: 'user-optout-addr-optin@example.com',
      },
    );

    const applicationUserIds: (typeof baselineUserId)[] = [
      baselineUserId,
      globalOptOutUserId,
      perOrganizerOptOutUserId,
      addressOptOutUserId,
      userOptOutWithAddressInUserId,
    ];

    // Opt out first: approval then adds a positive community preference, so only
    // the global flag can exclude this user.
    await t
      .withIdentity({subject: globalOptOutUserId})
      .mutation(api.marketing.emails.unsubscribeAll, {});
    for (const userId of applicationUserIds) {
      await t.mutation(api.testing.applications.seedApplication, {
        userId,
        organizerId,
        status: 'approved',
      });
    }

    await t.mutation(api.testing.marketing.seedMarketingPreference, {
      userId: perOrganizerOptOutUserId,
      organizerId,
      optedIn: false,
      unsubToken: 'per-org-optout-token',
    });
    await t.mutation(api.testing.marketing.seedAddressMarketingPreference, {
      email: 'address-optout@example.com',
      organizerId,
      optedIn: false,
      unsubToken: 'addr-optout-token',
    });
    // Precedence tie-breaker: address pref is positive, user pref is negative.
    // User pref must still exclude — "address takes precedence" only applies when
    // the address pref is negative (matches broadcasts.ts shouldIncludeUser).
    await t.mutation(api.testing.marketing.seedMarketingPreference, {
      userId: userOptOutWithAddressInUserId,
      organizerId,
      optedIn: false,
      unsubToken: 'user-optout-addr-in-user-token',
    });
    await t.mutation(api.testing.marketing.seedAddressMarketingPreference, {
      email: 'user-optout-addr-optin@example.com',
      organizerId,
      optedIn: true,
      unsubToken: 'user-optout-addr-in-addr-token',
    });

    const adminId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Admin',
      email: 'admin-optout@test-reminders.com',
      isRootAdmin: true,
    });
    await t
      .withIdentity({subject: adminId})
      .mutation(api.events.reminders.sendTicketPurchaseReminder, {
        eventId,
        subject: 'Opt-out test',
        message: 'Only for people who still want these',
      });
    await finishAllScheduledFunctions(t);

    expect(await emailedAddresses(t)).toEqual(['baseline@example.com']);
  });
});

describe('Ticket Reminder Dedup', () => {
  it('blocks duplicate send with identical subject', async () => {
    const t = convexTest();

    const adminId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Admin',
      email: 'admin-dedup@test-reminders.com',
      isRootAdmin: true,
    });
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Dedup Community',
      },
    );
    const recipientUserId = await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Recipient',
        email: 'dedup-recipient@example.com',
      },
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Dedup Event',
      date: '2026-07-01T02:00:00.000Z',
      price: 1500,
      totalTickets: 50,
      status: 'published',
      visibility: 'public',
      organizerId,
    });

    await t.mutation(api.testing.applications.seedApplication, {
      userId: recipientUserId,
      organizerId,
      status: 'approved',
      answers: {},
    });

    const asAdmin = t.withIdentity({subject: adminId});
    const first = await asAdmin.mutation(
      api.events.reminders.sendTicketPurchaseReminder,
      {
        eventId,
        subject: 'Dedup subject',
        message: 'First send',
      },
    );
    expect(first.outcome).toBe('started');

    // The dedup check returns before the rate limiter, so this does not throw
    // even though the first send used up the budget.
    const second = await asAdmin.mutation(
      api.events.reminders.sendTicketPurchaseReminder,
      {
        eventId,
        subject: 'Dedup subject',
        message: 'Second send same subject',
      },
    );
    expect(second.outcome).toBe('duplicate');

    await finishAllScheduledFunctions(t);
    expect(await emailedAddresses(t)).toEqual(['dedup-recipient@example.com']);
  });
});

describe('Ticket Reminder Rate Limiting', () => {
  it('blocks rapid successive sends to the same event', async () => {
    const t = convexTest();

    const adminId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Admin',
      email: 'admin-ratelimit@test-reminders.com',
      isRootAdmin: true,
    });
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Rate Limit Community',
      },
    );
    const recipientUserId = await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Recipient',
        email: 'ratelimit-recipient@example.com',
      },
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Rate Limit Event',
      date: '2026-07-03T02:00:00.000Z',
      price: 1500,
      totalTickets: 50,
      status: 'published',
      visibility: 'public',
      organizerId,
    });

    await t.mutation(api.testing.applications.seedApplication, {
      userId: recipientUserId,
      organizerId,
      status: 'approved',
      answers: {},
    });

    const asAdmin = t.withIdentity({subject: adminId});
    await asAdmin.mutation(api.events.reminders.sendTicketPurchaseReminder, {
      eventId,
      subject: 'Rate limit test',
      message: 'First send',
    });

    // Second send with different subject bypasses dedup but hits rate limiter
    await expect(
      asAdmin.mutation(api.events.reminders.sendTicketPurchaseReminder, {
        eventId,
        subject: 'Rate limit test 2',
        message: 'Second send',
      }),
    ).rejects.toThrow(/RateLimited/);
  });
});

describe('Zero-Recipient Dedup Preservation', () => {
  it('does not burn dedup slot when audience is empty', async () => {
    const t = convexTest();

    const adminId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Admin',
      email: 'admin-zero@test-reminders.com',
      isRootAdmin: true,
    });
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Zero Recipient Community',
      },
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Zero Recipient Event',
      date: '2026-07-05T02:00:00.000Z',
      price: 1500,
      totalTickets: 50,
      status: 'published',
      visibility: 'public',
      organizerId,
    });

    const asAdmin = t.withIdentity({subject: adminId});

    await asAdmin.mutation(api.events.reminders.sendTicketPurchaseReminder, {
      eventId,
      subject: 'Zero test',
      message: 'No recipients yet',
    });
    await finishAllScheduledFunctions(t);
    expect(
      await asAdmin.query(api.events.reminders.getLatestTicketReminder, {
        eventId,
      }),
    ).toMatchObject({status: 'sent', recipientCount: 0});

    // Add a recipient and send the same subject again. Neither the duplicate
    // check nor the 15-minute rate limit may block it.
    const recipientUserId = await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Late Recipient',
        email: 'late-recipient@example.com',
      },
    );
    await t.mutation(api.testing.applications.seedApplication, {
      userId: recipientUserId,
      organizerId,
      status: 'approved',
      answers: {},
    });

    await asAdmin.mutation(api.events.reminders.sendTicketPurchaseReminder, {
      eventId,
      subject: 'Zero test',
      message: 'Now has recipients',
    });
    await finishAllScheduledFunctions(t);
    expect(await emailedAddresses(t)).toEqual(['late-recipient@example.com']);
  });
});

describe('Send History Recording', () => {
  it('records send history in ticketReminderSends', async () => {
    const t = convexTest();

    const adminId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Admin',
      email: 'admin-history@test-reminders.com',
      isRootAdmin: true,
    });
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'History Community',
      },
    );
    const recipientUserId = await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Recipient',
        email: 'history-recipient@example.com',
      },
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'History Event',
      date: '2026-07-06T02:00:00.000Z',
      price: 1500,
      totalTickets: 50,
      status: 'published',
      visibility: 'public',
      organizerId,
    });

    await t.mutation(api.testing.applications.seedApplication, {
      userId: recipientUserId,
      organizerId,
      status: 'approved',
      answers: {},
    });

    const asAdmin = t.withIdentity({subject: adminId});
    await asAdmin.mutation(api.events.reminders.sendTicketPurchaseReminder, {
      eventId,
      subject: 'History subject',
      message: 'History message body',
    });
    await finishAllScheduledFunctions(t);

    const history = await t.run(async (ctx) =>
      ctx.db
        .query('ticketReminderSends')
        .withIndex('by_event_and_sentAt', (q) => q.eq('eventId', eventId))
        .first(),
    );

    expect(history).not.toBeNull();
    expect(history!.adminId).toBe(adminId);
    expect(history!.subject).toBe('History subject');
    expect(history!.message).toBe('History message body');
    expect(history!.recipientCount).toBe(1);
    expect(history!.sentAt).toBeGreaterThan(0);
  });
});

describe('Unsub Token Generation', () => {
  it('creates marketing preference rows during send', async () => {
    const t = convexTest();

    const adminId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Admin',
      email: 'admin-unsub@test-reminders.com',
      isRootAdmin: true,
    });
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {
        name: 'Unsub Community',
      },
    );
    const recipientUserId = await t.mutation(
      api.testing.users.createUserDirectly,
      {
        name: 'Recipient',
        email: 'unsub-recipient@example.com',
      },
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Unsub Event',
      date: '2026-07-07T02:00:00.000Z',
      price: 1500,
      totalTickets: 50,
      status: 'published',
      visibility: 'public',
      organizerId,
    });

    await t.run((ctx) =>
      insertSeedApplicationsOnly(ctx, [
        {
          userId: recipientUserId,
          organizerId,
          status: 'approved',
          answers: {},
        },
      ]),
    );

    // Confirm no marketing preference exists yet
    const prefBefore = await t.run(async (ctx) =>
      ctx.db
        .query('marketingEmailPreferences')
        .withIndex('by_user_and_organizer', (q) =>
          q.eq('userId', recipientUserId).eq('organizerId', organizerId),
        )
        .first(),
    );
    expect(prefBefore).toBeNull();

    const asAdmin = t.withIdentity({subject: adminId});
    await asAdmin.mutation(api.events.reminders.sendTicketPurchaseReminder, {
      eventId,
      subject: 'Unsub test',
      message: 'Check preference creation',
    });
    await finishAllScheduledFunctions(t);

    const prefAfter = await t.run(async (ctx) =>
      ctx.db
        .query('marketingEmailPreferences')
        .withIndex('by_user_and_organizer', (q) =>
          q.eq('userId', recipientUserId).eq('organizerId', organizerId),
        )
        .first(),
    );

    expect(prefAfter).not.toBeNull();
    expect(prefAfter!.unsubToken).toBeUndefined();
    expect(prefAfter!.unsubTokenDigest).toBeTruthy();
    expect(prefAfter!.unsubTokenPrefix).toBeTruthy();
    expect(prefAfter!.optedIn).toBe(true);
  });
});

describe('Ticket Reminder Audience — imported entries excluded', () => {
  it('imported ticket holders never enter the approved-without-ticket segment', async () => {
    const t = convexTest();

    const adminId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Admin',
      email: `admin-imp-reminder-${Date.now()}@test-reminders.com`,
      isRootAdmin: true,
    });
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {name: 'Reminder Community'},
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Reminder Event',
      date: '2026-06-01T02:00:00.000Z',
      price: 1500,
      totalTickets: 100,
      status: 'published',
      visibility: 'public',
      organizerId,
    });

    // One approved member without a ticket → the baseline audience.
    const memberId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Approved Member',
      email: 'member@example.com',
    });
    await t.mutation(api.testing.applications.seedApplication, {
      userId: memberId,
      organizerId,
      status: 'approved',
      answers: {},
    });

    const asAdmin = t.withIdentity({subject: adminId});

    const audienceBefore = await asAdmin.action(
      api.events.reminders.getTicketReminderAudience,
      {eventId},
    );
    expect(audienceBefore.segment).toBe('approved_no_ticket');
    expect(audienceBefore.recipientCount).toBe(1);

    // Import external ticket holders WITH emails (including one whose email
    // matches the approved member — must NOT create a duplicate or linkage).
    await asAdmin.mutation(api.events.imported_tickets.importBatch, {
      eventId,
      batchKey: 'reminder-imp-1',
      dedupMode: 'skip',
      sourceLabel: 'RA',
      rows: [
        {name: 'Ext One', email: 'ext-one@example.com', externalRef: 'R1'},
        {name: 'Ext Two', email: 'ext-two@example.com', externalRef: 'R2'},
        // Same email as the approved member — inert, unlinked.
        {name: 'Ext Member', email: 'member@example.com', externalRef: 'R3'},
      ],
    });

    // The reminder audience count is UNCHANGED — imported entries are inert,
    // unlinked records with no membership, so they cannot match the
    // member-based segment.
    const audienceAfter = await asAdmin.action(
      api.events.reminders.getTicketReminderAudience,
      {eventId},
    );
    expect(audienceAfter.recipientCount).toBe(1);

    // Only the approved member is emailed — none of the imported emails leak
    // into the reminder send.
    await asAdmin.mutation(api.events.reminders.sendTicketPurchaseReminder, {
      eventId,
      subject: 'Imported holders test',
      message: 'Members only',
    });
    await finishAllScheduledFunctions(t);
    expect(await emailedAddresses(t)).toEqual(['member@example.com']);
  });
});

describe('Ticket Reminder Large Audiences', () => {
  async function seedEventWithMembers(t: ConvexTestInstance, count: number) {
    const adminId = await t.mutation(api.testing.users.createUserDirectly, {
      name: 'Admin',
      email: 'admin-large@test-reminders.com',
      isRootAdmin: true,
    });
    const organizerId = await t.mutation(
      api.testing.communities.seedOrganizer,
      {name: 'Large Community'},
    );
    const eventId = await t.mutation(api.testing.events.seedEvent, {
      title: 'Large Event',
      date: '2030-06-01T02:00:00.000Z',
      price: 1500,
      totalTickets: 2000,
      status: 'published',
      visibility: 'public',
      organizerId,
    });
    const memberIds = await t.run(async (ctx) => {
      const userIds = await insertSeedUsers(
        ctx,
        Array.from({length: count}, (_, index) => ({
          name: `Member ${index}`,
          email: `member-${index}@example.com`,
        })),
      );
      await insertSeedApplicationsOnly(
        ctx,
        userIds.map((userId) => ({userId, organizerId, status: 'approved'})),
      );
      return userIds;
    });
    return {
      organizerId,
      eventId,
      memberIds,
      asAdmin: t.withIdentity({subject: adminId}),
    };
  }

  it('emails everyone who qualifies exactly once, matching the preview', async () => {
    const t = convexTest();
    const {organizerId, eventId, memberIds, asAdmin} =
      await seedEventWithMembers(t, 1200);

    await t.run(async (ctx) => {
      // The first 600 opted out, so a cap on candidates would starve the send.
      for (const userId of memberIds.slice(0, 600)) {
        await upsertMarketingPreference(ctx.db, {
          userId,
          organizerId,
          optedIn: false,
        });
      }
      // A second account with member-700's address, on a later page.
      const [sharedInboxUserId] = await insertSeedUsers(ctx, [
        {name: 'Shared Inbox', email: 'Member-700@example.com'},
      ]);
      await insertSeedApplicationsOnly(ctx, [
        {userId: sharedInboxUserId!, organizerId, status: 'approved'},
      ]);
    });

    const audience = await asAdmin.action(
      api.events.reminders.getTicketReminderAudience,
      {eventId},
    );
    expect(audience).toMatchObject({recipientCount: 600, missedCount: 0});

    await asAdmin.mutation(api.events.reminders.sendTicketPurchaseReminder, {
      eventId,
      subject: 'Everyone',
      message: 'Get your ticket',
    });
    // Buys after the admin hits send but before their page goes out.
    await t.mutation(api.testing.orders.seedPayment, {
      userId: memberIds[1199]!,
      eventId,
      amount: 1500,
      status: 'completed',
      trustSource: 'open_access',
    });
    await finishAllScheduledFunctions(t);

    const reminded = await emailedAddresses(t);
    expect(reminded).toHaveLength(599);
    expect(new Set(reminded)).toEqual(
      new Set(
        Array.from(
          {length: 599},
          (_, index) => `member-${index + 600}@example.com`,
        ),
      ),
    );
    expect(
      await asAdmin.query(api.events.reminders.getLatestTicketReminder, {
        eventId,
      }),
    ).toMatchObject({status: 'sent', recipientCount: 599});
  });

  it('skips a failed page, reports who was missed, and retries only them', async () => {
    const t = convexTest();
    const {organizerId, eventId, asAdmin} = await seedEventWithMembers(t, 250);
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const enqueue = emailDelivery.enqueueEmailDelivery;
    const enqueueSpy = vi
      .spyOn(emailDelivery, 'enqueueEmailDelivery')
      .mockImplementation(async (ctx, payload, metadata) => {
        // Members 100-199, the whole of page 2. Failing only one of them would
        // let convex-test commit the others' writes after the rollback.
        if (/^member-1\d\d@/.test(payload.to)) {
          throw new Error('Simulated page failure');
        }
        await enqueue(ctx, payload, metadata);
      });
    await asAdmin.mutation(api.events.reminders.sendTicketPurchaseReminder, {
      eventId,
      subject: 'Partial',
      message: 'Get your ticket',
    });
    await finishAllScheduledFunctions(t);
    enqueueSpy.mockRestore();
    consoleSpy.mockRestore();

    // Page 3 still went out.
    const latest = await asAdmin.query(
      api.events.reminders.getLatestTicketReminder,
      {eventId},
    );
    expect(latest).toMatchObject({status: 'partial', recipientCount: 150});
    expect(await emailedAddresses(t)).toContain('member-249@example.com');
    expect(
      await asAdmin.action(api.events.reminders.getTicketReminderAudience, {
        eventId,
      }),
    ).toMatchObject({recipientCount: 250, missedCount: 100});

    // Long after the 24-hour duplicate check has expired.
    vi.setSystemTime(Date.now() + 3 * 24 * 60 * 60 * 1000);
    await asAdmin.mutation(api.events.reminders.retryTicketPurchaseReminder, {
      sendId: latest!._id,
    });
    await finishAllScheduledFunctions(t);

    expect(
      await asAdmin.query(api.events.reminders.getLatestTicketReminder, {
        eventId,
      }),
    ).toMatchObject({status: 'sent', recipientCount: 250});
    const reminded = await emailedAddresses(t);
    expect(reminded).toHaveLength(250);
    expect(new Set(reminded).size).toBe(250);

    // Each audit entry counts only the people that run emailed.
    const entries = await t.run((ctx) => auditLog.list(ctx, organizerId));
    expect(new Set(entries.map((entry) => entry.metadata?.summary))).toEqual(
      new Set([
        'Emailed a ticket reminder for "Large Event" to 150 member(s). Some were missed because of an error',
        'Emailed a ticket reminder for "Large Event" to 100 member(s)',
      ]),
    );
  });

  it('ends as partial, not stuck sending, when the audience cannot be read', async () => {
    const t = convexTest();
    const {eventId, asAdmin} = await seedEventWithMembers(t, 1);
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const loaderSpy = vi
      .spyOn(applicationLoaders, 'applicationsByOrganizerStatusQuery')
      .mockImplementation(() => {
        throw new Error('Simulated read failure');
      });

    await asAdmin.mutation(api.events.reminders.sendTicketPurchaseReminder, {
      eventId,
      subject: 'Unreadable',
      message: 'Get your ticket',
    });
    await finishAllScheduledFunctions(t);
    loaderSpy.mockRestore();
    consoleSpy.mockRestore();

    expect(
      await asAdmin.query(api.events.reminders.getLatestTicketReminder, {
        eventId,
      }),
    ).toMatchObject({status: 'partial', recipientCount: 0});
  });

  it('keeps people who cannot edit the event from seeing or retrying a send', async () => {
    const t = convexTest();
    const {eventId, memberIds, asAdmin} = await seedEventWithMembers(t, 1);
    await asAdmin.mutation(api.events.reminders.sendTicketPurchaseReminder, {
      eventId,
      subject: 'Admins only',
      message: 'Get your ticket',
    });
    const latest = await asAdmin.query(
      api.events.reminders.getLatestTicketReminder,
      {eventId},
    );

    const asMember = t.withIdentity({subject: memberIds[0]!});
    await expect(
      asMember.query(api.events.reminders.getLatestTicketReminder, {eventId}),
    ).rejects.toThrow('Unauthorized');
    await expect(
      asMember.mutation(api.events.reminders.retryTicketPurchaseReminder, {
        sendId: latest!._id,
      }),
    ).rejects.toThrow('Unauthorized');
  });
});
