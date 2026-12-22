import {getContactDialogDescription} from './event-details-copy';

describe('getContactDialogDescription', () => {
  it('describes the email-only contact flow without awkward mail app copy', () => {
    expect(
      getContactDialogDescription({
        email: 'hello@voidcollective.test',
      }),
    ).toMatch(/email draft/i);
  });

  it('describes the available community contact methods', () => {
    expect(
      getContactDialogDescription({
        email: 'hello@voidcollective.test',
        contactInfo: 'DM us @void.collective',
      }),
    ).toMatch(/choose email/i);

    expect(
      getContactDialogDescription({
        contactInfo: 'DM us @void.collective',
      }),
    ).toMatch(/^use the community/i);

    expect(getContactDialogDescription({})).toMatch(/not shared/i);
  });
});
