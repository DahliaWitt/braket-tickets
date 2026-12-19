import {
  getContactDialogDescription,
  getVettedOnlyMessage,
} from './event-details-copy';

describe('getContactDialogDescription', () => {
  it('describes the email-only contact flow without awkward mail app copy', () => {
    expect(
      getContactDialogDescription({
        email: 'hello@voidcollective.test',
      }),
    ).toBe(
      'Open an email draft, or copy the address and write from wherever works for you.',
    );
  });

  it('describes the available community contact methods', () => {
    expect(
      getContactDialogDescription({
        email: 'hello@voidcollective.test',
        contactInfo: 'DM us @void.collective',
      }),
    ).toBe(
      "Choose email or use the community's preferred contact instructions.",
    );

    expect(
      getContactDialogDescription({
        contactInfo: 'DM us @void.collective',
      }),
    ).toBe("Use the community's preferred contact instructions below.");

    expect(getContactDialogDescription({})).toBe(
      'This community has not shared a direct contact method yet.',
    );
  });
});

describe('getVettedOnlyMessage', () => {
  it('says why only vetted-only rates are left, in lowercase brand voice', () => {
    expect(getVettedOnlyMessage('all-locked')).toBe(
      'the rates for this event are for vetted community members',
    );
    expect(getVettedOnlyMessage('sold-out')).toBe(
      'the other rates are sold out; the ones left are for vetted community members',
    );
    expect(getVettedOnlyMessage('sales-ended')).toBe(
      'the other rates are no longer on sale; the ones left are for vetted community members',
    );
    expect(getVettedOnlyMessage('gone')).toBe(
      'the other rates are sold out or no longer on sale; the ones left are for vetted community members',
    );
  });

  it('names a single rate as "the {Name} rate"', () => {
    expect(
      getVettedOnlyMessage('all-locked', {
        goneRateNames: [],
        lockedRateNames: ['Members'],
      }),
    ).toBe('the Members rate is for vetted community members');
    expect(
      getVettedOnlyMessage('sold-out', {
        goneRateNames: ['Open'],
        lockedRateNames: ['Members'],
      }),
    ).toBe(
      'the Open rate is sold out; the Members rate is still on sale for vetted community members',
    );
    expect(
      getVettedOnlyMessage('sales-ended', {
        goneRateNames: ['Open', 'Door'],
        lockedRateNames: ['Members'],
      }),
    ).toBe(
      'the other rates are no longer on sale; the Members rate is still on sale for vetted community members',
    );
  });

  it('never calls unrestricted tiers "open tickets"', () => {
    for (const reason of [
      'all-locked',
      'sold-out',
      'sales-ended',
      'gone',
    ] as const) {
      expect(getVettedOnlyMessage(reason)).not.toMatch(/open tickets?/i);
      expect(getVettedOnlyMessage(reason)).toBe(
        getVettedOnlyMessage(reason).toLowerCase(),
      );
    }
  });
});
