import {describe, expect, it} from 'vitest';
import {
  formatTicketTierPrice,
  formatUsdCents,
  getBuyerPricingSummary,
  getTicketTierPriceColumn,
  getVettedOnlyTicketTierIds,
  NOTHING_TO_BUY_PRICING_KINDS,
} from './pricing-summary';
import type {EventTicketTier} from '../domain/ticket-tier';

type TierPricing = Pick<EventTicketTier, 'pricing' | 'salesStopped'>;

const fixed = (priceCents: number): TierPricing => ({
  pricing: {kind: 'fixed', priceCents},
});
const range = (minCents: number, maxCents?: number): TierPricing => ({
  pricing:
    maxCents === undefined
      ? {kind: 'range', minCents}
      : {kind: 'range', minCents, maxCents},
});

describe('formatUsdCents', () => {
  it('renders whole-dollar amounts without decimal places', () => {
    expect(formatUsdCents(2500)).toBe('$25');
    expect(formatUsdCents(4000)).toBe('$40');
  });

  it('renders zero without decimal places', () => {
    expect(formatUsdCents(0)).toBe('$0');
  });

  it('keeps the trailing zero on half-dollar amounts', () => {
    expect(formatUsdCents(1050)).toBe('$10.50');
    expect(formatUsdCents(1090)).toBe('$10.90');
  });

  it('renders sub-dime cents with both decimal places', () => {
    expect(formatUsdCents(1005)).toBe('$10.05');
  });

  it('renders non-zero-terminating cents unchanged', () => {
    expect(formatUsdCents(1099)).toBe('$10.99');
  });
});

describe('formatTicketTierPrice', () => {
  it('renders a fixed price as a single amount', () => {
    expect(formatTicketTierPrice(fixed(2500).pricing)).toBe('$25');
    expect(formatTicketTierPrice(fixed(1050).pricing)).toBe('$10.50');
  });

  it('renders a bounded range as min-max', () => {
    expect(formatTicketTierPrice(range(1500, 4000).pricing)).toBe('$15-$40');
    expect(formatTicketTierPrice(range(0, 1000).pricing)).toBe('$0-$10');
    expect(formatTicketTierPrice(range(550, 1050).pricing)).toBe(
      '$5.50-$10.50',
    );
  });

  it('renders an open-ended range as a starting price', () => {
    expect(formatTicketTierPrice(range(2500).pricing)).toBe('From $25');
    expect(formatTicketTierPrice(range(0).pricing)).toBe('From $0');
  });
});

const stopped = (tier: TierPricing): TierPricing => ({
  ...tier,
  salesStopped: true,
});

describe('getTicketTierPriceColumn', () => {
  it('shows a fixed price with cents and no label', () => {
    expect(getTicketTierPriceColumn(fixed(2500).pricing)).toEqual({
      text: '$25.00',
      label: null,
    });
  });

  it('shows an open-ended range as its minimum marked min', () => {
    expect(getTicketTierPriceColumn(range(6000).pricing)).toEqual({
      text: '$60.00',
      label: 'min',
    });
  });

  it('shows a free fixed price as Free', () => {
    expect(getTicketTierPriceColumn(fixed(0).pricing)).toEqual({
      text: 'Free',
      label: null,
    });
  });

  it('shows an open-ended range from $0 as Free or more, not $0.00 min', () => {
    expect(getTicketTierPriceColumn(range(0).pricing)).toEqual({
      text: 'Free',
      label: 'or more',
    });
  });

  it('shows a bounded range as a sliding scale with the range as its label', () => {
    expect(getTicketTierPriceColumn(range(2000, 10000).pricing)).toEqual({
      text: 'Sliding Scale',
      label: '$20-$100',
    });
  });
});

