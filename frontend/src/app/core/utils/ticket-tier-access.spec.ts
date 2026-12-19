import {describe, expect, it} from 'vitest';
import {getTicketTierVettedAccess} from './ticket-tier-access';

describe('getTicketTierVettedAccess', () => {
  const locked = new Set(['members']);

  it('locks a tier the server says the viewer cannot buy', () => {
    expect(
      getTicketTierVettedAccess(
        'public',
        {id: 'members', visibility: 'public_viewable'},
        locked,
      ),
    ).toBe('locked');
  });

  it('marks a narrowing tier the viewer can buy as granted', () => {
    expect(
      getTicketTierVettedAccess(
        'public',
        {id: 'members', visibility: 'public_viewable'},
        new Set(),
      ),
    ).toBe('granted');
    expect(
      getTicketTierVettedAccess(
        'public_viewable',
        {id: 'secret', visibility: 'private'},
        new Set(),
      ),
    ).toBe('granted');
  });

  it('leaves a tier that follows its event unmarked', () => {
    expect(getTicketTierVettedAccess('public', {id: 'open'}, new Set())).toBe(
      'none',
    );
  });

  it('does not mark tiers on a private event, where every tier is the same', () => {
    expect(
      getTicketTierVettedAccess(
        'private',
        {id: 'secret', visibility: 'private'},
        new Set(),
      ),
    ).toBe('none');
  });
});
