import {afterEach, describe, expect, it} from 'vitest';
import {
  adminInviteTemplate,
  applicationApprovedTemplate,
  applicationRejectedTemplate,
  eventAnnouncementTemplate,
  eventBroadcastTemplate,
  payoutSentTemplate,
  purchasedTicketTemplate,
  refundConfirmationTemplate,
  resaleAvailableTemplate,
  resaleSoldTemplate,
  ticketPurchaseReminderTemplate,
  vettingDigestTemplate,
  vettingSubmissionTemplate,
} from './templates';

const baseArgs = {
  delivery: {
    clickUrl: 'https://braket.gay/api/marketing/click?token=click-token',
    openPixelUrl: 'https://braket.gay/api/marketing/open?token=open-token',
  },
  event: {
    _id: 'evt_123',
    title: 'Warehouse Communion',
    date: '2026-05-01T20:00:00.000Z',
    location: 'The Vault',
    description: 'A late set under the strobes.',
  },
  organizer: {
    id: 'org_123',
    name: 'Night Shift',
  },
  siteUrl: 'https://braket.gay',
  unsubToken: 'unsubscribe-token',
} as const;

const originalSiteUrl = process.env.SITE_URL;

afterEach(() => {
  if (originalSiteUrl === undefined) {
    delete process.env.SITE_URL;
  } else {
    process.env.SITE_URL = originalSiteUrl;
  }
});

describe('eventAnnouncementTemplate — trust-link attribution', () => {
  it('includes singular attribution for 1 community in HTML and text', () => {
    const {html, text} = eventAnnouncementTemplate({
      ...baseArgs,
      vettedViaCommunityNames: ['Community B'],
    });

    const expectedHtmlFragment =
      'member of Community B, who shares vetting with Night Shift';
    const expectedTextFragment =
      'member of Community B, who shares vetting with Night Shift';

    expect(html).toContain(expectedHtmlFragment);
    expect(text).toContain(expectedTextFragment);
  });

  it('includes plural attribution for 2 communities in HTML and text', () => {
    const {html, text} = eventAnnouncementTemplate({
      ...baseArgs,
      vettedViaCommunityNames: ['Community B', 'Community C'],
    });

    const expectedFragment =
      'member of Community B and Community C, who share vetting with Night Shift';

    expect(html).toContain(expectedFragment);
    expect(text).toContain(expectedFragment);
  });

  it('uses Oxford comma for 3+ communities', () => {
    const {html, text} = eventAnnouncementTemplate({
      ...baseArgs,
      vettedViaCommunityNames: ['Community A', 'Community B', 'Community C'],
    });

    const expectedFragment =
      'member of Community A, Community B, and Community C, who share vetting with Night Shift';

    expect(html).toContain(expectedFragment);
    expect(text).toContain(expectedFragment);
  });

  it('shows no attribution when vettedViaCommunityNames is undefined', () => {
    const {html, text} = eventAnnouncementTemplate({
      ...baseArgs,
    });

    expect(html).not.toContain('who shares vetting');
    expect(html).not.toContain('who share vetting');
    expect(text).not.toContain('who shares vetting');
    expect(text).not.toContain('who share vetting');
  });

  it('shows no attribution when vettedViaCommunityNames is empty array', () => {
    const {html, text} = eventAnnouncementTemplate({
      ...baseArgs,
      vettedViaCommunityNames: [],
    });

    expect(html).not.toContain('who shares vetting');
    expect(html).not.toContain('who share vetting');
    expect(text).not.toContain('who shares vetting');
    expect(text).not.toContain('who share vetting');
  });

  it('unsubscribe link still just says Unsubscribe without community name', () => {
    const {html} = eventAnnouncementTemplate({
      ...baseArgs,
      vettedViaCommunityNames: ['Community B'],
    });

    // The unsubscribe link anchor text should say "Unsubscribe from Night Shift"
    // (the organizer), not "Unsubscribe from Community B"
    expect(html).toContain('Unsubscribe from Night Shift');
    expect(html).not.toContain('Unsubscribe from Community B');
  });
});

