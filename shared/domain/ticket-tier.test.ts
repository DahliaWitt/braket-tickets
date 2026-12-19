import {describe, expect, it} from 'vitest';
import {
  EVENT_VISIBILITIES,
  getMostRestrictiveVisibility,
  type EventVisibility,
} from './event-visibility';
import {
  areAllTicketTierSalesStopped,
  doesTicketTierNarrowEvent,
  doesTicketTierNarrowPurchase,
  getEffectiveTicketTierVisibility,
  CLASSIC_TICKET_TIER_PRESET,
  DEFAULT_TICKET_TIERS,
  MAX_ORDER_TOTAL_CENTS,
  MAX_TICKET_PRICE_CENTS,
  MAX_TICKET_TIERS_PER_EVENT,
  MAX_TICKET_TIER_DESCRIPTION_LENGTH,
  MAX_TICKET_TIER_DETAILS_LENGTH,
  MAX_TICKET_TIER_NAME_LENGTH,
  TICKET_TIER_PRESETS,
  getTicketTierAmountError,
  getTicketTierMaxCents,
  getTicketTierMinCents,
  getTicketTierListName,
  getTicketTierName,
  getTicketTierNameKey,
  getTicketTierStartingCents,
  listTicketTierErrors,
  validateTicketTierPricing,
  validateTicketTiers,
  type TicketTierInput,
} from './ticket-tier';

const fixed = (priceCents: number, name = 'General'): TicketTierInput => ({
  name,
  pricing: {kind: 'fixed', priceCents},
});

