import {describe, expect, it} from 'vitest';
import {
  ALL_TIERS_HIDDEN_WARNING,
  countNarrowingTicketTiers,
  NO_TIER_BUYABLE_WARNING,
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
    ).toEqual(['follows the event', 'publicly viewable', 'private']);
  });

  it('says who views and buys each choice on a public event, all in effect', () => {
    const choices = ticketTierVisibilityChoices('public');
    expect(choices.map((choice) => choice.audience)).toEqual([
      {view: 'anyone', buy: 'anyone'},
      {view: 'anyone', buy: VETTED},
      {view: VETTED, buy: VETTED},
    ]);
    expect(choices.map((choice) => choice.inactiveNote)).toEqual([
      null,
      null,
      null,
    ]);
  });

  it('marks publicly viewable as no effect on a publicly viewable event', () => {
    const choices = ticketTierVisibilityChoices('public_viewable');
    expect(choices.map((choice) => choice.audience)).toEqual([
      {view: 'anyone', buy: VETTED},
      {view: 'anyone', buy: VETTED},
      {view: VETTED, buy: VETTED},
    ]);
    expect(choices.map((choice) => choice.inactiveNote)).toEqual([
      null,
      'no effect: the event is already publicly viewable.',
      null,
    ]);
  });

  it('marks both restrictions as no effect on a private event, without hiding them', () => {
    const choices = ticketTierVisibilityChoices('private');
    expect(choices.every((choice) => choice.audience.view === VETTED)).toBe(
      true,
    );
    expect(choices.map((choice) => choice.inactiveNote)).toEqual([
      null,
      'no effect while the event is private. it applies if you open the event up.',
      'no effect while the event is private. it applies if you open the event up.',
    ]);
  });

  it('explains what a tier setting can do on each event visibility', () => {
    expect(ticketTierVisibilityContext('private')).toContain(
      'a setting here changes nothing for now; it is saved and applies',
    );
    expect(ticketTierVisibilityContext('public_viewable')).toContain(
      'publicly viewable changes nothing for this tier; private hides it',
    );
    expect(ticketTierVisibilityContext('public')).toContain(
      'publicly viewable lets only vetted users buy this tier',
    );
    for (const visibility of [
      'private',
      'public_viewable',
      'public',
    ] as const) {
      expect(ticketTierVisibilityContext(visibility)).not.toContain('_');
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

  it('names what an active restriction does', () => {
    expect(
      ticketTierVisibilityMarker('public', {visibility: 'public_viewable'}),
    ).toEqual({
      text: 'only vetted can buy',
      icon: 'shield-check',
      active: true,
    });
    expect(
      ticketTierVisibilityMarker('public_viewable', {visibility: 'private'}),
    ).toEqual({text: 'only vetted can see', icon: 'eye-off', active: true});
  });

  it('keeps a stored restriction visible but says it does nothing now', () => {
    expect(
      ticketTierVisibilityMarker('private', {visibility: 'private'}),
    ).toEqual({
      text: 'only vetted can see (no effect now)',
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
    expect(NO_TIER_BUYABLE_WARNING).toContain(
      'make the event publicly viewable',
    );
    expect(ALL_TIERS_HIDDEN_WARNING).toContain('make the event private');
    expect(`${NO_TIER_BUYABLE_WARNING}${ALL_TIERS_HIDDEN_WARNING}`).not.toMatch(
      /_/,
    );
  });
});

describe('ticketTierAccessFor', () => {
  it('shows vetted users every tier, marking the ones that narrow', () => {
    expect(ticketTierAccessFor('vetted', 'public', {})).toBe('none');
    expect(
      ticketTierAccessFor('vetted', 'public', {visibility: 'private'}),
    ).toBe('granted');
    expect(
      ticketTierAccessFor('vetted', 'private', {visibility: 'private'}),
    ).toBe('none');
  });

  it('hides private tiers from everyone else and locks vetted-to-buy ones', () => {
    expect(
      ticketTierAccessFor('unvetted', 'public', {visibility: 'private'}),
    ).toBe('hidden');
    expect(
      ticketTierAccessFor('unvetted', 'public', {
        visibility: 'public_viewable',
      }),
    ).toBe('locked');
    expect(ticketTierAccessFor('unvetted', 'public', {})).toBe('none');
    expect(ticketTierAccessFor('unvetted', 'public_viewable', {})).toBe(
      'locked',
    );
  });
});