describe('eventAnnouncementTemplate', () => {
  it('links manage preferences to the account preference center', () => {
    const {headers, html} = eventAnnouncementTemplate({
      delivery: {
        clickUrl: 'https://braket.gay/api/marketing/click?token=click-token',
        openPixelUrl: 'https://braket.gay/api/marketing/open?token=open-token',
      },
      event: {
        _id: 'evt_123',
        title: 'Warehouse Communion',
        date: '2026-05-01T20:00:00.000Z',
        location: 'The Vault',
        description: 'A late set under the strobes.',
      },
      organizer: {
        id: 'org_123',
        name: 'Night Shift',
      },
      siteUrl: 'https://braket.gay',
      unsubToken: 'unsubscribe-token',
    });

    expect(html).toContain('https://braket.gay/account#email-preferences');
    expect(html).toContain('Fri, May 1, 2026, 1:00 PM PDT');
    expect(html).not.toContain('2026-05-01T20:00:00.000Z');
    expect(headers['List-Unsubscribe']).toContain(
      'https://braket.gay/api/unsubscribe/one-click?token=unsubscribe-token',
    );
    expect(headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(html).not.toMatch(/have an account with us/i);
  });

  it('uses the API site URL for unsubscribe links when it differs from the frontend site', () => {
    const {headers, html, text} = eventAnnouncementTemplate({
      ...baseArgs,
      siteUrl: 'http://127.0.0.1:4200',
      apiSiteUrl: 'http://127.0.0.1:3211',
    });

    expect(html).toContain('http://127.0.0.1:4200/account#email-preferences');
    expect(html).toContain(
      'http://127.0.0.1:3211/api/unsubscribe?token=unsubscribe-token',
    );
    expect(text).toContain(
      'Manage all email preferences: http://127.0.0.1:4200/account#email-preferences',
    );
    expect(text).toContain(
      'Unsubscribe from Night Shift: http://127.0.0.1:3211/api/unsubscribe?token=unsubscribe-token',
    );
    expect(headers['List-Unsubscribe']).toContain(
      'http://127.0.0.1:3211/api/unsubscribe/one-click?token=unsubscribe-token',
    );
  });

  it('uses first-party tracking URLs for the CTA and open pixel', () => {
    const clickUrl = 'https://braket.gay/api/marketing/click?token=click-token';
    const openPixelUrl =
      'https://braket.gay/api/marketing/open?token=open-token';

    const {html} = eventAnnouncementTemplate({
      delivery: {clickUrl, openPixelUrl},
      event: {
        _id: 'evt_123',
        title: 'Warehouse Communion',
        date: '2026-05-01T20:00:00.000Z',
      },
      organizer: {
        id: 'org_123',
        name: 'Night Shift',
      },
      siteUrl: 'https://braket.gay',
      unsubToken: 'unsubscribe-token',
    });

    expect(html).toContain(clickUrl);
    expect(html).toContain(openPixelUrl);
    expect(html).not.toContain('https://braket.gay/events/evt_123');
  });
});

describe('purchasedTicketTemplate', () => {
  it('formats event time in the platform Los Angeles timezone', () => {
    const {html} = purchasedTicketTemplate(
      {
        title: 'Late Night Ticket',
        date: '2026-02-27T07:30:00.000Z',
        location: 'Afterhours',
      },
      'Guest',
      'https://qr.example/ticket.png',
      true,
    );

    expect(html).toContain('Thu, Feb 26, 2026, 11:30 PM PST');
    expect(html).not.toContain('Fri, Feb 27');
    expect(html).not.toContain('2026-02-27T07:30:00.000Z');
  });

  it('renders a next-day overnight end as end time only (no end date)', () => {
    const {html} = purchasedTicketTemplate(
      {
        title: 'Overnight Ticket',
        date: '2026-02-27T06:00:00.000Z', // 10pm Feb 26 event-local
        endDate: '2026-02-27T14:00:00.000Z', // 6am Feb 27 event-local
        location: 'Afterhours',
      },
      'Guest',
      'https://qr.example/ticket.png',
      true,
    );

    const normalized = html.replace(/\s+/g, ' ');
    // Start day + time, then just the end time — the next-day date is omitted.
    expect(normalized).toContain('Thu, Feb 26, 2026, 10:00 PM – 6:00 AM PST');
    expect(normalized).not.toContain('Feb 27, 2026');
  });

  it('renders a multi-day event as a full range with both dates', () => {
    const {html} = purchasedTicketTemplate(
      {
        title: 'Weekender Ticket',
        date: '2026-02-27T06:00:00.000Z', // 10pm Feb 26 event-local
        endDate: '2026-03-01T04:00:00.000Z', // 8pm Feb 28 event-local
        location: 'Afterhours',
      },
      'Guest',
      'https://qr.example/ticket.png',
      true,
    );

    const normalized = html.replace(/\s+/g, ' ');
    // Two calendar days apart -> the end date is shown to disambiguate.
    expect(normalized).toContain('Feb 26, 2026');
    expect(normalized).toContain('Feb 28, 2026');
    expect(normalized).toContain('PST');
  });

  it('ignores an end date that is not after the start', () => {
    const {html} = purchasedTicketTemplate(
      {
        title: 'Invalid Range Ticket',
        date: '2026-02-27T07:30:00.000Z',
        endDate: '2026-02-26T07:30:00.000Z',
        location: 'Afterhours',
      },
      'Guest',
      'https://qr.example/ticket.png',
      true,
    );

    expect(html).toContain('Thu, Feb 26, 2026, 11:30 PM PST');
    expect(html.replace(/\s+/g, ' ')).not.toContain('–');
  });

  it('formats legacy date-only event rows as platform-local dates', () => {
    const {html} = purchasedTicketTemplate(
      {
        title: 'Legacy Date Ticket',
        date: '2026-02-27',
        location: 'Afterhours',
      },
      'Guest',
      'https://qr.example/ticket.png',
      true,
    );

    expect(html).toContain('Fri, Feb 27, 2026, 12:00 AM PST');
    expect(html).not.toContain('Thu, Feb 26');
  });

  it('leaves invalid legacy event dates unparsed instead of shifting them', () => {
    const {html} = purchasedTicketTemplate(
      {
        title: 'Invalid Date Ticket',
        date: 'Dec 15, 2030',
      },
      'Guest',
      'https://qr.example/ticket.png',
      true,
    );

    expect(html).toContain('Dec 15, 2030');
  });

  it('links guest ticket recipients to the register tab on the real login route', () => {
    process.env.SITE_URL = 'https://community.braket.gay';

    const {html} = purchasedTicketTemplate(
      {
        title: 'Warehouse Communion',
        date: '2026-05-01T20:00:00.000Z',
      },
      'Guest',
      'https://qr.example/ticket.png',
      true,
    );

    expect(html).toContain(
      'https://community.braket.gay/login?signup=true&amp;returnUrl=%2Ftickets',
    );
    expect(html).not.toContain('/auth/register');
  });

  it('omits the account creation CTA for authenticated purchasers', () => {
    process.env.SITE_URL = 'https://community.braket.gay';

    const {html} = purchasedTicketTemplate(
      {
        title: 'Warehouse Communion',
        date: '2026-05-01T20:00:00.000Z',
      },
      'Authed Buyer',
      'https://qr.example/ticket.png',
    );

    expect(html).not.toContain('Create Account');
    expect(html).not.toContain('login?signup=true');
  });
});

describe('purchasedTicketTemplate — code of conduct', () => {
  it('includes a code of conduct link when community has CoC and slug', () => {
    process.env.SITE_URL = 'https://community.braket.gay';

    const {html} = purchasedTicketTemplate(
      {title: 'Warehouse Communion', date: '2026-05-01T20:00:00.000Z'},
      'Attendee',
      'https://qr.example/ticket.png',
      false,
      {slug: 'test-community', hasCodeOfConduct: true},
    );

    expect(html).toContain('code of conduct');
    expect(html).toContain('https://community.braket.gay/c/test-community');
  });

  it('omits code of conduct block when community has no CoC', () => {
    process.env.SITE_URL = 'https://community.braket.gay';

    const {html} = purchasedTicketTemplate(
      {title: 'Warehouse Communion', date: '2026-05-01T20:00:00.000Z'},
      'Attendee',
      'https://qr.example/ticket.png',
      false,
      {slug: 'test-community', hasCodeOfConduct: false},
    );

    expect(html).not.toContain('code of conduct');
  });

  it('omits code of conduct block when no community info provided', () => {
    const {html} = purchasedTicketTemplate(
      {title: 'Warehouse Communion', date: '2026-05-01T20:00:00.000Z'},
      'Attendee',
      'https://qr.example/ticket.png',
    );

    expect(html).not.toContain('code of conduct');
  });
});

describe('resaleAvailableTemplate', () => {
  it('formats event time in the platform Los Angeles timezone', () => {
    const {html} = resaleAvailableTemplate(
      {
        title: 'Late Night Resale',
        date: '2026-02-27T07:30:00.000Z',
        location: 'Afterhours',
      },
      'evt_late',
    );

    expect(html).toContain('Thu, Feb 26, 2026, 11:30 PM PST');
    expect(html).not.toContain('Fri, Feb 27');
    expect(html).not.toContain('2026-02-27T07:30:00.000Z');
  });
});

it('shows an ampersand in the event title as typed in the inbox', () => {
  const event = {title: 'Drum & Bass', date: '2026-05-01T20:00:00.000Z'};
  const ticket = purchasedTicketTemplate(
    event,
    'Buyer',
    'https://qr.example/ticket.png',
  );
  const resale = resaleAvailableTemplate(event, 'evt_1');
  const reminder = ticketPurchaseReminderTemplate({
    event: {_id: 'evt_1', ...event},
    organizer: {id: 'org_1', name: 'Night Shift'},
    message: 'Doors at 8',
    siteUrl: 'https://braket.gay',
    unsubToken: 'unsub-token',
    preferenceCenterUrl: 'https://braket.gay/account#email-preferences',
  });

  expect(ticket.subject).toBe('Your ticket for Drum & Bass');
  expect(resale.subject).toBe('Resale ticket available for Drum & Bass');
  for (const {html} of [ticket, resale, reminder]) {
    expect(html).toContain('Drum &amp; Bass');
    expect(html).not.toContain('&amp;amp;');
  }
});

describe('resaleSoldTemplate', () => {
  const event = {
    title: 'Late Night Resale',
    date: '2026-02-27T07:30:00.000Z',
    location: 'Afterhours',
  };
  const FEE_NOTE =
    "This fee is set by the event organizer. It helps cover card processing fees, which aren't refunded.";
  const TIMING = 'Depending on your bank, it can take several days to show up.';

  // Collapse whitespace so assertions can read a row as "label amount".
  function text(html: string): string {
    return html
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  it('shows paid, fee with percentage, and refund rows when a fee was taken', () => {
    process.env.SITE_URL = 'https://braket.gay';

    const {subject, html} = resaleSoldTemplate({
      event,
      sellerName: 'Sam',
      amounts: {
        paidCents: 2500,
        resaleFeeCents: 105,
        resaleFeePct: 4.2,
        refundCents: 2395,
      },
    });
    const body = text(html);

    expect(subject).toBe('Your resale ticket for Late Night Resale sold');
    expect(body).toContain('REFUND BREAKDOWN');
    expect(body).toContain('You paid $25.00');
    expect(body).toContain('Resale fee (4.2%) -$1.05');
    expect(body).toContain('Your refund $23.95');
    expect(body.indexOf('You paid')).toBeLessThan(body.indexOf('Resale fee'));
    expect(body.indexOf('Resale fee')).toBeLessThan(
      body.indexOf('Your refund'),
    );
    expect(body).toContain(FEE_NOTE);
    expect(body).toContain(
      'A refund of $23.95 is on its way back to your original payment method.',
    );
    expect(body).toContain(TIMING);
    expect(body).not.toContain('business days');
    expect(body).toContain('Hey Sam,');
    expect(body).toContain('Thu, Feb 26, 2026, 11:30 PM PST');
    expect(html).toContain('https://braket.gay/tickets');
    expect(body).not.toContain('No refund is owed');
  });

  it('formats a whole-number fee percentage without trailing zeros', () => {
    const {html} = resaleSoldTemplate({
      event,
      amounts: {
        paidCents: 2000,
        resaleFeeCents: 200,
        resaleFeePct: 10,
        refundCents: 1800,
      },
    });

    expect(text(html)).toContain('Resale fee (10%) -$2.00');
  });

  it('rounds the fee percentage to one decimal like the tickets page', () => {
    const {html} = resaleSoldTemplate({
      event,
      amounts: {
        paidCents: 2000,
        resaleFeeCents: 85,
        resaleFeePct: 4.25,
        refundCents: 1915,
      },
    });

    expect(text(html)).toContain('Resale fee (4.3%) -$0.85');
  });

  it('keeps the breakdown but drops refund promises when the fee eats the whole amount', () => {
    const {html} = resaleSoldTemplate({
      event,
      amounts: {
        paidCents: 2500,
        resaleFeeCents: 2500,
        resaleFeePct: 100,
        refundCents: 0,
      },
    });
    const body = text(html);

    expect(body).toContain('You paid $25.00');
    expect(body).toContain('Resale fee (100%) -$25.00');
    expect(body).toContain('Your refund $0.00');
    expect(body).toContain(FEE_NOTE);
    expect(body).toContain(
      "The resale fee covered the full amount you paid, so there's no refund on this one.",
    );
    expect(body).not.toContain('on its way');
    expect(body).not.toContain(TIMING);
    expect(body).not.toContain('No refund is owed');
  });

  it('skips the breakdown and any fee mention when no fee was taken', () => {
    const {html} = resaleSoldTemplate({
      event,
      amounts: {
        paidCents: 2500,
        resaleFeeCents: 0,
        resaleFeePct: 0,
        refundCents: 2500,
      },
    });
    const body = text(html);

    expect(body).toContain(
      'A refund of $25.00 is on its way back to your original payment method.',
    );
    expect(body).toContain(TIMING);
    expect(body).not.toContain('REFUND BREAKDOWN');
    expect(body).not.toContain('You paid');
    expect(body).not.toMatch(/\bfees?\b/i);
  });

  it('uses the no-refund copy with no breakdown when nothing was paid', () => {
    const {subject, html} = resaleSoldTemplate({event, amounts: null});
    const body = text(html);

    expect(subject).toBe('Your resale ticket for Late Night Resale sold');
    expect(body).toContain('No refund is owed');
    expect(body).not.toContain('refund of');
    expect(body).not.toContain('$0.00');
    expect(body).not.toContain('REFUND BREAKDOWN');
    expect(body).not.toContain(FEE_NOTE);
    expect(body).not.toContain(TIMING);
    expect(body).not.toContain('Hey ');
  });

  it('escapes the event title in HTML but keeps the subject plain text', () => {
    const {subject, html} = resaleSoldTemplate({
      event: {...event, title: 'Tom & Jerry <live>'},
      amounts: null,
    });

    expect(subject).toBe('Your resale ticket for Tom & Jerry <live> sold');
    expect(html).toContain('Tom &amp; Jerry &lt;live&gt;');
    expect(html).not.toContain('<live>');
  });
});

describe('ticketPurchaseReminderTemplate', () => {
  it('formats event time in the platform Los Angeles timezone in HTML and text', () => {
    const {html, text} = ticketPurchaseReminderTemplate({
      event: {
        _id: 'evt_late',
        title: 'Late Night Reminder',
        date: '2026-02-27T07:30:00.000Z',
        location: 'Afterhours',
      },
      organizer: {
        id: 'org_late',
        name: 'Night Shift',
      },
      message: 'Tickets are still available.',
      siteUrl: 'https://braket.gay',
      unsubToken: 'reminder-unsub-token',
      preferenceCenterUrl: 'https://braket.gay/account#email-preferences',
    });

    expect(html).toContain('Thu, Feb 26, 2026, 11:30 PM PST');
    expect(text).toContain('Thu, Feb 26, 2026, 11:30 PM PST · Afterhours');
    expect(html).not.toContain('Fri, Feb 27');
    expect(text).not.toContain('Fri, Feb 27');
    expect(html).not.toContain('2026-02-27T07:30:00.000Z');
    expect(text).not.toContain('2026-02-27T07:30:00.000Z');
  });

  it('injects the rich HTML body verbatim and keeps the plain message for the text part', () => {
    const {html, text} = ticketPurchaseReminderTemplate({
      event: {
        _id: 'evt_late',
        title: 'Late Night Reminder',
        date: '2026-02-27T07:30:00.000Z',
        location: 'Afterhours',
      },
      organizer: {id: 'org_late', name: 'Night Shift'},
      message: 'Still available',
      bodyHtml: '<p><strong>Still</strong> available</p>',
      siteUrl: 'https://braket.gay',
      unsubToken: 'reminder-unsub-token',
      preferenceCenterUrl: 'https://braket.gay/account#email-preferences',
    });

    expect(html).toContain('<p><strong>Still</strong> available</p>');
    expect(html).not.toContain('&lt;p&gt;');
    expect(text).toContain('Still available');
  });
});
describe('applicationApprovedTemplate', () => {
  it('links approved applicants to events filtered to their community', () => {
    process.env.SITE_URL = 'https://community.braket.gay';

    const {html} = applicationApprovedTemplate(
      'Applicant',
      'Deep End Collective',
      'deep end',
    );

    expect(html).toContain(
      'https://community.braket.gay/events?community=deep%20end',
    );
  });

  it('falls back to the general events route when no community scope is available', () => {
    process.env.SITE_URL = 'https://community.braket.gay';

    const {html} = applicationApprovedTemplate('Applicant');

    expect(html).toContain('https://community.braket.gay/events');
    expect(html).not.toContain('community=');
  });
});

describe('vettingSubmissionTemplate', () => {
  it('links admins to the community-admin pending queue for the submitted community', () => {
    process.env.SITE_URL = 'https://community.braket.gay';

    const {html} = vettingSubmissionTemplate(
      'Admin',
      'Applicant',
      Date.UTC(2026, 0, 15, 9, 0, 0),
      'Deep End Collective',
      'deep-end',
    );

    expect(html).toContain(
      'https://community.braket.gay/community-admin/pending?community=deep-end',
    );
    expect(html).not.toContain('/admin/applications');
  });

  it('formats submitted time in the platform Los Angeles timezone', () => {
    const {html} = vettingSubmissionTemplate(
      'Admin',
      'Applicant',
      Date.UTC(2026, 4, 12, 0, 30, 0),
      'Deep End Collective',
      'deep-end',
    );

    expect(html).toContain(
      'Applicant</strong> submitted a vetting app at May 11, 5:30 PM.',
    );
    expect(html).not.toContain('May 12, 12:30 AM');
  });
});

describe('vettingDigestTemplate', () => {
  it('links admins to the community-admin pending queue for the digest community', () => {
    process.env.SITE_URL = 'https://community.braket.gay';

    const {html} = vettingDigestTemplate(
      'Admin',
      'Deep End Collective',
      [{name: 'Applicant', submittedAt: Date.UTC(2026, 0, 15, 9, 0, 0)}],
      'deep end',
    );

    expect(html).toContain(
      'https://community.braket.gay/community-admin/pending?community=deep%20end',
    );
    expect(html).not.toContain('/admin/applications');
  });

  it('formats submitted times in the platform Los Angeles timezone', () => {
    const {html} = vettingDigestTemplate(
      'Admin',
      'Deep End Collective',
      [{name: 'Applicant', submittedAt: Date.UTC(2026, 4, 12, 0, 30, 0)}],
      'deep-end',
    );

    expect(html).toContain('May 11, 5:30 PM');
    expect(html).not.toContain('May 12, 12:30 AM');
  });
});

describe('payoutSentTemplate', () => {
  it('keeps payout event links scoped to the paid-out community', () => {
    process.env.SITE_URL = 'https://community.braket.gay';

    const {html} = payoutSentTemplate(
      'Deep End Collective',
      '$123.45',
      'Warehouse Communion',
      'event id',
      'deep end',
    );

    expect(html).toContain(
      'https://community.braket.gay/community-admin/events/event%20id/manage?community=deep%20end',
    );
  });
});

describe('refundConfirmationTemplate', () => {
  const refundEvent = {
    title: 'Warehouse Communion',
    date: '2026-05-01T20:00:00.000Z',
    location: 'The Vault',
  };

  it('renders a complete refund with plural ticket copy, amount, timing, and event identity', () => {
    const {subject, html} = refundConfirmationTemplate({
      event: refundEvent,
      refundedAmountCents: 5000,
      currency: 'USD',
      ticketsRefunded: 2,
      ticketsRemaining: 0,
      validTicketsRemaining: 0,
      isFullRefund: true,
      isOrderFullyRefunded: true,
      isFreeOrder: false,
      supportEmail: 'contact@braket.gay',
    });

    expect(subject).toBe('Your refund for Warehouse Communion');
    expect(html).toContain('Refund confirmed');
    expect(html).not.toContain('(full refund)');
    expect(html).toContain('Your order is now fully refunded.');
    expect(html).toContain('$50.00 USD');
    expect(html).toContain(
      '2 tickets have been cancelled and can no longer be used for entry.',
    );
    expect(html).toContain('within several business days');
    expect(html).toContain('Warehouse Communion');
    expect(html).toContain('The Vault');
    expect(html).toContain('mailto:contact@braket.gay');
  });

  it('names a partial single-ticket refund as one of several tickets', () => {
    const {subject, html} = refundConfirmationTemplate({
      event: refundEvent,
      refundedAmountCents: 2500,
      currency: 'USD',
      ticketsRefunded: 1,
      ticketsRemaining: 1,
      validTicketsRemaining: 1,
      isFullRefund: false,
      isOrderFullyRefunded: false,
      isFreeOrder: false,
    });

    expect(subject).toBe('Your partial refund for Warehouse Communion');
    expect(html).not.toContain('(partial refund)');
    expect(html).toContain('Your other ticket is still valid.');
    expect(html).not.toContain('The rest of your order is unchanged.');
    expect(html).toContain('$25.00 USD');
    expect(html).toContain(
      '1 of your tickets has been cancelled and can no longer be used for entry.',
    );
    expect(html).not.toContain('Your ticket has been cancelled');
    expect(html).toContain('reply to this email');
  });

  it('frames free-order cancellations without any refund vocabulary', () => {
    const {subject, html} = refundConfirmationTemplate({
      event: refundEvent,
      refundedAmountCents: 0,
      currency: 'USD',
      ticketsRefunded: 1,
      ticketsRemaining: 0,
      validTicketsRemaining: 0,
      isFullRefund: true,
      isOrderFullyRefunded: false,
      isFreeOrder: true,
    });

    expect(subject).toBe('Your ticket for Warehouse Communion was cancelled');
    expect(html).toContain('Ticket cancelled');
    expect(html).toContain('It was a free ticket');
    expect(html).toContain('no charge to send back');
    expect(html).not.toMatch(/refund/i);
    expect(html).not.toContain('within several business days');
    expect(html).not.toContain('back to your original payment method');
  });

  it('pluralizes free-order cancellations and notes surviving tickets on partial cancels', () => {
    const {subject, html} = refundConfirmationTemplate({
      event: refundEvent,
      refundedAmountCents: 0,
      currency: 'USD',
      ticketsRefunded: 2,
      ticketsRemaining: 3,
      validTicketsRemaining: 3,
      isFullRefund: false,
      isOrderFullyRefunded: false,
      isFreeOrder: true,
    });

    expect(subject).toBe(
      '2 of your tickets for Warehouse Communion were cancelled',
    );
    expect(html).toContain('2 tickets cancelled');
    expect(html).toContain(
      '2 of your tickets have been cancelled and can no longer be used for entry.',
    );
    expect(html).toContain('They were free tickets');
    expect(html).toContain('Your other 3 tickets are still valid.');
    expect(html).not.toMatch(/refund/i);
  });

  it('frames a zero-dollar paid-order cancellation as a cancellation, never a free ticket', () => {
    const {subject, html} = refundConfirmationTemplate({
      event: refundEvent,
      refundedAmountCents: 0,
      currency: 'USD',
      ticketsRefunded: 1,
      ticketsRemaining: 0,
      validTicketsRemaining: 0,
      isFullRefund: true,
      isOrderFullyRefunded: true,
      isFreeOrder: false,
    });

    expect(subject).toBe('Your ticket for Warehouse Communion was cancelled');
    expect(html).toContain('Ticket cancelled');
    expect(html).not.toContain('Refund confirmed');
    expect(html).not.toContain('free ticket');
    expect(html).toContain('didn’t send any additional money back');
    expect(html).not.toContain('confirmed in its own email');
    expect(html).not.toContain('within several business days');
  });

  it('never claims a full refund when no tickets remain but money is short', () => {
    // A resale seller: their other ticket sold (kept resale fee), and this
    // refund cancels the last one. No tickets left, money not all back.
    const {subject, html} = refundConfirmationTemplate({
      event: refundEvent,
      refundedAmountCents: 2500,
      currency: 'USD',
      ticketsRefunded: 1,
      ticketsRemaining: 0,
      validTicketsRemaining: 0,
      isFullRefund: true,
      isOrderFullyRefunded: false,
      isFreeOrder: false,
    });

    expect(subject).toBe('Your refund for Warehouse Communion');
    expect(html).toContain('$25.00 USD');
    expect(html).toContain(
      'Your ticket has been cancelled and can no longer be used for entry.',
    );
    expect(html).not.toContain('fully refunded');
    expect(html).not.toContain('The rest of your order is unchanged.');
    expect(html).not.toContain('still valid');
  });

  it('names the count in a partial cancellation subject and heading', () => {
    const {subject, html} = refundConfirmationTemplate({
      event: refundEvent,
      refundedAmountCents: 0,
      currency: 'USD',
      ticketsRefunded: 1,
      ticketsRemaining: 2,
      validTicketsRemaining: 2,
      isFullRefund: false,
      isOrderFullyRefunded: false,
      isFreeOrder: true,
    });

    expect(subject).toBe(
      '1 of your tickets for Warehouse Communion was cancelled',
    );
    expect(html).toContain('1 ticket cancelled');
    expect(html).toContain('Your other 2 tickets are still valid.');
  });

  it('never calls a checked-in ticket still valid', () => {
    const onlyUsedLeft = refundConfirmationTemplate({
      event: refundEvent,
      refundedAmountCents: 5000,
      currency: 'USD',
      ticketsRefunded: 2,
      ticketsRemaining: 1,
      validTicketsRemaining: 0,
      isFullRefund: false,
      isOrderFullyRefunded: false,
      isFreeOrder: false,
    });
    expect(onlyUsedLeft.html).toContain(
      '2 of your tickets have been cancelled',
    );
    expect(onlyUsedLeft.html).not.toContain('still valid');
    expect(onlyUsedLeft.html).toContain('The rest of your order is unchanged.');

    const mixedLeft = refundConfirmationTemplate({
      event: refundEvent,
      refundedAmountCents: 2500,
      currency: 'USD',
      ticketsRefunded: 1,
      ticketsRemaining: 2,
      validTicketsRemaining: 1,
      isFullRefund: false,
      isOrderFullyRefunded: false,
      isFreeOrder: false,
    });
    expect(mixedLeft.html).toContain('1 ticket on your order is still valid.');
    expect(mixedLeft.html).not.toContain('Your other');
  });

  it('describes money-only refunds when no tickets were cancelled', () => {
    const {html} = refundConfirmationTemplate({
      event: refundEvent,
      refundedAmountCents: 1000,
      currency: 'USD',
      ticketsRefunded: 0,
      ticketsRemaining: 2,
      validTicketsRemaining: 2,
      isFullRefund: false,
      isOrderFullyRefunded: false,
      isFreeOrder: false,
    });

    expect(html).toContain('No tickets were cancelled for this refund');
    expect(html).toContain('The rest of your order is unchanged.');
    expect(html).not.toContain('still valid');
    expect(html).toContain('$10.00 USD');
  });

  it('keeps subjects as plain text while escaping the title in HTML', () => {
    const {subject, html} = refundConfirmationTemplate({
      event: {
        title: 'Drum & Bass <Night>',
        date: '2026-05-01T20:00:00.000Z',
      },
      refundedAmountCents: 2500,
      currency: 'USD',
      ticketsRefunded: 1,
      ticketsRemaining: 0,
      validTicketsRemaining: 0,
      isFullRefund: true,
      isOrderFullyRefunded: true,
      isFreeOrder: false,
    });

    expect(subject).toBe('Your refund for Drum & Bass <Night>');
    expect(html).toContain('Drum &amp; Bass &lt;Night&gt;');
    expect(html).not.toContain('Drum & Bass <Night>');
  });

  it('escapes user-controlled event fields', () => {
    const {html} = refundConfirmationTemplate({
      event: {
        title: '<script>alert(1)</script>',
        date: '2026-05-01T20:00:00.000Z',
        location: '<img src=x>',
      },
      refundedAmountCents: 2500,
      currency: 'USD',
      ticketsRefunded: 1,
      ticketsRemaining: 1,
      validTicketsRemaining: 1,
      isFullRefund: false,
      isOrderFullyRefunded: false,
      isFreeOrder: false,
    });

    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('<img src=x>');
  });
});

describe('eventBroadcastTemplate', () => {
  it('includes unsubscribe links, a preference link, and RFC 8058 headers', () => {
    const {html, text, headers} = eventBroadcastTemplate({
      event: {
        _id: 'evt_456',
        title: 'Basement Assembly',
        date: '2026-06-20T21:00:00.000Z',
        location: 'Sublevel',
      },
      organizer: {
        id: 'org_456',
        name: 'Night Signal',
      },
      message: 'Set times moved up by 30 minutes.',
      siteUrl: 'https://braket.gay',
      unsubToken: 'broadcast-unsub-token',
      preferenceCenterUrl: 'https://braket.gay/account#email-preferences',
    });

    expect(html).toContain(
      'https://braket.gay/api/unsubscribe?token=broadcast-unsub-token',
    );
    expect(html).toContain('https://braket.gay/account#email-preferences');
    expect(html).toContain('Sat, Jun 20, 2026, 2:00 PM PDT');
    expect(text).toContain('Sat, Jun 20, 2026, 2:00 PM PDT · Sublevel');
    expect(html).not.toContain('2026-06-20T21:00:00.000Z');
    expect(text).not.toContain('2026-06-20T21:00:00.000Z');
    expect(text).toContain(
      'Unsubscribe from future emails from Night Signal: https://braket.gay/api/unsubscribe?token=broadcast-unsub-token',
    );
    expect(text).toContain(
      'Manage email preferences: https://braket.gay/account#email-preferences',
    );
    expect(headers['List-Unsubscribe']).toContain(
      'https://braket.gay/api/unsubscribe/one-click?token=broadcast-unsub-token',
    );
    expect(headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(html).not.toMatch(/have an account with us/i);
  });

  it('uses the API site URL for unsubscribe links when it differs from the frontend site', () => {
    const {html, text, headers} = eventBroadcastTemplate({
      event: {
        _id: 'evt_456',
        title: 'Basement Assembly',
        date: '2026-06-20T21:00:00.000Z',
        location: 'Sublevel',
      },
      organizer: {
        id: 'org_456',
        name: 'Night Signal',
      },
      message: 'Set times moved up by 30 minutes.',
      siteUrl: 'http://127.0.0.1:4200',
      apiSiteUrl: 'http://127.0.0.1:3211',
      unsubToken: 'broadcast-unsub-token',
      preferenceCenterUrl: 'http://127.0.0.1:4200/account#email-preferences',
    });

    expect(html).toContain(
      'http://127.0.0.1:3211/api/unsubscribe?token=broadcast-unsub-token',
    );
    expect(html).toContain('http://127.0.0.1:4200/account#email-preferences');
    expect(text).toContain(
      'Unsubscribe from future emails from Night Signal: http://127.0.0.1:3211/api/unsubscribe?token=broadcast-unsub-token',
    );
    expect(text).toContain(
      'Manage email preferences: http://127.0.0.1:4200/account#email-preferences',
    );
    expect(headers['List-Unsubscribe']).toContain(
      'http://127.0.0.1:3211/api/unsubscribe/one-click?token=broadcast-unsub-token',
    );
  });

  it('injects the rich HTML body verbatim and keeps the plain message for the text part', () => {
    const {html, text} = eventBroadcastTemplate({
      event: {
        _id: 'evt_456',
        title: 'Basement Assembly',
        date: '2026-06-20T21:00:00.000Z',
        location: 'Sublevel',
      },
      organizer: {id: 'org_456', name: 'Night Signal'},
      message: 'Heading\n\nbody line',
      bodyHtml: '<h2 style="color: #FAFAFA;">Heading</h2><p>body line</p>',
      siteUrl: 'https://braket.gay',
      unsubToken: 'broadcast-unsub-token',
      preferenceCenterUrl: 'https://braket.gay/account#email-preferences',
    });

    // Rich fragment injected as-is (block-level elements survive, unescaped).
    expect(html).toContain('<h2 style="color: #FAFAFA;">Heading</h2>');
    expect(html).toContain('<p>body line</p>');
    expect(html).not.toContain('&lt;h2');
    // Plain-text part still uses the extracted message.
    expect(text).toContain('Heading');
    expect(text).toContain('body line');
  });

  it('escapes the plain message (no rich body) so HTML cannot be injected', () => {
    const {html} = eventBroadcastTemplate({
      event: {
        _id: 'evt_456',
        title: 'Basement Assembly',
        date: '2026-06-20T21:00:00.000Z',
      },
      organizer: {id: 'org_456', name: 'Night Signal'},
      message: '<script>alert(1)</script>',
      siteUrl: 'https://braket.gay',
      unsubToken: 'broadcast-unsub-token',
      preferenceCenterUrl: 'https://braket.gay/account#email-preferences',
    });

    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
  });
});

describe('display names in email HTML', () => {
  // Names are stored as typed (sanitizeName does not strip markup), so each
  // template's escaping is the only thing keeping a name from becoming HTML.
  const PAYLOAD =
    '<img src=x onerror=alert(1)><<b>script>alert(1)</script>"><svg onload=alert(1)>';
  const ESCAPED =
    '&lt;img src=x onerror=alert(1)&gt;&lt;&lt;b&gt;script&gt;alert(1)&lt;/script&gt;&quot;&gt;&lt;svg onload=alert(1)&gt;';
  const event = {title: 'Show', date: '2026-05-01T20:00:00.000Z'};
  const at = Date.UTC(2026, 0, 15, 9, 0, 0);

  it.each<[string, (name: string) => string]>([
    [
      'purchasedTicketTemplate buyer',
      (n) => purchasedTicketTemplate(event, n, 'https://qr.example/t.png').html,
    ],
    [
      'applicationApprovedTemplate user',
      (n) => applicationApprovedTemplate(n).html,
    ],
    [
      'applicationRejectedTemplate user',
      (n) => applicationRejectedTemplate(n).html,
    ],
    [
      'vettingSubmissionTemplate admin',
      (n) => vettingSubmissionTemplate(n, 'Applicant', at, 'Club', 'club').html,
    ],
    [
      'vettingSubmissionTemplate applicant',
      (n) => vettingSubmissionTemplate('Admin', n, at, 'Club', 'club').html,
    ],
    [
      'vettingDigestTemplate admin',
      (n) =>
        vettingDigestTemplate(n, 'Club', [{name: 'A', submittedAt: at}], 'club')
          .html,
    ],
    [
      'vettingDigestTemplate applicant',
      (n) =>
        vettingDigestTemplate(
          'Admin',
          'Club',
          [{name: n, submittedAt: at}],
          'club',
        ).html,
    ],
    [
      'adminInviteTemplate inviter',
      (n) => adminInviteTemplate('Club', 'https://braket.gay/redeem', n).html,
    ],
    [
      'payoutSentTemplate organizer',
      (n) => payoutSentTemplate(n, '$10.00', 'Show', 'evt_1', 'club').html,
    ],
    [
      'resaleSoldTemplate seller',
      (n) => resaleSoldTemplate({event, sellerName: n, amounts: null}).html,
    ],
  ])('escapes markup in the %s name', (_label, render) => {
    process.env.SITE_URL = 'https://braket.gay';

    const html = render(PAYLOAD);

    expect(html).toContain(ESCAPED);
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<b>script');
    expect(html).not.toContain('</script>');
    expect(html).not.toContain('<svg onload');
  });
});

describe('wrapEmail — brand logo', () => {
  it('uses the accent-colored mark so it survives Gmail dark-mode inversion', () => {
    process.env.SITE_URL = 'https://braket.gay';

    const {html} = applicationApprovedTemplate('Alex');

    // The white mark vanishes on Gmail's inverted-light background; the accent
    // mark keeps contrast on both. Guard against silent reversion.
    expect(html).toContain('https://braket.gay/braket_purple.png');
    expect(html).not.toContain('braket_white.png');
  });
});