describe('validateTicketTiers', () => {
  it('accepts fixed, bounded-range, and open-ended tiers with optional fields', () => {
    expect(
      validateTicketTiers([
        fixed(2000),
        {
          name: 'Community',
          description: 'Pay what you can',
          pricing: {kind: 'range', minCents: 0, maxCents: 1000},
        },
        {
          name: 'Supporter',
          pricing: {kind: 'range', minCents: 2500},
          limit: 20,
        },
      ]),
    ).toBeNull();
  });

  it('accepts every built-in preset and the default tier list', () => {
    for (const preset of TICKET_TIER_PRESETS) {
      expect(validateTicketTiers([...preset.tiers])).toBeNull();
    }
    expect(validateTicketTiers([...DEFAULT_TICKET_TIERS])).toBeNull();
  });

  it('requires at least one tier', () => {
    expect(validateTicketTiers([])).toEqual({
      index: null,
      field: 'tiers',
      message: 'Add at least one ticket tier',
    });
  });

  it('caps the number of tiers', () => {
    const tiers = Array.from({length: MAX_TICKET_TIERS_PER_EVENT + 1}, (_, i) =>
      fixed(1000, `Tier ${i}`),
    );
    expect(validateTicketTiers(tiers)).toMatchObject({
      index: null,
      field: 'tiers',
    });
    expect(validateTicketTiers(tiers.slice(0, -1))).toBeNull();
  });

  it('rejects blank and over-long names, reporting the tier index', () => {
    expect(validateTicketTiers([fixed(1000), fixed(1000, '   ')])).toEqual({
      index: 1,
      field: 'name',
      message: 'Tier name is required',
    });
    expect(
      validateTicketTiers([
        fixed(1000, 'x'.repeat(MAX_TICKET_TIER_NAME_LENGTH + 1)),
      ]),
    ).toMatchObject({index: 0, field: 'name'});
    expect(
      validateTicketTiers([
        fixed(1000, 'x'.repeat(MAX_TICKET_TIER_NAME_LENGTH)),
      ]),
    ).toBeNull();
  });

  it('rejects names that differ only by case or surrounding whitespace', () => {
    expect(
      validateTicketTiers([
        fixed(1000, 'Early Bird'),
        fixed(2000, ' early bird '),
      ]),
    ).toEqual({
      index: 1,
      field: 'name',
      message: 'Tier names must be unique',
    });
  });

  it('rejects names ending in "(removed)", which lists use for removed tiers', () => {
    for (const name of [
      'Community (removed)',
      'Community (REMOVED)',
      'Community  (Removed)  ',
      'Community(removed)',
    ]) {
      expect(validateTicketTiers([fixed(1000), fixed(2000, name)])).toEqual({
        index: 1,
        field: 'name',
        message: 'Tier names cannot end with "(removed)"',
      });
    }
    expect(
      validateTicketTiers([fixed(1000, '(removed) seats'), fixed(2000)]),
    ).toBeNull();
  });

  it('rejects names that differ only by internal whitespace or Unicode composition', () => {
    for (const [first, second] of [
      ['Early bird', 'Early  bird'],
      ['Early bird', 'early\tbird'],
      ['Caf\u00e9', 'Cafe\u0301'],
      ['Stra\u00dfe', 'STRASSE'],
      ['Stra\u00dfe', 'STRA\u1e9eE'],
      ['\u1e9e\u0307', 'S\u1e60'],
    ]) {
      expect(
        validateTicketTiers([fixed(1000, first), fixed(2000, second)]),
      ).toEqual({
        index: 1,
        field: 'name',
        message: 'Tier names must be unique',
      });
    }
  });

  it('accepts names that only look alike', () => {
    expect(
      validateTicketTiers([
        fixed(1000, 'Early bird'),
        fixed(2000, 'Earlybird'),
        fixed(3000, 'K\u0131r'),
        fixed(4000, 'Kir'),
      ]),
    ).toBeNull();
  });

  it('rejects an over-long description', () => {
    expect(
      validateTicketTiers([
        {
          ...fixed(1000),
          description: 'x'.repeat(MAX_TICKET_TIER_DESCRIPTION_LENGTH + 1),
        },
      ]),
    ).toMatchObject({index: 0, field: 'description'});
  });

  it('rejects over-long details', () => {
    expect(
      validateTicketTiers([
        {
          ...fixed(1000),
          details: 'x'.repeat(MAX_TICKET_TIER_DETAILS_LENGTH + 1),
        },
      ]),
    ).toMatchObject({index: 0, field: 'details'});
    expect(
      validateTicketTiers([
        {...fixed(1000), details: 'x'.repeat(MAX_TICKET_TIER_DETAILS_LENGTH)},
      ]),
    ).toBeNull();
  });

  it.each([-1, 10.5, Number.NaN])(
    'rejects a fixed price of %s',
    (priceCents) => {
      expect(validateTicketTiers([fixed(priceCents)])).toMatchObject({
        index: 0,
        field: 'pricing',
      });
    },
  );

  it('rejects a range whose maximum is not above its minimum', () => {
    for (const maxCents of [500, 499]) {
      expect(
        validateTicketTiers([
          {name: 'Scale', pricing: {kind: 'range', minCents: 500, maxCents}},
        ]),
      ).toEqual({
        index: 0,
        field: 'pricing',
        message: 'Maximum must be greater than the minimum',
      });
    }
  });

  it('rejects a negative or fractional range minimum', () => {
    for (const minCents of [-100, 0.5]) {
      expect(
        validateTicketTiers([
          {name: 'Scale', pricing: {kind: 'range', minCents}},
        ]),
      ).toMatchObject({index: 0, field: 'pricing'});
    }
  });

  it('accepts a default at either end of a bounded range and anywhere in an open one', () => {
    for (const defaultCents of [500, 750, 1000]) {
      expect(
        validateTicketTiers([
          {
            name: 'Scale',
            pricing: {
              kind: 'range',
              minCents: 500,
              maxCents: 1000,
              defaultCents,
            },
          },
        ]),
      ).toBeNull();
    }
    expect(
      validateTicketTiers([
        {
          name: 'Scale',
          pricing: {kind: 'range', minCents: 500, defaultCents: 90000},
        },
      ]),
    ).toBeNull();
  });

  it.each([
    [400, 'Default must be at least the minimum'],
    [1100, 'Default must be at most the maximum'],
    [-100, 'Default must be zero or more'],
    [750.5, 'Default must be zero or more'],
  ])('rejects a default of %s cents', (defaultCents, message) => {
    expect(
      validateTicketTiers([
        {
          name: 'Scale',
          pricing: {kind: 'range', minCents: 500, maxCents: 1000, defaultCents},
        },
      ]),
    ).toEqual({index: 0, field: 'pricing', message});
  });

  it.each([0, -3, 2.5])('rejects a tier limit of %s', (limit) => {
    expect(validateTicketTiers([{...fixed(1000), limit}])).toEqual({
      index: 0,
      field: 'limit',
      message: 'Tier limit must be a whole number of at least 1',
    });
  });
});

