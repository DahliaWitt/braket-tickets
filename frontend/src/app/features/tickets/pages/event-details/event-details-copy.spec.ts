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
  it('says why only vetted-only tickets are left, in lowercase brand voice', () => {
    expect(getVettedOnlyMessage('all-locked')).toBe(
      'tickets for this event are for vetted community members',
    );
    expect(getVettedOnlyMessage('sold-out')).toBe(
      'open tickets are sold out — the ones left are for vetted community members',
    );
    expect(getVettedOnlyMessage('sales-ended')).toBe(
      'open ticket sales have ended — the ones left are for vetted community members',
    );
    expect(getVettedOnlyMessage('gone')).toBe(
      'open tickets are gone — the ones left are for vetted community members',
    );
  });
});
