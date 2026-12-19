import {describe, expect, it} from 'vitest';
import {
  ALL_TIERS_HIDDEN_WARNING,
  canAudienceBuyEvent,
  countNarrowingTicketTiers,
  NO_TIER_BUYABLE_WARNING,
  purchaseVettingScope,
  ticketTierAccessFor,
  ticketTierVisibilityChoices,
  ticketTierVisibilityContext,
  ticketTierVisibilityMarker,
  ticketTierVisibilityWarnings,
} from './ticket-tier-visibility';

const VETTED = 'signed-in vetted users';

function tier(
  visibility: 'private' | 'public_viewable' | 'public',
  salesStopped = false,
) {
  return {visibility, salesStopped};
}

describe('ticket tier visibility copy', () => {
  it('offers the three choices with follows-the-event first', () => {
    expect(
      ticketTierVisibilityChoices('public').map((choice) => choice.label),
    ).toEqual(['follows the event', 'vetted only', 'vetted only, hidden']);
  });

  it('says who views and buys each choice on a public event, all in effect', () => {
    const choices = ticketTierVisibilityChoices('public');
    expect(choices.map((choice) => choice.audience)).toEqual([
      {view: 'anyone', buy: 'anyone'},
      {view: 'anyone', buy: VETTED},
      {view: VETTED, buy: VETTED},
    ]);
    expect(choices.map((choice) => choice.moot)).toEqual([false, false, false]);
  });

  it('marks vetted only as moot on a publicly viewable event', () => {
    const choices = ticketTierVisibilityChoices('public_viewable');
    expect(choices.map((choice) => choice.audience)).toEqual([
      {view: 'anyone', buy: VETTED},
      {view: 'anyone', buy: VETTED},
      {view: VETTED, buy: VETTED},
    ]);
    expect(choices.map((choice) => choice.moot)).toEqual([false, true, false]);
  });

  it('marks both restrictions as moot on a private event, without hiding them', () => {
    const choices = ticketTierVisibilityChoices('private');
    expect(choices.every((choice) => choice.audience.view === VETTED)).toBe(
      true,
    );
    expect(choices.map((choice) => choice.moot)).toEqual([false, true, true]);
  });

  it('explains what a tier setting can do on each event visibility', () => {
    expect(ticketTierVisibilityContext('private')).toBe(
      'this event is private, so only vetted users see it or buy from it, and a tier setting changes nothing for now. what you pick is saved and starts to apply if you make the event publicly viewable or public under who can buy.',
    );
    expect(ticketTierVisibilityContext('public_viewable')).toBe(
      'this event is publicly viewable: anyone sees it, but only vetted users can buy. "vetted only" adds nothing here; "vetted only, hidden" keeps this tier out of sight for everyone else.',
    );
    expect(ticketTierVisibilityContext('public')).toBe(
      'this event is public: anyone sees it and anyone can buy, guests included.',
    );
    for (const visibility of [
      'private',
      'public_viewable',
      'public',
    ] as const) {
      expect(ticketTierVisibilityContext(visibility)).not.toContain('_');
    }
  });

  it('says a vetted only tier shows locked only where the event lets everyone buy', () => {
    const vettedOnly = (visibility: 'private' | 'public_viewable' | 'public') =>
      ticketTierVisibilityChoices(visibility)[1].description;
    expect(vettedOnly('public')).toBe(
      'everyone who sees the event sees this tier, but only vetted users can buy it. everyone else sees it locked.',
    );
    for (const visibility of ['public_viewable', 'private'] as const) {
      expect(vettedOnly(visibility)).toBe(
        'everyone who sees the event sees this tier, but only vetted users can buy it.',
      );
    }
  });

  it('keeps the other choices worded the same on every event', () => {
    for (const visibility of [
      'private',
      'public_viewable',
      'public',
    ] as const) {
      const [follows, , hidden] = ticketTierVisibilityChoices(visibility);
      expect(follows.description).toBe(
        'no extra limit. whoever can see and buy the event can see and buy this tier.',
      );
      expect(hidden.description).toBe(
        'only vetted users see this tier or buy it. it does not show up for anyone else.',
      );
    }
  });

  it('keeps "publicly viewable" and "private" for the event, never a tier choice', () => {
    for (const visibility of [
      'private',
      'public_viewable',
      'public',
    ] as const) {
      for (const choice of ticketTierVisibilityChoices(visibility)) {
        expect(`${choice.label} ${choice.description}`).not.toMatch(
          /publicly viewable|private/,
        );
      }
    }
  });
});

