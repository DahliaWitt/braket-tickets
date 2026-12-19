import {describe, expect, it} from 'vitest';
import {DEFAULT_TICKET_TIERS} from '@shared/domain/ticket-tier';
import {
  createBlankTicketTierDraft,
  createDefaultTicketTierDrafts,
  createTicketTierDrafts,
  describeTicketTierDraftPricing,
  eventSaveArgs,
  parseTicketTierDraftLimit,
  parseTotalTickets,
  resolveTicketTierDrafts,
  resolveTicketTierDraftsFromSource,
  ticketTierDraftsEqual,
  ticketTierLimitWarnings,
  ticketTierPricingProblem,
  toPreviewTicketTiers,
  unsellableTicketCount,
  type EventEditorSourceState,
  type EventFormModel,
  type TicketTierDraft,
} from './event-editor.form-model';

function draft(overrides: Partial<TicketTierDraft>): TicketTierDraft {
  return {...createBlankTicketTierDraft(), ...overrides};
}

describe('eventSaveArgs', () => {
  const date = new Date(2030, 5, 1);
  const model: EventFormModel = {
    title: 'Show',
    date,
    time: '20:00',
    endDate: null,
    endTime: '',
    location: '  ',
    description: ' Loud ',
    totalTickets: '100',
    maxTicketsPerUser: '',
    organizerId: 'org1',
    visibility: 'private',
  };

  it('sends present values only, and clears for emptied optional fields', () => {
    const {base, clears} = eventSaveArgs(model, date, 'draft', {mode: 'now'});

    expect(base).toMatchObject({
      title: 'Show',
      description: 'Loud',
      totalTickets: 100,
      status: 'draft',
      visibility: 'private',
      announcement: undefined,
    });
    expect(base).not.toHaveProperty('location');
    expect(base).not.toHaveProperty('endDate');
    expect(base).not.toHaveProperty('maxTicketsPerUser');
    expect(clears).toEqual({
      endDate: null,
      location: null,
      maxTicketsPerUser: null,
    });
  });

  it('sends the end date and cap when set, and the announcement on publish', () => {
    const {base, clears} = eventSaveArgs(
      {
        ...model,
        endDate: new Date(2030, 5, 2),
        endTime: '02:00',
        location: 'Hall',
        maxTicketsPerUser: '4',
      },
      date,
      'published',
      {mode: 'now'},
    );

    expect(base).toMatchObject({
      location: 'Hall',
      maxTicketsPerUser: 4,
      announcement: {mode: 'now'},
    });
    expect(base.endDate).toEqual(expect.any(String));
    expect(clears).toEqual({});
  });
});