describe('classic preset', () => {
  // The literal copy is pinned on purpose: it is what buyers saw at checkout
  // when these three tiers were hardcoded.
  it('carries the checkout copy the hardcoded tiers had', () => {
    expect(
      CLASSIC_TICKET_TIER_PRESET.tiers.map(({name, description, details}) => ({
        name,
        description,
        details,
      })),
    ).toEqual([
      {
        name: 'Regular',
        description: 'Standard admission',
        details: undefined,
      },
      {
        name: 'Supporter',
        description: 'Help us make events sustainable',
        details:
          "The Supporter tier is for those who want to financially contribute to making these events happen. It helps us cover costs and provide no-cost tickets to those who can't afford them. Completely optional, no perks. Just our eternal gratitude <3",
      },
      {
        name: 'Community',
        description: 'No one turned away for lack of funds',
        details: undefined,
      },
    ]);
  });

  it('starts a new event with the regular tier and its subtext', () => {
    expect(DEFAULT_TICKET_TIERS).toEqual([
      {
        name: 'Regular',
        description: 'Standard admission',
        pricing: {kind: 'fixed', priceCents: 0},
      },
    ]);
  });
});

describe('getTicketTierAmountError', () => {
  it('requires the exact price for a fixed tier', () => {
    const pricing = {kind: 'fixed', priceCents: 2000} as const;
    expect(getTicketTierAmountError(pricing, 2000)).toBeNull();
    expect(getTicketTierAmountError(pricing, 1999)).toBe('mismatch');
    expect(getTicketTierAmountError(pricing, 2001)).toBe('mismatch');
  });

  it('accepts both ends of a bounded range and rejects outside it', () => {
    const pricing = {kind: 'range', minCents: 500, maxCents: 1500} as const;
    expect(getTicketTierAmountError(pricing, 500)).toBeNull();
    expect(getTicketTierAmountError(pricing, 1500)).toBeNull();
    expect(getTicketTierAmountError(pricing, 499)).toBe('below_min');
    expect(getTicketTierAmountError(pricing, 1501)).toBe('above_max');
  });

  it('caps an open-ended range at the per-ticket maximum', () => {
    const pricing = {kind: 'range', minCents: 2500} as const;
    expect(
      getTicketTierAmountError(pricing, MAX_TICKET_PRICE_CENTS),
    ).toBeNull();
    expect(getTicketTierAmountError(pricing, MAX_TICKET_PRICE_CENTS + 1)).toBe(
      'above_max',
    );
    expect(getTicketTierAmountError(pricing, 2499)).toBe('below_min');
  });
});

describe('tier price helpers', () => {
  it('reports min and max per pricing kind', () => {
    expect(getTicketTierMinCents({kind: 'fixed', priceCents: 2000})).toBe(2000);
    expect(getTicketTierMaxCents({kind: 'fixed', priceCents: 2000})).toBe(2000);
    expect(getTicketTierMinCents({kind: 'range', minCents: 500})).toBe(500);
    expect(getTicketTierMaxCents({kind: 'range', minCents: 500})).toBe(
      MAX_TICKET_PRICE_CENTS,
    );
    expect(
      getTicketTierMaxCents({kind: 'range', minCents: 500, maxCents: 900}),
    ).toBe(900);
  });

  it('starts checkout at the fixed price, the range default, or the range minimum', () => {
    expect(getTicketTierStartingCents({kind: 'fixed', priceCents: 2000})).toBe(
      2000,
    );
    expect(
      getTicketTierStartingCents({
        kind: 'range',
        minCents: 500,
        defaultCents: 1500,
      }),
    ).toBe(1500);
    expect(getTicketTierStartingCents({kind: 'range', minCents: 500})).toBe(
      500,
    );
  });
});