describe('getBuyerPricingSummary', () => {
  describe('primary sale', () => {
    it('summarizes a single fixed-price tier', () => {
      expect(getBuyerPricingSummary({ticketTiers: [fixed(2500)]})).toEqual({
        kind: 'fixed',
        primaryText: '$25',
        secondaryText: undefined,
        ariaLabel: '$25 ticket price',
        unitAmountCents: 2500,
        totalAmountCents: 2500,
      });
    });

    it('preserves trailing zeros across unit and total amounts', () => {
      expect(
        getBuyerPricingSummary({ticketTiers: [fixed(1050)], quantity: 3}),
      ).toMatchObject({
        kind: 'fixed',
        primaryText: '$10.50',
        ariaLabel: '$10.50 ticket price',
        unitAmountCents: 1050,
        totalAmountCents: 3150,
      });
    });

    it('summarizes a bounded range tier by its range and charges its minimum', () => {
      expect(
        getBuyerPricingSummary({ticketTiers: [range(1500, 4000)], quantity: 2}),
      ).toMatchObject({
        kind: 'range',
        primaryText: '$15-$40',
        ariaLabel: '$15 to $40 ticket price',
        unitAmountCents: 1500,
        totalAmountCents: 3000,
      });
    });

    it('summarizes an open-ended range tier by its starting price', () => {
      expect(
        getBuyerPricingSummary({ticketTiers: [range(2500)]}),
      ).toMatchObject({
        kind: 'range',
        primaryText: 'From $25',
        ariaLabel: 'ticket price from $25',
        unitAmountCents: 2500,
      });
    });

    it('headlines the first tier in display order, not the cheapest', () => {
      expect(
        getBuyerPricingSummary({ticketTiers: [fixed(3000), range(0, 1000)]}),
      ).toMatchObject({
        kind: 'fixed',
        primaryText: '$30',
        unitAmountCents: 3000,
      });
    });

    it('counts one other tier in singular', () => {
      expect(
        getBuyerPricingSummary({ticketTiers: [fixed(2500), range(4000)]}),
      ).toMatchObject({
        secondaryText: '+1 more tier',
        ariaLabel: '$25 ticket price, 1 more tier available',
      });
    });

    it('counts several other tiers in plural', () => {
      expect(
        getBuyerPricingSummary({
          ticketTiers: [fixed(2500), range(4000), range(0, 2500)],
        }),
      ).toMatchObject({
        secondaryText: '+2 more tiers',
        ariaLabel: '$25 ticket price, 2 more tiers available',
      });
    });

    // Every event has a tier, so no tiers means every one is hidden from
    // this viewer. A "$0" here would advertise a free ticket that is not there.
    it('says no tickets are on sale, with no price, when the viewer sees no tier', () => {
      expect(getBuyerPricingSummary({ticketTiers: []})).toEqual({
        kind: 'none_on_sale',
        primaryText: 'No tickets on sale',
        ariaLabel: 'No tickets on sale',
        unitAmountCents: null,
        totalAmountCents: null,
      });
    });

    it('skips a stopped first tier and headlines the first tier still on sale', () => {
      expect(
        getBuyerPricingSummary({
          ticketTiers: [stopped(fixed(1000)), range(2500), range(0, 1000)],
        }),
      ).toMatchObject({
        kind: 'range',
        primaryText: 'From $25',
        secondaryText: '+1 more tier',
        ariaLabel: 'ticket price from $25, 1 more tier available',
        unitAmountCents: 2500,
      });
    });

    it('says sales ended when every tier is stopped', () => {
      expect(
        getBuyerPricingSummary({
          ticketTiers: [stopped(fixed(2500)), stopped(range(4000))],
        }),
      ).toMatchObject({
        kind: 'fixed',
        primaryText: '$25',
        secondaryText: 'sales ended',
        ariaLabel: '$25 ticket price, sales ended',
      });
    });

    it('skips a sold-out first tier and headlines the first tier a buyer can pick', () => {
      expect(
        getBuyerPricingSummary({
          ticketTiers: [
            {id: 'early', ...fixed(1000)},
            {id: 'door', ...fixed(2500)},
          ],
          soldOutTierIds: ['early'],
        }),
      ).toMatchObject({
        primaryText: '$25',
        secondaryText: undefined,
        ariaLabel: '$25 ticket price',
        unitAmountCents: 2500,
      });
    });

    it('counts only tiers a buyer can still pick as more tiers available', () => {
      expect(
        getBuyerPricingSummary({
          ticketTiers: [
            {id: 'early', ...fixed(1000)},
            {id: 'door', ...fixed(2500)},
            {id: 'patron', ...fixed(5000)},
          ],
          soldOutTierIds: ['early'],
        }),
      ).toMatchObject({
        primaryText: '$25',
        secondaryText: '+1 more tier',
        ariaLabel: '$25 ticket price, 1 more tier available',
      });
    });

    it('keeps the first on-sale tier when every on-sale tier is sold out', () => {
      expect(
        getBuyerPricingSummary({
          ticketTiers: [
            {id: 'early', ...fixed(1000)},
            {id: 'door', ...fixed(2500)},
          ],
          soldOutTierIds: ['early', 'door'],
        }),
      ).toMatchObject({primaryText: '$10', unitAmountCents: 1000});
    });

    it('starts a range headline at its default, where checkout starts', () => {
      expect(
        getBuyerPricingSummary({
          ticketTiers: [
            {pricing: {kind: 'range', minCents: 1000, defaultCents: 2500}},
          ],
          quantity: 2,
        }),
      ).toMatchObject({
        primaryText: 'From $10',
        unitAmountCents: 2500,
        totalAmountCents: 5000,
      });
    });

    it('never multiplies by less than one ticket', () => {
      expect(
        getBuyerPricingSummary({ticketTiers: [fixed(2500)], quantity: 0}),
      ).toMatchObject({unitAmountCents: 2500, totalAmountCents: 2500});
    });
  });

  describe('resale', () => {
    it('labels a single resale ticket', () => {
      expect(
        getBuyerPricingSummary({ticketTiers: [fixed(2500)], isResale: true}),
      ).toEqual({
        kind: 'resale',
        primaryText: '$25 resale',
        secondaryText: undefined,
        ariaLabel: '$25 resale ticket',
        unitAmountCents: 2500,
        totalAmountCents: 2500,
      });
    });

    it('keeps resale quantity math explicit and preserves trailing zeros', () => {
      expect(
        getBuyerPricingSummary({
          ticketTiers: [fixed(1050)],
          isResale: true,
          quantity: 3,
        }),
      ).toMatchObject({
        kind: 'resale',
        primaryText: '$10.50 each resale',
        secondaryText: '$31.50 total',
        ariaLabel: '$10.50 each resale ticket, $31.50 total',
        totalAmountCents: 3150,
      });
    });

    it('prices resale from the first tier minimum', () => {
      expect(
        getBuyerPricingSummary({
          ticketTiers: [range(1500, 4000), fixed(500)],
          isResale: true,
        }),
      ).toMatchObject({primaryText: '$15 resale', unitAmountCents: 1500});
    });

    it('prices resale from the first tier with a listing', () => {
      expect(
        getBuyerPricingSummary({
          ticketTiers: [
            {id: 'early', ...fixed(1000)},
            {id: 'door', ...fixed(2500)},
          ],
          soldOutTierIds: ['early'],
          isResale: true,
        }),
      ).toMatchObject({primaryText: '$25 resale', unitAmountCents: 2500});
    });

    it('keeps pricing resale from the first tier when it is stopped', () => {
      expect(
        getBuyerPricingSummary({
          ticketTiers: [stopped(range(1500, 4000)), fixed(500)],
          isResale: true,
        }),
      ).toMatchObject({primaryText: '$15 resale', unitAmountCents: 1500});
    });
  });

  describe('visibility', () => {
    it('hides prices when the caller cannot see pricing', () => {
      expect(
        getBuyerPricingSummary({
          ticketTiers: [fixed(2500)],
          canSeePrice: false,
        }),
      ).toEqual({
        kind: 'sign_in_required',
        primaryText: 'Sign in for pricing',
        ariaLabel: 'Sign in for ticket pricing',
        unitAmountCents: null,
        totalAmountCents: null,
      });
    });

    it('hides prices before resale copy', () => {
      expect(
        getBuyerPricingSummary({
          ticketTiers: [fixed(2500)],
          isResale: true,
          canSeePrice: false,
        }),
      ).toMatchObject({kind: 'sign_in_required'});
    });
  });
});

