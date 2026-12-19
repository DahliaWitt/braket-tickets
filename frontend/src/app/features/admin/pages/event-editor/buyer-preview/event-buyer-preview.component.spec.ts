import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {provideZonelessChangeDetection} from '@angular/core';
import {beforeEach, describe, expect, it} from 'vitest';
import {
  EventBuyerPreviewComponent,
  startingThumbPercent,
  type BuyerPreviewTier,
} from './event-buyer-preview.component';
import {EventBuyerPreviewHarness} from './event-buyer-preview.component.harness';

const TIERS: BuyerPreviewTier[] = [
  {
    key: 'regular',
    tier: {
      id: 'regular',
      name: 'Regular',
      description: 'Standard admission',
      pricing: {kind: 'fixed', priceCents: 2500},
    },
  },
  {
    key: 'supporter',
    tier: {
      id: 'supporter',
      name: 'Supporter',
      details: 'Helps cover costs.',
      pricing: {kind: 'range', minCents: 6000},
    },
  },
  {
    key: 'new-1',
    tier: {
      name: 'Community',
      pricing: {kind: 'range', minCents: 2000, maxCents: 10000},
      limit: 20,
    },
  },
];

describe('EventBuyerPreviewComponent', () => {
  let fixture: ComponentFixture<EventBuyerPreviewComponent>;
  let harness: EventBuyerPreviewHarness;
  let opened: string[];

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [EventBuyerPreviewComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();

    fixture = TestBed.createComponent(EventBuyerPreviewComponent);
    fixture.componentRef.setInput('tiers', TIERS);
    fixture.componentRef.setInput('eventTitle', 'warehouse night');
    opened = [];
    fixture.componentInstance.openTier.subscribe((key) => opened.push(key));
    harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      EventBuyerPreviewHarness,
    );
    await fixture.whenStable();
  });

  it('draws every tier with the checkout card, in order', async () => {
    expect(await harness.getTierNames()).toEqual([
      'Regular',
      'Supporter',
      'Community',
    ]);
    expect(await harness.getEventTitle()).toBe('warehouse night');
  });

  it('falls back to "untitled event" for a blank title', async () => {
    fixture.componentRef.setInput('eventTitle', '   ');
    await fixture.whenStable();
    expect(await harness.getEventTitle()).toBe('untitled event');
  });

  it('preselects the first available tier when no tier is open', async () => {
    expect(await harness.getSelectedTierName()).toBe('Regular');
    expect(await harness.getTotal()).toBe('$25.00');
    expect(await harness.getAmountText()).toBeNull();
  });

  it('shows the open tier as selected, with the amount stand-in for a range', async () => {
    fixture.componentRef.setInput('selectedKey', 'supporter');
    await fixture.whenStable();

    expect(await harness.getSelectedTierName()).toBe('Supporter');
    expect(await harness.getTotal()).toBe('$60.00');
    expect(await harness.getAmountText()).toContain('$60.00');
    const [, supporter] = await harness.getTiers();
    expect(await supporter.getDetails()).toBe('Helps cover costs.');
  });

  it("starts a range at the organizer's default, as checkout does", async () => {
    fixture.componentRef.setInput('tiers', [
      TIERS[0],
      {
        key: 'new-1',
        tier: {
          name: 'Community',
          pricing: {
            kind: 'range',
            minCents: 2000,
            maxCents: 10000,
            defaultCents: 4500,
          },
        },
      },
    ]);
    fixture.componentRef.setInput('selectedKey', 'new-1');
    await fixture.whenStable();

    expect(await harness.getTotal()).toBe('$45.00');
    expect(await harness.getAmountText()).toContain('$45.00');
  });

  it('tells screen readers the range and the starting amount', async () => {
    fixture.componentRef.setInput('tiers', [
      {
        key: 'bounded',
        tier: {
          name: 'Community',
          pricing: {
            kind: 'range',
            minCents: 2500,
            maxCents: 10000,
            defaultCents: 4000,
          },
        },
      },
      {
        key: 'open',
        tier: {name: 'Supporter', pricing: {kind: 'range', minCents: 6000}},
      },
    ]);
    fixture.componentRef.setInput('selectedKey', 'bounded');
    await fixture.whenStable();
    expect(await harness.getAmountText()).toBe(
      'buyers choose $25.00 to $100.00, starting at $40.00',
    );

    fixture.componentRef.setInput('selectedKey', 'open');
    await fixture.whenStable();
    expect(await harness.getAmountText()).toBe(
      'buyers choose $60.00 or more, starting at $60.00',
    );
  });

  it('places the slider thumb where the starting amount sits', () => {
    const range = (defaultCents?: number) => ({
      name: 'Community',
      pricing: {
        kind: 'range' as const,
        minCents: 2000,
        maxCents: 10000,
        ...(defaultCents !== undefined ? {defaultCents} : {}),
      },
    });
    expect(startingThumbPercent(range())).toBe(0);
    expect(startingThumbPercent(range(6000))).toBe(50);
    expect(startingThumbPercent(range(10000))).toBe(100);
    expect(
      startingThumbPercent({
        name: 'Regular',
        pricing: {kind: 'fixed', priceCents: 2500},
      }),
    ).toBe(0);
  });

  it('draws the thumb where the starting amount sits', async () => {
    fixture.componentRef.setInput('tiers', [
      {
        key: 'mid',
        tier: {
          name: 'Community',
          pricing: {
            kind: 'range',
            minCents: 2000,
            maxCents: 10000,
            defaultCents: 6000,
          },
        },
      },
    ]);
    await fixture.whenStable();
    expect(await harness.getAmountThumbLeft()).toContain(' 50%');

    fixture.componentRef.setInput('tiers', [
      {
        key: 'low',
        tier: {
          name: 'Community',
          pricing: {kind: 'range', minCents: 2000, maxCents: 10000},
        },
      },
    ]);
    await fixture.whenStable();
    expect(await harness.getAmountThumbLeft()).toContain(' 0%');
  });

  it('does not show an open tier buyers cannot pick as payable', async () => {
    fixture.componentRef.setInput('tiers', [
      TIERS[0],
      {...TIERS[2], tier: {...TIERS[2].tier, salesStopped: true}},
    ]);
    fixture.componentRef.setInput('selectedKey', 'new-1');
    await fixture.whenStable();
    expect(await harness.getSelectedTierName()).toBe('Community');
    expect(await harness.getAmountText()).toBeNull();
    expect(await harness.getTotal()).toBe('not for sale');

    fixture.componentRef.setInput('tiers', [
      {...TIERS[0], tier: {...TIERS[0].tier, limit: 10}},
    ]);
    fixture.componentRef.setInput('tierStats', {
      regular: {soldCount: 10, canRemove: false},
    });
    fixture.componentRef.setInput('selectedKey', 'regular');
    await fixture.whenStable();
    expect(await harness.getSelectedTierName()).toBe('Regular');
    expect(await harness.getTotal()).toBe('not for sale');
  });

  it('asks for a price fix instead of showing a reversed range', async () => {
    fixture.componentRef.setInput('tiers', [
      TIERS[0],
      {
        key: 'reversed',
        tier: {
          name: 'Community',
          pricing: {kind: 'range', minCents: 6000, maxCents: 4000},
        },
      },
    ]);
    fixture.componentRef.setInput('selectedKey', 'reversed');
    await fixture.whenStable();

    expect(await harness.getSelectedTierName()).toBe('Community');
    expect(await harness.getAmountText()).toBeNull();
    expect(await harness.getPriceNote()).toBe(
      'this price needs fixing in the editor before buyers can pick it.',
    );
    expect(await harness.getTotal()).toBe('fix the price');

    await harness.clickTier('Community');
    expect(opened).toEqual(['reversed']);
  });

  it('labels a reversed range card as needing a fix, open or not', async () => {
    fixture.componentRef.setInput('tiers', [
      TIERS[0],
      {
        key: 'reversed',
        tier: {
          name: 'Community',
          pricing: {kind: 'range', minCents: 6000, maxCents: 4000},
        },
      },
    ]);
    fixture.componentRef.setInput('selectedKey', 'reversed');
    await fixture.whenStable();

    const [regular, reversed] = await harness.getTiers();
    expect(await reversed.getPriceText()).toBe('fix price');
    expect(await reversed.getPriceLabel()).toBeNull();
    expect(await regular.getPriceText()).not.toBe('fix price');

    fixture.componentRef.setInput('selectedKey', TIERS[0].key);
    await fixture.whenStable();
    expect(await reversed.getPriceText()).toBe('fix price');
  });

  it('holds no form control, so nothing in it can submit or pay', async () => {
    fixture.componentRef.setInput('selectedKey', 'supporter');
    await fixture.whenStable();
    expect(await harness.hasFormControls()).toBe(false);
  });

  it('emits the draft key of a clicked tier, ignoring name case', async () => {
    await harness.clickTier('COMMUNITY');
    expect(opened).toEqual(['new-1']);
  });

  it('shows a stopped tier as checkout does and skips it for preselection', async () => {
    fixture.componentRef.setInput('tiers', [
      {...TIERS[0], tier: {...TIERS[0].tier, salesStopped: true}},
      TIERS[1],
    ]);
    await fixture.whenStable();

    const [regular] = await harness.getTiers();
    expect(await regular.isSalesStopped()).toBe(true);
    expect(await regular.isPriceStruckThrough()).toBe(true);
    expect(await harness.getSelectedTierName()).toBe('Supporter');
  });

  it('explains that a stopped tier reads "sales ended" to buyers, only when one is stopped', async () => {
    expect(await harness.getStoppedNote()).toBeNull();

    fixture.componentRef.setInput('tiers', [
      {...TIERS[0], tier: {...TIERS[0].tier, salesStopped: true}},
      TIERS[1],
    ]);
    await fixture.whenStable();
    expect(await harness.getStoppedNote()).toBe(
      'buyers see a tier with sales stopped as "sales ended".',
    );
  });

  it('still opens a stopped tier, and highlights it once open', async () => {
    fixture.componentRef.setInput('tiers', [
      {...TIERS[0], tier: {...TIERS[0].tier, salesStopped: true}},
      TIERS[1],
    ]);
    await fixture.whenStable();

    const [regular] = await harness.getTiers();
    expect(await regular.isDisabled()).toBe(false);
    await harness.clickTier('Regular');
    expect(opened).toEqual(['regular']);

    fixture.componentRef.setInput('selectedKey', 'regular');
    await fixture.whenStable();
    expect(await harness.getSelectedTierName()).toBe('Regular');
    expect(await regular.isSalesStopped()).toBe(true);
  });

  it('marks a saved tier sold out once its sold count reaches the limit', async () => {
    fixture.componentRef.setInput('tiers', [
      {...TIERS[0], tier: {...TIERS[0].tier, limit: 10}},
    ]);
    fixture.componentRef.setInput('tierStats', {
      regular: {soldCount: 10, canRemove: false},
    });
    await fixture.whenStable();

    const [regular] = await harness.getTiers();
    expect(await regular.isSoldOut()).toBe(true);
    expect(await harness.getTotal()).toBe('$0.00');
  });

  describe('preview as', () => {
    /** Regular follows the event, Supporter is vetted-to-buy, Community private. */
    const RESTRICTED: BuyerPreviewTier[] = [
      TIERS[0],
      {...TIERS[1], tier: {...TIERS[1].tier, visibility: 'public_viewable'}},
      {...TIERS[2], tier: {...TIERS[2].tier, visibility: 'private'}},
    ];

    beforeEach(async () => {
      fixture.componentRef.setInput('tiers', RESTRICTED);
      fixture.componentRef.setInput('eventVisibility', 'public');
      await fixture.whenStable();
    });

    it('offers both audiences, starting as a vetted user', async () => {
      expect(await harness.getAudienceLabels()).toEqual([
        'vetted user',
        'not vetted',
      ]);
      expect(await harness.getAudience()).toBe('vetted user');
      expect(await (await harness.getAudienceSwitch()).getRole()).toBe(
        'radiogroup',
      );
    });

    it('shows a vetted user every tier, marking the ones that narrow the event', async () => {
      expect(await harness.getTierAccess()).toEqual([
        {name: 'Regular', access: 'none'},
        {name: 'Supporter', access: 'granted'},
        {name: 'Community', access: 'granted'},
      ]);
      expect(await harness.getAudienceNote()).toBeNull();
    });

    it('shows everyone else the vetted-to-buy tier locked and drops the private one', async () => {
      await harness.setAudience('not vetted');
      expect(fixture.componentInstance.audience()).toBe('unvetted');
      expect(await harness.getTierAccess()).toEqual([
        {name: 'Regular', access: 'none'},
        {name: 'Supporter', access: 'locked'},
      ]);
      expect(await harness.getAudienceNote()).toBe(
        'they see a publicly viewable tier but cannot buy it until they are vetted. hidden from them: Community.',
      );
    });

    it('preselects and totals only a tier this audience could pick', async () => {
      fixture.componentRef.setInput('tiers', [RESTRICTED[1], RESTRICTED[0]]);
      await fixture.whenStable();
      expect(await harness.getSelectedTierName()).toBe('Supporter');
      expect(await harness.getTotal()).toBe('$60.00');

      await harness.setAudience('not vetted');
      expect(await harness.getSelectedTierName()).toBe('Regular');
      expect(await harness.getTotal()).toBe('$25.00');
    });

    it('highlights an open locked tier but totals nothing for it', async () => {
      await harness.setAudience('not vetted');
      fixture.componentRef.setInput('selectedKey', 'supporter');
      await fixture.whenStable();
      expect(await harness.getSelectedTierName()).toBe('Supporter');
      expect(await harness.getTotal()).toBe('$0.00');
    });

    it('still opens a locked tier in the editor', async () => {
      await harness.setAudience('not vetted');
      await harness.clickTier('Supporter');
      expect(opened).toEqual(['supporter']);
    });

    it('says when nothing is left for people who are not vetted', async () => {
      fixture.componentRef.setInput('tiers', [RESTRICTED[2]]);
      await harness.setAudience('not vetted');
      expect(await harness.getTierNames()).toEqual([]);
      expect(await harness.getEmptyText()).toBe(
        'no tiers for people who are not vetted.',
      );
      expect(await harness.getTotal()).toBe('$0.00');
    });

    it('on a publicly viewable event, locks every tier they see', async () => {
      fixture.componentRef.setInput('eventVisibility', 'public_viewable');
      await harness.setAudience('not vetted');
      expect(await harness.getTierAccess()).toEqual([
        {name: 'Regular', access: 'locked'},
        {name: 'Supporter', access: 'locked'},
      ]);
      expect(await harness.getAudienceNote()).toBe(
        'people who are not vetted can see this event but cannot buy any tier. hidden from them: Community.',
      );
      expect(await harness.getTotal()).toBe('$0.00');

      await harness.setAudience('vetted user');
      expect(await harness.getTierAccess()).toEqual([
        {name: 'Regular', access: 'none'},
        {name: 'Supporter', access: 'none'},
        {name: 'Community', access: 'granted'},
      ]);
    });

    it('on a private event, shows everyone else nothing at all', async () => {
      fixture.componentRef.setInput('eventVisibility', 'private');
      await harness.setAudience('not vetted');
      expect(await harness.getTierNames()).toEqual([]);
      expect(await harness.getEmptyText()).toBe(
        'people who are not vetted cannot see this event at all.',
      );
      expect(await harness.getAudienceNote()).toBeNull();
    });
  });
});