describe('ticketTierVisibilityMarker', () => {
  it('shows nothing for a tier that follows its event', () => {
    expect(ticketTierVisibilityMarker('public', {})).toBeNull();
    expect(
      ticketTierVisibilityMarker('public', {visibility: 'public'}),
    ).toBeNull();
  });

  it('names an active restriction by its choice label', () => {
    expect(
      ticketTierVisibilityMarker('public', {visibility: 'public_viewable'}),
    ).toEqual({
      text: 'vetted only',
      icon: 'shield-check',
      active: true,
    });
    expect(
      ticketTierVisibilityMarker('public_viewable', {visibility: 'private'}),
    ).toEqual({text: 'vetted only, hidden', icon: 'eye-off', active: true});
  });

  it('keeps a stored restriction visible but flags that it does nothing now', () => {
    expect(
      ticketTierVisibilityMarker('private', {visibility: 'private'}),
    ).toEqual({
      text: 'vetted only, hidden',
      icon: 'eye-off',
      active: false,
    });
    expect(
      ticketTierVisibilityMarker('public_viewable', {
        visibility: 'public_viewable',
      })?.active,
    ).toBe(false);
  });

  it('counts only tiers that narrow the event right now', () => {
    const tiers = [
      {visibility: 'public_viewable' as const},
      {visibility: 'private' as const},
      {},
    ];
    expect(countNarrowingTicketTiers('public', tiers)).toBe(2);
    expect(countNarrowingTicketTiers('public_viewable', tiers)).toBe(1);
    expect(countNarrowingTicketTiers('private', tiers)).toBe(0);
  });
});

describe('ticketTierVisibilityWarnings', () => {
  it('never warns on a private event', () => {
    expect(
      ticketTierVisibilityWarnings('private', [
        tier('private'),
        tier('private'),
      ]),
    ).toEqual([]);
  });

  it('warns when every tier is hidden from people who are not vetted', () => {
    for (const visibility of ['public', 'public_viewable'] as const) {
      expect(
        ticketTierVisibilityWarnings(visibility, [
          tier('private'),
          tier('private', true),
        ]),
      ).toEqual([{id: 'all-hidden', message: ALL_TIERS_HIDDEN_WARNING}]);
    }
  });

  it('warns on a public event when every tier on sale is vetted-only', () => {
    expect(
      ticketTierVisibilityWarnings('public', [
        tier('public_viewable'),
        tier('private'),
      ]),
    ).toEqual([{id: 'none-buyable', message: NO_TIER_BUYABLE_WARNING}]);
  });

  it('counts a stopped open tier as not buyable', () => {
    expect(
      ticketTierVisibilityWarnings('public', [
        tier('public', true),
        tier('public_viewable'),
      ]).map((warning) => warning.id),
    ).toEqual(['none-buyable']);
  });

  it('stays quiet when people who are not vetted can still buy something', () => {
    expect(
      ticketTierVisibilityWarnings('public', [
        tier('public'),
        tier('private'),
        tier('public_viewable'),
      ]),
    ).toEqual([]);
  });

  it('stays quiet on a publicly viewable event with vetted-to-buy tiers', () => {
    expect(
      ticketTierVisibilityWarnings('public_viewable', [
        tier('public_viewable'),
        tier('private'),
      ]),
    ).toEqual([]);
  });

  it('leaves an all-stopped list to the existing sales notes', () => {
    expect(
      ticketTierVisibilityWarnings('public', [
        tier('public_viewable', true),
        tier('public', true),
      ]),
    ).toEqual([]);
  });

  it('suggests the event-level fix in plain words, no underscores', () => {
    expect(NO_TIER_BUYABLE_WARNING).toBe(
      'every tier on sale is "vetted only", so people who are not vetted can see this event but cannot buy a ticket. if that is the plan, make the event publicly viewable, which tells them so up front. otherwise, let at least one tier follow the event.',
    );
    expect(ALL_TIERS_HIDDEN_WARNING).toBe(
      'every tier is "vetted only, hidden", so people who are not vetted find this event with no tickets on it. if only vetted users should see the event at all, make the event private. otherwise, let at least one tier follow the event.',
    );
    expect(`${NO_TIER_BUYABLE_WARNING}${ALL_TIERS_HIDDEN_WARNING}`).not.toMatch(
      /_/,
    );
  });
});

