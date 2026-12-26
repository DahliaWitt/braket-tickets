import {describe, expect, it} from 'vitest';
import {
  buildTicketReminderDedupKey,
  normalizeTicketReminderContent,
} from './_impl/reminder_content';
import {toEventDetail, toEventWithPosterUrl} from '../lib/events/read_models';
import {
  toEventUpdatePatch,
  validateCreateEventInput,
  validateUpdateEventInput,
} from '../lib/events/writes';
import {fixedPriceTiers} from '../testing/tier_fixtures';

describe('events model helpers', () => {
  it('builds event detail without soldCount', () => {
    const result = toEventDetail(
      {
        _id: 'event_1' as never,
        _creationTime: 1,
        title: 'Event',
        date: '2030-01-01',
        price: 2000,
        totalTickets: 100,
        status: 'published',
        visibility: 'public',
        organizerId: 'org_1' as never,
      },
      {
        posterUrl: 'https://example.com/poster.png',
        organizer: {
          _id: 'org_1' as never,
          _creationTime: 0,
          name: 'Org',
          isPublicDirectory: true,
          stripeConnectedAccountId: 'acct_123',
          stripeOnboardingStatus: 'complete',
          stripeChargesEnabled: true,
          stripePayoutsEnabled: true,
        },
        organizerLogoUrl: 'https://example.com/org.png',
        guestCount: 7,
      },
    );

    expect(result).toMatchObject({
      _id: 'event_1',
      title: 'Event',
      visibility: 'public',
      posterUrl: 'https://example.com/poster.png',
      organizer: {
        _id: 'org_1',
        name: 'Org',
        logoUrl: 'https://example.com/org.png',
      },
      guestCount: 7,
      organizerPaymentReady: true,
      isPlatformOrganizer: false,
    });
  });

  it('builds event update patches from explicit organizer changes', () => {
    expect(
      toEventUpdatePatch(
        {
          title: 'Updated',
          organizerId: 'org_2' as never,
          ticketSalesStatus: 'paused',
        },
        undefined,
      ),
    ).toEqual({
      title: 'Updated',
      organizerId: 'org_2',
      ticketSalesStatus: 'paused',
    });
  });

  it('writes ticket tiers into the update patch only when they changed', () => {
    const ticketTiers = [
      {
        id: 'tier_a',
        name: 'General',
        pricing: {kind: 'fixed' as const, priceCents: 1000},
      },
    ];
    const args = {
      ticketTiers: [
        {id: 'tier_a', name: 'General', pricing: ticketTiers[0].pricing},
      ],
    };

    expect(toEventUpdatePatch(args, ticketTiers)).toEqual({ticketTiers});
    expect(toEventUpdatePatch(args, undefined)).toEqual({});
  });

  it('only projects sold counts when canonical availability is supplied', () => {
    const event = {
      _id: 'event_1' as never,
      _creationTime: 1,
      title: 'Event',
      date: '2030-01-01',
      price: 2000,
      totalTickets: 100,
      status: 'published' as const,
      visibility: 'public' as const,
      organizerId: 'org_1' as never,
      poster: 'poster_1',
    };
    const posterUrlMap = new Map([
      ['poster_1', 'https://example.com/poster.png'],
    ]);

    expect(toEventWithPosterUrl(event, posterUrlMap)).not.toHaveProperty(
      'soldCount',
    );

    expect(
      toEventWithPosterUrl(event, posterUrlMap, {
        soldCount: 4,
        isSoldOut: true,
      }),
    ).toMatchObject({
      soldCount: 4,
      isSoldOut: true,
      posterUrl: 'https://example.com/poster.png',
    });
  });

  it('builds a stable ticket reminder dedup key from trimmed subject text', () => {
    expect(
      buildTicketReminderDedupKey({
        userId: 'user_1' as never,
        eventId: 'event_1' as never,
        subject: '  Reminder subject  ',
      }),
    ).toBe('reminder:user_1:event_1:Reminder subject');
  });

  it('normalizes and validates reminder subject and message content', () => {
    expect(
      normalizeTicketReminderContent({
        subject: '  Reminder  ',
        message: '  Buy your ticket  ',
      }),
    ).toEqual({
      subject: 'Reminder',
      message: 'Buy your ticket',
    });
  });

  const validCreateEventBase = {
    title: 'My Event',
    date: '2030-12-15T20:00:00.000Z',
    ticketTiers: fixedPriceTiers(1000),
    totalTickets: 50,
    status: 'draft' as const,
    organizerId: 'org_1' as never,
    visibility: 'private' as const,
  };

  describe('validateCreateEventInput title', () => {
    it('rejects a whitespace-only title', () => {
      expect(() =>
        validateCreateEventInput({...validCreateEventBase, title: '   '}),
      ).toThrow('Title cannot be blank');
    });
  });

  describe('validateCreateEventInput date format', () => {
    it('rejects date-only strings (YYYY-MM-DD)', () => {
      expect(() =>
        validateCreateEventInput({...validCreateEventBase, date: '2026-01-15'}),
      ).toThrow(/date/i);
    });
  });

  describe('validateUpdateEventInput whitespace title', () => {
    it('rejects a whitespace-only title', () => {
      expect(() => validateUpdateEventInput({title: '   '})).toThrow(
        'Title cannot be blank',
      );
    });
  });
});