describe('areAllTicketTierSalesStopped', () => {
  it('is true only when there are tiers and every one is stopped', () => {
    expect(
      areAllTicketTierSalesStopped([
        {salesStopped: true},
        {salesStopped: true},
      ]),
    ).toBe(true);
    expect(
      areAllTicketTierSalesStopped([
        {salesStopped: true},
        {salesStopped: false},
      ]),
    ).toBe(false);
    expect(areAllTicketTierSalesStopped([{salesStopped: true}, {}])).toBe(
      false,
    );
    expect(areAllTicketTierSalesStopped([])).toBe(false);
  });
});

describe('getTicketTierName', () => {
  const tiers = [
    {id: 'tier_a', name: 'Early Bird'},
    {id: 'regular', name: 'General Admission'},
  ];

  it('uses the name on the event, including for a renamed legacy id', () => {
    expect(getTicketTierName(tiers, 'tier_a')).toBe('Early Bird');
    expect(getTicketTierName(tiers, 'regular')).toBe('General Admission');
  });

  it('falls back to the legacy name for a legacy id the event no longer has', () => {
    expect(getTicketTierName(tiers, 'notaflof')).toBe('Community');
    expect(getTicketTierName([], 'supporter')).toBe('Supporter');
  });

  it('falls back to a generic label for an unknown id', () => {
    expect(getTicketTierName(tiers, 'tier_missing')).toBe('Ticket');
  });
});

describe('getTicketTierListName', () => {
  const tiers = [{id: 'tier_c', name: 'Community'}];

  it('uses the current name for a tier on the event', () => {
    expect(getTicketTierListName(tiers, 'tier_c')).toBe('Community');
  });

  it('marks a tier no longer on the event as removed', () => {
    expect(getTicketTierListName(tiers, 'notaflof')).toBe(
      'Community (removed)',
    );
    expect(getTicketTierListName(tiers, 'tier_gone')).toBe('Ticket (removed)');
  });
});

describe('getTicketTierNameKey', () => {
  it('matches what a buyer would read as the same name', () => {
    expect(getTicketTierNameKey('  Early \n Bird ')).toBe('early bird');
    expect(getTicketTierNameKey('Cafe\u0301')).toBe(
      getTicketTierNameKey('CAF\u00c9'),
    );
  });
});

describe('ticket price cap', () => {
  it('is $10,000 per ticket and fits in a single Stripe charge', () => {
    expect(MAX_TICKET_PRICE_CENTS).toBe(1_000_000);
    expect(MAX_ORDER_TOTAL_CENTS).toBe(99_999_999);
  });

  it('accepts every amount at the cap', () => {
    const cap = MAX_TICKET_PRICE_CENTS;
    expect(
      validateTicketTierPricing({kind: 'fixed', priceCents: cap}),
    ).toBeNull();
    expect(
      validateTicketTierPricing({
        kind: 'range',
        minCents: cap - 1,
        maxCents: cap,
        defaultCents: cap,
      }),
    ).toBeNull();
    expect(
      validateTicketTierPricing({kind: 'range', minCents: cap}),
    ).toBeNull();
  });

  it('rejects each pricing amount above the cap', () => {
    const over = MAX_TICKET_PRICE_CENTS + 1;
    expect(validateTicketTierPricing({kind: 'fixed', priceCents: over})).toBe(
      'Price must be $10,000 or less',
    );
    expect(validateTicketTierPricing({kind: 'range', minCents: over})).toBe(
      'Minimum must be $10,000 or less',
    );
    expect(
      validateTicketTierPricing({kind: 'range', minCents: 0, maxCents: over}),
    ).toBe('Maximum must be $10,000 or less');
    expect(
      validateTicketTierPricing({
        kind: 'range',
        minCents: 0,
        defaultCents: over,
      }),
    ).toBe('Default must be $10,000 or less');
  });
});