describe('purchaseVettingScope', () => {
  it('is none on a public event when no tier narrows who can buy', () => {
    expect(purchaseVettingScope('public', [tier('public')])).toBe('none');
    expect(purchaseVettingScope('public', [])).toBe('none');
  });

  it('is some when people who are not vetted can still buy a tier', () => {
    expect(
      purchaseVettingScope('public', [tier('public'), tier('public_viewable')]),
    ).toBe('some');
    expect(
      purchaseVettingScope('public', [tier('public'), tier('private')]),
    ).toBe('some');
  });

  it('is all exactly when the tier warnings say they cannot buy', () => {
    const cases = [
      [tier('private'), tier('private', true)],
      [tier('public_viewable'), tier('private')],
      [tier('public', true), tier('public_viewable')],
    ];
    for (const tiers of cases) {
      expect(ticketTierVisibilityWarnings('public', tiers)).not.toEqual([]);
      expect(purchaseVettingScope('public', tiers)).toBe('all');
    }
  });

  it('is all on events that already require vetting to buy', () => {
    for (const visibility of ['public_viewable', 'private'] as const) {
      expect(purchaseVettingScope(visibility, [tier('public')])).toBe('all');
    }
  });
});

describe('ticketTierAccessFor', () => {
  it('shows vetted users every tier, marking only the ones that narrow who can buy', () => {
    expect(ticketTierAccessFor('vetted', 'public', {})).toBe('none');
    expect(
      ticketTierAccessFor('vetted', 'public', {visibility: 'private'}),
    ).toBe('granted');
    expect(
      ticketTierAccessFor('vetted', 'public', {visibility: 'public_viewable'}),
    ).toBe('granted');
    expect(
      ticketTierAccessFor('vetted', 'private', {visibility: 'private'}),
    ).toBe('none');
    // On a publicly viewable event only vetted users buy anyway: no mark.
    expect(
      ticketTierAccessFor('vetted', 'public_viewable', {visibility: 'private'}),
    ).toBe('none');
  });

  it('on a publicly viewable event, draws tiers plainly for people who are not vetted', () => {
    expect(ticketTierAccessFor('unvetted', 'public_viewable', {})).toBe('none');
    expect(
      ticketTierAccessFor('unvetted', 'public_viewable', {
        visibility: 'public_viewable',
      }),
    ).toBe('none');
    expect(
      ticketTierAccessFor('unvetted', 'public_viewable', {
        visibility: 'private',
      }),
    ).toBe('hidden');
  });

  it('says only vetted users and public-event guests can buy at all', () => {
    expect(canAudienceBuyEvent('vetted', 'private')).toBe(true);
    expect(canAudienceBuyEvent('unvetted', 'public')).toBe(true);
    expect(canAudienceBuyEvent('unvetted', 'public_viewable')).toBe(false);
    expect(canAudienceBuyEvent('unvetted', 'private')).toBe(false);
  });

  it('on a public event, hides hidden tiers and locks vetted-only ones', () => {
    expect(
      ticketTierAccessFor('unvetted', 'public', {visibility: 'private'}),
    ).toBe('hidden');
    expect(
      ticketTierAccessFor('unvetted', 'public', {
        visibility: 'public_viewable',
      }),
    ).toBe('locked');
    expect(ticketTierAccessFor('unvetted', 'public', {})).toBe('none');
  });
});