describe('ticket tier drafts', () => {
  it('maps saved tiers to drafts keyed by their id', () => {
    const [fixed, range] = createTicketTierDrafts([
      {
        id: 'regular',
        name: 'Regular',
        pricing: {kind: 'fixed', priceCents: 2050},
        limit: 40,
      },
      {
        id: 'supporter',
        name: 'Supporter',
        description: 'Pay more',
        details: 'No perks, just thanks.',
        pricing: {kind: 'range', minCents: 2500, defaultCents: 4000},
      },
    ]);

    expect(fixed).toMatchObject({
      key: 'regular',
      id: 'regular',
      showDescription: false,
      description: '',
      details: '',
      pricingKind: 'fixed',
      price: '20.50',
      limit: '40',
    });
    expect(range).toMatchObject({
      key: 'supporter',
      id: 'supporter',
      showDescription: true,
      description: 'Pay more',
      details: 'No perks, just thanks.',
      pricingKind: 'range',
      minPrice: '25',
      maxPrice: '',
      defaultPrice: '40',
      limit: '',
    });
    expect(fixed.defaultPrice).toBe('');
  });

  it('carries salesStopped from saved tiers and defaults it off', () => {
    const [stopped, onSale] = createTicketTierDrafts([
      {
        id: 'early',
        name: 'Early',
        pricing: {kind: 'fixed', priceCents: 1000},
        salesStopped: true,
      },
      {id: 'door', name: 'Door', pricing: {kind: 'fixed', priceCents: 1500}},
    ]);
    expect(stopped.salesStopped).toBe(true);
    expect(onSale.salesStopped).toBe(false);
    expect(createBlankTicketTierDraft().salesStopped).toBe(false);
    expect(
      createDefaultTicketTierDrafts().every((tier) => !tier.salesStopped),
    ).toBe(true);
  });

  it('carries tier visibility from saved tiers and defaults to following the event', () => {
    const [members, open] = createTicketTierDrafts([
      {
        id: 'members',
        name: 'Members',
        pricing: {kind: 'fixed', priceCents: 1000},
        visibility: 'private',
      },
      {id: 'door', name: 'Door', pricing: {kind: 'fixed', priceCents: 1500}},
    ]);
    expect(members.visibility).toBe('private');
    expect(open.visibility).toBe('public');
    expect(createBlankTicketTierDraft().visibility).toBe('public');
    expect(
      createDefaultTicketTierDrafts().every(
        (tier) => tier.visibility === 'public',
      ),
    ).toBe(true);
  });

  it('gives template tiers unique keys and no id', () => {
    const [a, b] = [createBlankTicketTierDraft(), createBlankTicketTierDraft()];
    expect(a.key).not.toBe(b.key);
    expect(a.id).toBeUndefined();

    const defaults = createDefaultTicketTierDrafts();
    expect(defaults.map((tier) => tier.name)).toEqual(
      DEFAULT_TICKET_TIERS.map((tier) => tier.name),
    );
    expect(defaults[0].id).toBeUndefined();
  });

  describe('ticketTierDraftsEqual', () => {
    const base = draft({key: 'a', name: 'Regular', price: '20'});

    it('ignores keys and the hidden amounts of the other pricing kind', () => {
      expect(
        ticketTierDraftsEqual(
          [base],
          [{...base, key: 'b', minPrice: '99', maxPrice: '100'}],
        ),
      ).toBe(true);
    });

    it('sees order, id, and visible field changes', () => {
      const other = draft({key: 'c', name: 'Door', price: '5'});
      expect(ticketTierDraftsEqual([base, other], [other, base])).toBe(false);
      expect(ticketTierDraftsEqual([base], [{...base, id: 'regular'}])).toBe(
        false,
      );
      expect(ticketTierDraftsEqual([base], [{...base, limit: '3'}])).toBe(
        false,
      );
      expect(ticketTierDraftsEqual([base], [])).toBe(false);
      expect(
        ticketTierDraftsEqual([base], [{...base, details: 'A longer note'}]),
      ).toBe(false);
    });

    it('sees stopping and resuming sales', () => {
      const stopped = {...base, salesStopped: true};
      expect(ticketTierDraftsEqual([base], [stopped])).toBe(false);
      expect(
        ticketTierDraftsEqual([base], [{...stopped, salesStopped: false}]),
      ).toBe(true);
    });

    it('compares what would save, so equivalent formatting is no change', () => {
      const range = draft({
        key: 'r',
        name: 'Community',
        pricingKind: 'range',
        minPrice: '5',
        maxPrice: '20',
        defaultPrice: '10',
      });
      expect(
        ticketTierDraftsEqual(
          [base, range],
          [
            {...base, name: ' Regular ', price: '20.00', details: ' '},
            {
              ...range,
              minPrice: '5.00',
              maxPrice: '20.0',
              defaultPrice: ' 10 ',
            },
          ],
        ),
      ).toBe(true);
      expect(
        ticketTierDraftsEqual(
          [{...base, limit: '10'}],
          [{...base, limit: ' 10 '}],
        ),
      ).toBe(true);
    });

    it('keeps invalid edits distinct from valid and blank values', () => {
      expect(ticketTierDraftsEqual([base], [{...base, price: '20x'}])).toBe(
        false,
      );
      expect(
        ticketTierDraftsEqual(
          [{...base, price: ''}],
          [{...base, price: 'abc'}],
        ),
      ).toBe(false);
      expect(
        ticketTierDraftsEqual(
          [{...base, limit: '100'}],
          [{...base, limit: '1e2'}],
        ),
      ).toBe(false);
      expect(ticketTierDraftsEqual([base], [{...base, limit: 'ten'}])).toBe(
        false,
      );
      expect(
        ticketTierDraftsEqual(
          [{...base, limit: ''}],
          [{...base, limit: '9'.repeat(309)}],
        ),
      ).toBe(false);
    });

    it('keeps a non-finite range amount distinct from a blank one', () => {
      const range: TicketTierDraft = {
        ...base,
        pricingKind: 'range',
        minPrice: '10',
        maxPrice: '',
        defaultPrice: '',
      };
      const huge = '9'.repeat(400);
      expect(ticketTierDraftsEqual([range], [{...range, maxPrice: huge}])).toBe(
        false,
      );
      expect(
        ticketTierDraftsEqual([range], [{...range, defaultPrice: huge}]),
      ).toBe(false);
    });

    it('sees a visibility change and its reversal', () => {
      const vetted = {...base, visibility: 'public_viewable' as const};
      expect(ticketTierDraftsEqual([base], [vetted])).toBe(false);
      expect(
        ticketTierDraftsEqual([base], [{...vetted, visibility: 'public'}]),
      ).toBe(true);
    });

    it('compares the subtext only while its toggle is on', () => {
      const hidden = {...base, showDescription: false, description: 'Typed'};
      expect(ticketTierDraftsEqual([base], [hidden])).toBe(true);
      expect(
        ticketTierDraftsEqual([base], [{...hidden, showDescription: true}]),
      ).toBe(false);
    });
  });

  describe('resolveTicketTierDrafts', () => {
    it('converts valid drafts to backend input', () => {
      const result = resolveTicketTierDrafts([
        draft({id: 'regular', name: ' Regular ', price: '20.00', limit: '10'}),
        draft({
          name: 'Community',
          description: '  ',
          pricingKind: 'range',
          minPrice: '.50',
          maxPrice: '10',
        }),
      ]);

      expect(result).toEqual({
        valid: true,
        tiers: [
          {
            id: 'regular',
            name: 'Regular',
            pricing: {kind: 'fixed', priceCents: 2000},
            limit: 10,
          },
          {
            name: 'Community',
            pricing: {kind: 'range', minCents: 50, maxCents: 1000},
          },
        ],
      });
    });

    it('sends the subtext only while its toggle is on, and details when filled', () => {
      const result = resolveTicketTierDrafts([
        draft({
          name: 'On',
          price: '10',
          showDescription: true,
          description: ' Standard admission ',
          details: ' A longer note. ',
        }),
        draft({
          name: 'Off',
          price: '10',
          showDescription: false,
          description: 'Kept in the draft only',
        }),
        draft({
          name: 'Blank',
          price: '10',
          showDescription: true,
          description: '  ',
          details: '  ',
        }),
      ]);

      expect(result).toEqual({
        valid: true,
        tiers: [
          {
            name: 'On',
            description: 'Standard admission',
            details: 'A longer note.',
            pricing: {kind: 'fixed', priceCents: 1000},
          },
          {name: 'Off', pricing: {kind: 'fixed', priceCents: 1000}},
          {name: 'Blank', pricing: {kind: 'fixed', priceCents: 1000}},
        ],
      });
    });

    it('round-trips a saved tier through a draft unchanged', () => {
      const saved = {
        id: 'supporter',
        name: 'Supporter',
        description: 'Pay more',
        details: 'Thanks.',
        pricing: {
          kind: 'range',
          minCents: 2500,
          maxCents: 10000,
          defaultCents: 5000,
        },
        limit: 20,
        salesStopped: true,
      } as const;
      expect(resolveTicketTierDrafts(createTicketTierDrafts([saved]))).toEqual({
        valid: true,
        tiers: [saved],
      });
    });

    it('sends visibility only when the tier narrows its event', () => {
      const result = resolveTicketTierDrafts([
        draft({name: 'Open', price: '10'}),
        draft({name: 'Members', price: '10', visibility: 'public_viewable'}),
        draft({name: 'Hidden', price: '10', visibility: 'private'}),
      ]);
      expect(result.valid).toBe(true);
      if (!result.valid) return;
      expect('visibility' in result.tiers[0]).toBe(false);
      expect(result.tiers[1].visibility).toBe('public_viewable');
      expect(result.tiers[2].visibility).toBe('private');
    });

    it('round-trips a restricted saved tier through a draft unchanged', () => {
      const saved = {
        id: 'members',
        name: 'Members',
        pricing: {kind: 'fixed', priceCents: 1000},
        visibility: 'private',
      } as const;
      expect(resolveTicketTierDrafts(createTicketTierDrafts([saved]))).toEqual({
        valid: true,
        tiers: [saved],
      });
    });

    it.each([
      ['', 'Enter a price'],
      ['-1', 'Price cannot be negative'],
      ['20.505', 'Use a dollar amount like 20 or 20.00'],
    ])('reports fixed price %j as a pricing error', (price, message) => {
      expect(resolveTicketTierDrafts([draft({name: 'A', price})])).toEqual({
        valid: false,
        error: {index: 0, field: 'pricing', message},
        errors: [{index: 0, field: 'pricing', message}],
      });
    });

    it('requires a range minimum and parses an optional maximum', () => {
      expect(
        resolveTicketTierDrafts([
          draft({name: 'A', pricingKind: 'range', minPrice: ''}),
        ]),
      ).toEqual({
        valid: false,
        error: {index: 0, field: 'pricing', message: 'Enter a minimum'},
        errors: [{index: 0, field: 'pricing', message: 'Enter a minimum'}],
      });
      expect(
        resolveTicketTierDrafts([
          draft({
            name: 'A',
            pricingKind: 'range',
            minPrice: '1',
            maxPrice: 'abc',
          }),
        ]),
      ).toEqual({
        valid: false,
        error: {
          index: 0,
          field: 'pricing',
          message: 'Use a dollar amount like 20 or 20.00',
        },
        errors: [
          {
            index: 0,
            field: 'pricing',
            message: 'Use a dollar amount like 20 or 20.00',
          },
        ],
      });
    });

    it('parses an optional default and checks it against the range', () => {
      const range = (defaultPrice: string) =>
        resolveTicketTierDrafts([
          draft({
            name: 'A',
            pricingKind: 'range',
            minPrice: '10',
            maxPrice: '50',
            defaultPrice,
          }),
        ]);
      expect(range('')).toEqual({
        valid: true,
        tiers: [
          {name: 'A', pricing: {kind: 'range', minCents: 1000, maxCents: 5000}},
        ],
      });
      expect(range('25')).toMatchObject({
        valid: true,
        tiers: [{pricing: {defaultCents: 2500}}],
      });
      expect(range('5')).toEqual({
        valid: false,
        error: {
          index: 0,
          field: 'pricing',
          message: 'Default must be at least the minimum',
        },
        errors: [
          {
            index: 0,
            field: 'pricing',
            message: 'Default must be at least the minimum',
          },
        ],
      });
      expect(range('abc')).toEqual({
        valid: false,
        error: {
          index: 0,
          field: 'pricing',
          message: 'Use a dollar amount like 20 or 20.00',
        },
        errors: [
          {
            index: 0,
            field: 'pricing',
            message: 'Use a dollar amount like 20 or 20.00',
          },
        ],
      });
    });

    it('rejects non-numeric limits and defers numeric ones to the shared rules', () => {
      const message = 'Tier limit must be a whole number of at least 1';
      for (const limit of ['ten', '2.5', '0', '1e2']) {
        expect(
          resolveTicketTierDrafts([draft({name: 'A', price: '1', limit})]),
        ).toEqual({
          valid: false,
          error: {index: 0, field: 'limit', message},
          errors: [{index: 0, field: 'limit', message}],
        });
      }
    });

    it('points at the earliest problem across parse and shared rules', () => {
      // Tier 0 has a blank name (shared rule), tier 1 a bad price (parse).
      expect(
        resolveTicketTierDrafts([
          draft({name: '', price: '1'}),
          draft({name: 'B', price: 'x'}),
        ]),
      ).toMatchObject({valid: false, error: {index: 0, field: 'name'}});

      // Same tier: the name problem comes before the price problem.
      expect(
        resolveTicketTierDrafts([draft({name: '', price: 'x'})]),
      ).toMatchObject({valid: false, error: {index: 0, field: 'name'}});

      // Same tier: a bad price comes before a bad limit.
      expect(
        resolveTicketTierDrafts([draft({name: 'A', price: 'x', limit: 'y'})]),
      ).toMatchObject({valid: false, error: {index: 0, field: 'pricing'}});
    });

    it('reports the earliest problem of every tier, not just the first tier', () => {
      const result = resolveTicketTierDrafts([
        draft({name: 'A', price: '1'}),
        draft({name: '', price: 'x'}),
        draft({name: 'C', price: '1', limit: 'y'}),
        draft({name: 'a', price: '1'}),
      ]);
      expect(result).toEqual({
        valid: false,
        error: {index: 1, field: 'name', message: 'Tier name is required'},
        errors: [
          {index: 1, field: 'name', message: 'Tier name is required'},
          {
            index: 2,
            field: 'limit',
            message: 'Tier limit must be a whole number of at least 1',
          },
          {index: 3, field: 'name', message: 'Tier names must be unique'},
        ],
      });
    });

    it('reports list-level problems with no index', () => {
      expect(resolveTicketTierDrafts([])).toEqual({
        valid: false,
        error: {
          index: null,
          field: 'tiers',
          message: 'Add at least one ticket tier',
        },
        errors: [
          {
            index: null,
            field: 'tiers',
            message: 'Add at least one ticket tier',
          },
        ],
      });
    });
  });

  describe('describeTicketTierDraftPricing', () => {
    it.each([
      [draft({price: '25'}), '$25.00', '$25.00'],
      [draft({price: '0'}), 'free', 'free'],
      [
        draft({pricingKind: 'range', minPrice: '60'}),
        '$60.00 or more',
        '$60.00 or more',
      ],
      [
        draft({pricingKind: 'range', minPrice: '20', maxPrice: '100'}),
        '$20.00 to $100.00',
        '$20.00 to $100.00',
      ],
      [
        draft({
          pricingKind: 'range',
          minPrice: '20',
          maxPrice: '100',
          defaultPrice: '40',
        }),
        '$20.00 to $100.00, starts at $40.00',
        '$20.00 to $100.00',
      ],
      [
        draft({pricingKind: 'range', minPrice: '60', defaultPrice: '80'}),
        '$60.00 or more, starts at $80.00',
        '$60.00 or more',
      ],
      [
        draft({pricingKind: 'range', minPrice: '0', maxPrice: '10'}),
        'free to $10.00',
        'free to $10.00',
      ],
      [
        draft({pricingKind: 'range', minPrice: '0'}),
        'free or more',
        'free or more',
      ],
      [
        draft({pricingKind: 'range', minPrice: '20', defaultPrice: '20'}),
        '$20.00 or more',
        '$20.00 or more',
      ],
    ])('summarises %#', (input, buyersPay, rowPrice) => {
      expect(describeTicketTierDraftPricing(input)).toEqual({
        complete: true,
        buyersPay,
        rowPrice,
      });
    });

    it.each([
      [draft({price: ''}), 'Enter a price', true],
      [draft({pricingKind: 'range', minPrice: ''}), 'Enter a minimum', true],
      [
        draft({pricingKind: 'range', minPrice: '20', maxPrice: '10'}),
        'Maximum must be greater than the minimum',
        false,
      ],
      [
        draft({
          pricingKind: 'range',
          minPrice: '20',
          maxPrice: '100',
          defaultPrice: '150',
        }),
        'Default must be at most the maximum',
        false,
      ],
      [draft({price: '2.505'}), 'Use a dollar amount like 20 or 20.00', false],
    ])(
      'explains pricing it cannot summarise %#',
      (input, message, incomplete) => {
        expect(describeTicketTierDraftPricing(input)).toEqual({
          complete: false,
          message,
          incomplete,
        });
      },
    );
  });

  describe('ticketTierPricingProblem', () => {
    const range = (minPrice: string, defaultPrice: string, maxPrice: string) =>
      draft({pricingKind: 'range', minPrice, defaultPrice, maxPrice});

    it('is null for valid pricing', () => {
      expect(ticketTierPricingProblem(draft({price: '5'}))).toBeNull();
      expect(ticketTierPricingProblem(range('5', '10', '20'))).toBeNull();
    });

    it.each([
      [draft({price: 'x'}), 'price'],
      [draft({price: '-1'}), 'price'],
      [range('', '', ''), 'min'],
      [range('1e0', '', ''), 'min'],
      [range('10', 'abc', ''), 'default'],
      [range('10', '', 'abc'), 'max'],
      [range('10', '', '5'), 'max'],
      [range('10', '5', '50'), 'default'],
      [range('10', '60', '50'), 'default'],
    ] as const)('puts problem %# on the %s input', (input, field) => {
      expect(ticketTierPricingProblem(input)?.field).toBe(field);
    });

    it('checks amounts in the order the form shows them', () => {
      expect(ticketTierPricingProblem(range('10', 'x', 'y'))).toEqual({
        field: 'default',
        message: 'Use a dollar amount like 20 or 20.00',
        incomplete: false,
      });
    });
  });

  describe('tier limits against capacity', () => {
    it('parses a limit only when it is a whole number of at least 1', () => {
      expect(parseTicketTierDraftLimit(' 20 ')).toBe(20);
      for (const value of ['', '0', '2.5', 'ten', '-3', '1e2', '0x10', '+5']) {
        expect(parseTicketTierDraftLimit(value)).toBeNull();
      }
      expect(parseTicketTierDraftLimit('20.0')).toBe(20);
      expect(parseTotalTickets(100)).toBe(100);
      expect(parseTotalTickets('100')).toBe(100);
      expect(parseTotalTickets('')).toBeNull();
      expect(parseTotalTickets(null)).toBeNull();
    });

    it('warns about a limit above capacity or below what sold', () => {
      expect(
        ticketTierLimitWarnings(
          {limit: 150, soldCount: 0, salesStopped: false},
          100,
        ),
      ).toEqual([
        "tier limit is above the event's 100 total tickets. the event sells out first.",
      ]);
      expect(
        ticketTierLimitWarnings(
          {limit: 20, soldCount: 30, salesStopped: false},
          100,
        ),
      ).toEqual([
        'tier limit is below the 30 already sold. this tier will not sell more; sold tickets stay valid.',
      ]);
      expect(
        ticketTierLimitWarnings(
          {limit: 20, soldCount: 20, salesStopped: false},
          100,
        ),
      ).toEqual([]);
      expect(
        ticketTierLimitWarnings(
          {limit: null, soldCount: 30, salesStopped: false},
          10,
        ),
      ).toEqual([]);
      expect(
        ticketTierLimitWarnings(
          {limit: 500, soldCount: null, salesStopped: false},
          null,
        ),
      ).toEqual([]);
    });

    it('counts unsellable tickets only when every on-sale tier has a limit', () => {
      const onSale = (limit: number | null, soldCount: number | null = 0) => ({
        limit,
        soldCount,
        salesStopped: false,
      });
      expect(unsellableTicketCount([onSale(30), onSale(50)], 100)).toEqual({
        sellable: 80,
        unsellable: 20,
      });
      expect(unsellableTicketCount([onSale(30), onSale(null)], 100)).toBeNull();
      expect(unsellableTicketCount([onSale(60), onSale(40)], 100)).toBeNull();
      expect(unsellableTicketCount([onSale(30)], null)).toBeNull();
      // A stopped tier adds only what it already sold; oversold limits count what sold.
      expect(
        unsellableTicketCount(
          [
            onSale(20, 25),
            {limit: null, soldCount: 10, salesStopped: true},
            onSale(50),
          ],
          100,
        ),
      ).toEqual({sellable: 85, unsellable: 15});
      // An unknown count could change the shortfall, so none is reported.
      expect(
        unsellableTicketCount(
          [onSale(20), {limit: null, soldCount: null, salesStopped: true}],
          100,
        ),
      ).toBeNull();
      expect(unsellableTicketCount([onSale(20, null)], 100)).toBeNull();
      // Known zeroes still count.
      expect(
        unsellableTicketCount(
          [onSale(20, 0), {limit: null, soldCount: 0, salesStopped: true}],
          100,
        ),
      ).toEqual({sellable: 20, unsellable: 80});
      // Nothing on sale: no shortfall to report.
      expect(
        unsellableTicketCount(
          [{limit: 10, soldCount: 0, salesStopped: true}],
          100,
        ),
      ).toBeNull();
    });
  });

  describe('toPreviewTicketTiers', () => {
    it('matches the saved shape for valid drafts', () => {
      const drafts = [
        draft({
          key: 'k1',
          id: 'regular',
          name: 'Regular',
          price: '20',
          showDescription: true,
          description: 'Standard admission',
          limit: '50',
        }),
        draft({
          key: 'k2',
          name: 'Community',
          pricingKind: 'range',
          minPrice: '0',
          maxPrice: '10',
          defaultPrice: '5',
          details: 'Pay what works.',
          salesStopped: true,
          visibility: 'public_viewable',
        }),
      ];
      const resolved = resolveTicketTierDrafts(drafts);
      expect(resolved.valid).toBe(true);
      expect(toPreviewTicketTiers(drafts)).toEqual([
        {key: 'k1', tier: resolved.valid ? resolved.tiers[0] : null},
        {key: 'k2', tier: resolved.valid ? resolved.tiers[1] : null},
      ]);
    });

    it('previews a default outside the range as none', () => {
      const [below, above] = toPreviewTicketTiers([
        draft({pricingKind: 'range', minPrice: '10', defaultPrice: '5'}),
        draft({
          pricingKind: 'range',
          minPrice: '10',
          maxPrice: '20',
          defaultPrice: '25',
        }),
      ]);
      expect(below.tier.pricing).toEqual({kind: 'range', minCents: 1000});
      expect(above.tier.pricing).toEqual({
        kind: 'range',
        minCents: 1000,
        maxCents: 2000,
      });
    });

    it('previews half-typed drafts without throwing', () => {
      const preview = toPreviewTicketTiers([
        draft({key: 'a', name: '  ', price: '12.'}),
        draft({
          key: 'b',
          name: 'Sliding',
          pricingKind: 'range',
          minPrice: 'abc',
          maxPrice: 'x',
          defaultPrice: '5.',
          limit: 'ten',
          showDescription: false,
          description: 'Hidden line',
        }),
      ]);
      expect(preview).toEqual([
        {
          key: 'a',
          tier: {
            name: 'untitled tier',
            pricing: {kind: 'fixed', priceCents: 0},
          },
        },
        {
          key: 'b',
          tier: {name: 'Sliding', pricing: {kind: 'range', minCents: 0}},
        },
      ]);
    });
  });

  describe('resolveTicketTierDraftsFromSource', () => {
    const loadedTiers = [draft({key: 'regular', id: 'regular', name: 'R'})];
    const source = (
      overrides: Partial<EventEditorSourceState>,
    ): EventEditorSourceState => ({
      id: undefined,
      loadedState: undefined,
      createOrganizerId: '',
      ...overrides,
    });

    it('uses loaded tiers when an event is loaded', () => {
      const loaded = source({
        id: 'evt',
        loadedState: {
          ticketTiers: loadedTiers,
        } as EventEditorSourceState['loadedState'],
      });
      expect(resolveTicketTierDraftsFromSource(loaded)).toBe(loadedTiers);
    });

    it('keeps create-mode edits when only the organizer changes', () => {
      const edited = [draft({name: 'Door'})];
      const next = resolveTicketTierDraftsFromSource(
        source({createOrganizerId: 'org2'}),
        {source: source({createOrganizerId: 'org1'}), value: edited},
      );
      expect(next).toBe(edited);
    });

    it('resets to defaults when switching from edit to create', () => {
      const next = resolveTicketTierDraftsFromSource(source({}), {
        source: source({id: 'evt'}),
        value: loadedTiers,
      });
      expect(next.map((tier) => tier.name)).toEqual(
        DEFAULT_TICKET_TIERS.map((tier) => tier.name),
      );
    });
  });
});