describe('listTicketTierErrors', () => {
  it('reports the first problem of every tier, in list order', () => {
    const errors = listTicketTierErrors([
      fixed(1000, ''),
      fixed(1000, 'Door'),
      {...fixed(-1, 'Early'), limit: 0},
      fixed(1000, 'door'),
    ]);
    expect(errors).toEqual([
      {index: 0, field: 'name', message: 'Tier name is required'},
      {index: 2, field: 'pricing', message: 'Price must be zero or more'},
      {index: 3, field: 'name', message: 'Tier names must be unique'},
    ]);
    expect(validateTicketTiers([fixed(1000, ''), fixed(1000, 'Door')])).toEqual(
      errors[0],
    );
  });

  it('puts a list-level problem first and still checks each tier', () => {
    const tiers = Array.from({length: MAX_TICKET_TIERS_PER_EVENT + 1}, (_, i) =>
      fixed(1000, `Tier ${i}`),
    );
    tiers[3] = fixed(1000, '');
    expect(listTicketTierErrors(tiers)).toEqual([
      {
        index: null,
        field: 'tiers',
        message: `An event can have at most ${MAX_TICKET_TIERS_PER_EVENT} ticket tiers`,
      },
      {index: 3, field: 'name', message: 'Tier name is required'},
    ]);
  });

  it('rejects invisible control and format characters in tier names', () => {
    for (const badName of ['VIP\u200B', 'VIP\u0000', 'Early\u2060Bird']) {
      expect(validateTicketTiers([fixed(1000, badName)])).toEqual({
        index: 0,
        field: 'name',
        message: 'Tier name contains unsupported invisible characters',
      });
    }
  });

  it('folds NFKC-equivalent tier names as duplicates and blocks fullwidth (removed)', () => {
    expect(getTicketTierNameKey('VIP（1）')).toBe(
      getTicketTierNameKey('VIP(1)'),
    );
    expect(
      validateTicketTiers([fixed(1000, 'VIP(1)'), fixed(1500, 'VIP（1）')]),
    ).toEqual({
      index: 1,
      field: 'name',
      message: 'Tier names must be unique',
    });
    expect(validateTicketTiers([fixed(1000, 'General （removed）')])).toEqual({
      index: 0,
      field: 'name',
      message: 'Tier names cannot end with "(removed)"',
    });
  });

  it('rejects duplicate defined tier IDs', () => {
    expect(
      validateTicketTiers([
        {...fixed(1000, 'Early'), id: 'tier_1'},
        {...fixed(2000, 'Late'), id: 'tier_1'},
      ]),
    ).toEqual({
      index: 1,
      field: 'tiers',
      message: 'Tier IDs must be unique',
    });
  });

  it('enforces raw length limits even with leading or trailing whitespace', () => {
    expect(
      validateTicketTiers([
        fixed(1000, ` ${'a'.repeat(MAX_TICKET_TIER_NAME_LENGTH)} `),
      ]),
    ).toEqual({
      index: 0,
      field: 'name',
      message: `Tier name must be ${MAX_TICKET_TIER_NAME_LENGTH} characters or fewer`,
    });
    expect(
      validateTicketTiers([
        {
          ...fixed(1000, 'General'),
          description: ` ${'a'.repeat(MAX_TICKET_TIER_DESCRIPTION_LENGTH)} `,
        },
      ]),
    ).toEqual({
      index: 0,
      field: 'description',
      message: `Tier subtext must be ${MAX_TICKET_TIER_DESCRIPTION_LENGTH} characters or fewer`,
    });
    expect(
      validateTicketTiers([
        {
          ...fixed(1000, 'General'),
          details: ` ${'a'.repeat(MAX_TICKET_TIER_DETAILS_LENGTH)} `,
        },
      ]),
    ).toEqual({
      index: 0,
      field: 'details',
      message: `Tier details must be ${MAX_TICKET_TIER_DETAILS_LENGTH} characters or fewer`,
    });
  });

  it('rejects non-integer, negative, and NaN amounts in getTicketTierAmountError', () => {
    const rangePricing = {
      kind: 'range' as const,
      minCents: 500,
      maxCents: 2000,
    };
    for (const invalid of [Number.NaN, Number.POSITIVE_INFINITY, 1000.5, -1]) {
      expect(getTicketTierAmountError(rangePricing, invalid)).toBe('invalid');
    }
    expect(
      getTicketTierAmountError({kind: 'fixed', priceCents: 1000}, Number.NaN),
    ).toBe('invalid');
  });

  it('deep-freezes exported tier defaults and presets', () => {
    expect(Object.isFrozen(DEFAULT_TICKET_TIERS)).toBe(true);
    expect(Object.isFrozen(DEFAULT_TICKET_TIERS[0])).toBe(true);
    expect(Object.isFrozen(DEFAULT_TICKET_TIERS[0].pricing)).toBe(true);
    expect(Object.isFrozen(TICKET_TIER_PRESETS)).toBe(true);
    expect(Object.isFrozen(CLASSIC_TICKET_TIER_PRESET)).toBe(true);
    expect(Object.isFrozen(CLASSIC_TICKET_TIER_PRESET.tiers)).toBe(true);
    expect(Object.isFrozen(CLASSIC_TICKET_TIER_PRESET.tiers[0].pricing)).toBe(
      true,
    );
  });
});