describe('vetted-only tiers', () => {
  const open = {id: 'open', ...fixed(2500)};
  const members = {id: 'members', ...fixed(1000)};
  const vip = {id: 'vip', ...fixed(9000)};

  it('leaves a locked tier out of the headline and the tier count', () => {
    expect(
      getBuyerPricingSummary({
        ticketTiers: [members, open, vip],
        lockedTierIds: ['members'],
      }),
    ).toMatchObject({
      kind: 'fixed',
      primaryText: '$25',
      secondaryText: '+1 more tier',
      unitAmountCents: 2500,
    });
  });

  it('says vetted only, with no price, when every tier is locked', () => {
    expect(
      getBuyerPricingSummary({
        ticketTiers: [members, vip],
        lockedTierIds: ['members', 'vip'],
      }),
    ).toEqual({
      kind: 'vetted_only',
      primaryText: 'Vetted only',
      ariaLabel: 'Tickets for vetted community members only',
      unitAmountCents: null,
      totalAmountCents: null,
    });
  });

  it('says vetted only when the open tiers are sold out but a locked one is on sale', () => {
    expect(
      getBuyerPricingSummary({
        ticketTiers: [open, members],
        soldOutTierIds: ['open'],
        lockedTierIds: ['members'],
      }).kind,
    ).toBe('vetted_only');
  });

  it('says vetted only when the open tiers are stopped but a locked one is on sale', () => {
    expect(
      getBuyerPricingSummary({
        ticketTiers: [{...open, salesStopped: true}, members],
        lockedTierIds: ['members'],
      }).kind,
    ).toBe('vetted_only');
  });

  // With no locked tier on sale, the unlocked tiers alone follow the rules
  // from before tier visibility: the first on-sale tier stays the headline.
  it('keeps the first unlocked on-sale tier when the locked tier is sold out too', () => {
    expect(
      getBuyerPricingSummary({
        ticketTiers: [open, members],
        soldOutTierIds: ['open', 'members'],
        lockedTierIds: ['members'],
      }),
    ).toMatchObject({
      kind: 'fixed',
      primaryText: '$25',
      secondaryText: undefined,
      unitAmountCents: 2500,
    });
  });

  it('keeps the unlocked price with sales ended when every tier is stopped', () => {
    expect(
      getBuyerPricingSummary({
        ticketTiers: [
          {...members, salesStopped: true},
          {...open, salesStopped: true},
        ],
        lockedTierIds: ['members'],
      }),
    ).toMatchObject({
      kind: 'fixed',
      primaryText: '$25',
      secondaryText: 'sales ended',
      ariaLabel: '$25 ticket price, sales ended',
      unitAmountCents: 2500,
    });
  });

  it('says vetted only when every tier is locked and none is on sale', () => {
    expect(
      getBuyerPricingSummary({
        ticketTiers: [members],
        soldOutTierIds: ['members'],
        lockedTierIds: ['members'],
      }).kind,
    ).toBe('vetted_only');
  });

  it('marks only the kinds with nothing to buy', () => {
    expect([...NOTHING_TO_BUY_PRICING_KINDS].sort()).toEqual([
      'none_on_sale',
      'vetted_only',
    ]);
  });

  it('says vetted only on resale when every tier is locked', () => {
    expect(
      getBuyerPricingSummary({
        ticketTiers: [members],
        lockedTierIds: ['members'],
        isResale: true,
      }).kind,
    ).toBe('vetted_only');
  });

  it('prices resale from a tier the viewer can buy', () => {
    expect(
      getBuyerPricingSummary({
        ticketTiers: [members, open],
        lockedTierIds: ['members'],
        isResale: true,
      }).primaryText,
    ).toBe('$25 resale');
  });

  it('hides prices for a signed-out viewer of a gated event before anything else', () => {
    expect(
      getBuyerPricingSummary({
        ticketTiers: [members],
        lockedTierIds: ['members'],
        canSeePrice: false,
      }).kind,
    ).toBe('sign_in_required');
  });
});

describe('getVettedOnlyTicketTierIds', () => {
  const tiers = [
    {id: 'open'},
    {id: 'members', visibility: 'public_viewable' as const},
    {id: 'secret', visibility: 'private' as const},
  ];

  it('lists the tiers that narrow a public event', () => {
    expect(getVettedOnlyTicketTierIds('public', tiers)).toEqual([
      'members',
      'secret',
    ]);
  });

  // The event itself gates buying, so its cards look as they did before
  // tier visibility existed: no tier is singled out as locked.
  it('lists nothing on a public_viewable event', () => {
    expect(getVettedOnlyTicketTierIds('public_viewable', tiers)).toEqual([]);
  });

  it('lists nothing on a private event', () => {
    expect(getVettedOnlyTicketTierIds('private', tiers)).toEqual([]);
  });
});