describe('tier visibility', () => {
  it('picks the visibility that lets fewer people in', () => {
    expect(getMostRestrictiveVisibility('public', 'private')).toBe('private');
    expect(getMostRestrictiveVisibility('private', 'public')).toBe('private');
    expect(getMostRestrictiveVisibility('public', 'public_viewable')).toBe(
      'public_viewable',
    );
    expect(
      getMostRestrictiveVisibility('public_viewable', 'public_viewable'),
    ).toBe('public_viewable');
  });

  const expected: Record<
    EventVisibility,
    Record<EventVisibility | 'absent', EventVisibility>
  > = {
    public: {
      absent: 'public',
      public: 'public',
      public_viewable: 'public_viewable',
      private: 'private',
    },
    public_viewable: {
      absent: 'public_viewable',
      public: 'public_viewable',
      public_viewable: 'public_viewable',
      private: 'private',
    },
    private: {
      absent: 'private',
      public: 'private',
      public_viewable: 'private',
      private: 'private',
    },
  };

  for (const eventVisibility of EVENT_VISIBILITIES) {
    for (const tierVisibility of [...EVENT_VISIBILITIES, 'absent'] as const) {
      const tier =
        tierVisibility === 'absent' ? {} : {visibility: tierVisibility};
      const effective = expected[eventVisibility][tierVisibility];
      it(`event ${eventVisibility} + tier ${tierVisibility} -> ${effective}`, () => {
        expect(getEffectiveTicketTierVisibility(eventVisibility, tier)).toBe(
          effective,
        );
        expect(doesTicketTierNarrowEvent(eventVisibility, tier)).toBe(
          effective !== eventVisibility,
        );
      });
    }
  }

  it('singles out a tier for purchase only on a public event it narrows', () => {
    const cases: Array<[EventVisibility, EventVisibility | 'absent', boolean]> =
      [
        ['public', 'absent', false],
        ['public', 'public', false],
        ['public', 'public_viewable', true],
        ['public', 'private', true],
        // Buying already needs vetting on these events, so no tier adds to it.
        ['public_viewable', 'absent', false],
        ['public_viewable', 'public_viewable', false],
        ['public_viewable', 'private', false],
        ['private', 'absent', false],
        ['private', 'public', false],
        ['private', 'private', false],
      ];
    for (const [eventVisibility, tierVisibility, narrows] of cases) {
      const tier =
        tierVisibility === 'absent' ? {} : {visibility: tierVisibility};
      expect(
        doesTicketTierNarrowPurchase(eventVisibility, tier),
        `${eventVisibility} + ${tierVisibility}`,
      ).toBe(narrows);
    }
  });

  it('accepts every known visibility and rejects anything else', () => {
    for (const visibility of EVENT_VISIBILITIES) {
      expect(validateTicketTiers([{...fixed(1000), visibility}])).toBeNull();
    }
    expect(
      validateTicketTiers([
        {...fixed(1000), visibility: 'secret' as EventVisibility},
      ]),
    ).toMatchObject({index: 0, field: 'visibility'});
  });
});
