import {describe, it, expect, beforeEach} from 'vitest';
import {TestBed, type ComponentFixture} from '@angular/core/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {
  ChangeDetectionStrategy,
  Component,
  provideZonelessChangeDetection,
  signal,
} from '@angular/core';
import type {TicketTierInput} from '@shared/domain/ticket-tier';
import {
  BraTicketTierOptionComponent,
  type TicketTierVettedAccess,
} from './ticket-tier-option.component';
import {BraTicketTierOptionHarness} from './ticket-tier-option.component.harness';

const FIXED: TicketTierInput = {
  id: 'regular',
  name: 'Regular',
  pricing: {kind: 'fixed', priceCents: 2500},
};
const OPEN_RANGE: TicketTierInput = {
  id: 'supporter',
  name: 'Supporter',
  description: 'Help us make events sustainable',
  details: 'Completely optional, no perks.',
  pricing: {kind: 'range', minCents: 6000},
};
const BOUNDED_RANGE: TicketTierInput = {
  id: 'community',
  name: 'Community',
  pricing: {kind: 'range', minCents: 2000, maxCents: 10000},
};

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BraTicketTierOptionComponent],
  template: `
    <bra-ticket-tier-option
      [tier]="tier()"
      [selected]="selected()"
      [soldOut]="soldOut()"
      [salesStopped]="salesStopped()"
      [vettedAccess]="vettedAccess()"
      [disabled]="disabled()"
      [activatableWhenUnavailable]="activatable()"
      [priceOverride]="priceOverride()"
      testIdPrefix="checkout-tier"
      (selectTier)="picked.set($event.id ?? null)"
    >
      @if (project()) {
        <span>projected amount picker</span>
      }
    </bra-ticket-tier-option>
  `,
})
class TestHostComponent {
  readonly tier = signal<TicketTierInput>(FIXED);
  readonly selected = signal(false);
  readonly soldOut = signal(false);
  readonly salesStopped = signal(false);
  readonly vettedAccess = signal<TicketTierVettedAccess>('none');
  readonly disabled = signal(false);
  readonly activatable = signal(false);
  readonly priceOverride = signal<string | undefined>(undefined);
  readonly project = signal(true);
  readonly picked = signal<string | null>(null);
}

describe('BraTicketTierOptionComponent', () => {
  let fixture: ComponentFixture<TestHostComponent>;
  let host: TestHostComponent;
  let harness: BraTicketTierOptionHarness;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      imports: [TestHostComponent],
      providers: [provideZonelessChangeDetection()],
    });
    fixture = TestBed.createComponent(TestHostComponent);
    host = fixture.componentInstance;
    await fixture.whenStable();
    harness = await TestbedHarnessEnvironment.loader(fixture).getHarness(
      BraTicketTierOptionHarness,
    );
  });

  async function set(update: (h: TestHostComponent) => void): Promise<void> {
    update(host);
    await fixture.whenStable();
  }

  describe('price column', () => {
    it('shows a fixed price with cents and no label', async () => {
      expect(await harness.getName()).toBe('Regular');
      expect(await harness.getPriceText()).toBe('$25.00');
      expect(await harness.getPriceLabel()).toBeNull();
    });

    it('shows the override text instead of the price, with no label', async () => {
      await set((h) => {
        h.tier.set(BOUNDED_RANGE);
        h.priceOverride.set('fix price');
      });
      expect(await harness.getPriceText()).toBe('fix price');
      expect(await harness.getPriceLabel()).toBeNull();
    });

    it('shows a bounded range as a sliding scale with the range below', async () => {
      await set((h) => h.tier.set(BOUNDED_RANGE));
      expect(await harness.getPriceText()).toBe('Sliding Scale');
      expect(await harness.getPriceLabel()).toBe('$20-$100');
    });
  });

  describe('subtext and note', () => {
    it('shows the subtext only when the tier has one', async () => {
      expect(await harness.getDescription()).toBeNull();
      await set((h) => h.tier.set(OPEN_RANGE));
      expect(await harness.getDescription()).toBe(
        'Help us make events sustainable',
      );
    });

    it('shows the longer note only while selected', async () => {
      await set((h) => h.tier.set(OPEN_RANGE));
      expect(await harness.getDetails()).toBeNull();

      await set((h) => h.selected.set(true));
      expect(await harness.getDetails()).toBe('Completely optional, no perks.');
    });
  });

  describe('projected content', () => {
    it('renders projected content only while selected', async () => {
      expect(await harness.getPanelText()).toBeNull();

      await set((h) => h.selected.set(true));
      expect(await harness.getPanelText()).toBe('projected amount picker');

      await set((h) => h.selected.set(false));
      expect(await harness.getPanelText()).toBeNull();
    });
  });

  describe('spacing above the panel', () => {
    const NOTE_ONLY: TicketTierInput = {
      ...FIXED,
      details: 'Doors at nine.',
    };

    it('pulls a note up under the name when the tier has no subtext', async () => {
      await set((h) => {
        h.tier.set(NOTE_ONLY);
        h.project.set(false);
        h.selected.set(true);
      });
      expect(await harness.getDescription()).toBeNull();
      expect(await harness.getDetails()).toBe('Doors at nine.');
      expect(await harness.isHeaderTightToPanel()).toBe(true);
    });

    it('keeps the full bottom padding when the panel has nothing in it', async () => {
      await set((h) => {
        h.project.set(false);
        h.selected.set(true);
      });
      expect(await harness.getPanelText()).toBe('');
      expect(await harness.isHeaderTightToPanel()).toBe(false);
    });

    it('keeps the full bottom padding while unselected', async () => {
      await set((h) => h.tier.set(NOTE_ONLY));
      expect(await harness.isHeaderTightToPanel()).toBe(false);
    });
  });

  describe('selection', () => {
    it('reflects the selected state through aria-pressed', async () => {
      expect(await harness.isSelected()).toBe(false);
      await set((h) => h.selected.set(true));
      expect(await harness.isSelected()).toBe(true);
    });

    it('emits the tier when clicked', async () => {
      await harness.click();
      expect(host.picked()).toBe('regular');
    });

    it('does not emit while disabled', async () => {
      await set((h) => h.disabled.set(true));
      expect(await harness.isDisabled()).toBe(true);
      expect(await harness.getUnavailableText()).toBeNull();
      await harness.click();
      expect(host.picked()).toBeNull();
    });

    it('shows the hand cursor so the card reads as clickable', async () => {
      expect(await harness.hasPointerCursor()).toBe(true);
    });

    it('has a hover state while clickable, selected or not', async () => {
      expect(await harness.hasHoverState()).toBe(true);
      await set((h) => h.selected.set(true));
      expect(await harness.hasHoverState()).toBe(true);
    });

    it('drops the hover state while disabled', async () => {
      await set((h) => h.disabled.set(true));
      expect(await harness.hasHoverState()).toBe(false);
    });

    it('uses the test id prefix and tier id on the button', async () => {
      expect(await harness.getTestId()).toBe('checkout-tier-regular');
    });

    it('can be focused with the keyboard', async () => {
      await harness.focus();
      expect(await harness.isFocused()).toBe(true);
    });
  });

  describe('unavailable tiers', () => {
    it('marks a sold-out tier and blocks it', async () => {
      await set((h) => h.soldOut.set(true));
      expect(await harness.isSoldOut()).toBe(true);
      expect(await harness.getUnavailableText()).toBe('Sold Out');
      expect(await harness.isPriceStruckThrough()).toBe(true);
      expect(await harness.isDisabled()).toBe(true);
      expect(await harness.hasHoverState()).toBe(false);
      await harness.click();
      expect(host.picked()).toBeNull();
    });

    it('marks a stopped tier as sales ended and blocks it', async () => {
      await set((h) => h.salesStopped.set(true));
      expect(await harness.isSalesStopped()).toBe(true);
      expect(await harness.isSoldOut()).toBe(false);
      expect(await harness.getUnavailableText()).toBe('Sales ended');
      expect(await harness.isDisabled()).toBe(true);
      await harness.click();
      expect(host.picked()).toBeNull();
    });

    it('dims with token colors, not opacity, so its labels keep AA contrast', async () => {
      expect(await harness.isDimmed()).toBe(false);
      expect(await harness.hasMutedText()).toBe(false);

      for (const mark of [
        (h: TestHostComponent) => h.soldOut.set(true),
        (h: TestHostComponent) => h.salesStopped.set(true),
        (h: TestHostComponent) => h.disabled.set(true),
      ]) {
        await set((h) => {
          h.soldOut.set(false);
          h.salesStopped.set(false);
          h.disabled.set(false);
          mark(h);
        });
        expect(await harness.isDimmed()).toBe(true);
        expect(await harness.usesOpacity()).toBe(false);
        expect(await harness.hasMutedText()).toBe(true);
        // Only a locked tier lightens its price further.
        expect(await harness.isPriceLighterThanName()).toBe(false);
      }
    });

    it('keeps the selected colour on a dimmed tier that is selected', async () => {
      await set((h) => {
        h.activatable.set(true);
        h.salesStopped.set(true);
        h.selected.set(true);
      });
      expect(await harness.isDimmed()).toBe(true);
      expect(await harness.usesOpacity()).toBe(false);
      expect(await harness.hasMutedText()).toBe(false);
    });

    it('says sales ended when a tier is both stopped and sold out', async () => {
      await set((h) => {
        h.salesStopped.set(true);
        h.soldOut.set(true);
      });
      expect(await harness.getUnavailableText()).toBe('Sales ended');
      expect(await harness.isSoldOut()).toBe(false);
    });
  });

  describe('activatable when unavailable', () => {
    it('keeps a stopped tier marked but clickable', async () => {
      await set((h) => {
        h.activatable.set(true);
        h.salesStopped.set(true);
      });
      expect(await harness.getUnavailableText()).toBe('Sales ended');
      expect(await harness.isPriceStruckThrough()).toBe(true);
      expect(await harness.isDisabled()).toBe(false);
      expect(await harness.hasHoverState()).toBe(true);
      await harness.click();
      expect(host.picked()).toBe('regular');
    });

    it('keeps a sold-out tier marked but clickable', async () => {
      await set((h) => {
        h.activatable.set(true);
        h.soldOut.set(true);
      });
      expect(await harness.getUnavailableText()).toBe('Sold Out');
      expect(await harness.isDisabled()).toBe(false);
      await harness.click();
      expect(host.picked()).toBe('regular');
    });

    it('still honours disabled', async () => {
      await set((h) => {
        h.activatable.set(true);
        h.salesStopped.set(true);
        h.disabled.set(true);
      });
      expect(await harness.isDisabled()).toBe(true);
      await harness.click();
      expect(host.picked()).toBeNull();
    });
  });

  describe('vetted-only tiers', () => {
    it('shows no vetted marker on a tier open to everyone', async () => {
      expect(await harness.isVettedLocked()).toBe(false);
      expect(await harness.isVettedGranted()).toBe(false);
      expect(await harness.hasDashedBorder()).toBe(false);
      expect(await harness.hasStrongEdge()).toBe(false);
    });

    it('shows a locked tier with its plain price and a reason, and blocks it', async () => {
      await set((h) => h.vettedAccess.set('locked'));
      expect(await harness.isVettedLocked()).toBe(true);
      expect(await harness.getUnavailableText()).toBe('vetted only');
      expect(await harness.getPriceText()).toBe('$25.00');
      expect(await harness.isPriceStruckThrough()).toBe(false);
      // Lighter than the name, so a locked rate (a free one especially) does
      // not read as one the buyer can take.
      expect(await harness.isPriceLighterThanName()).toBe(true);
      expect(await harness.isDimmed()).toBe(true);
      expect(await harness.usesOpacity()).toBe(false);
      expect(await harness.hasDashedBorder()).toBe(true);
      // Dashed plus a stronger edge, so the state survives dark mode and
      // does not rest on color alone.
      expect(await harness.hasStrongEdge()).toBe(true);
      expect(await harness.isDisabled()).toBe(true);
      expect(await harness.hasHoverState()).toBe(false);
      await harness.click();
      expect(host.picked()).toBeNull();
    });

    it('keeps a locked tier in the tab order and names the reason in its label', async () => {
      await set((h) => h.vettedAccess.set('locked'));
      expect(await harness.isNativelyDisabled()).toBe(false);
      await harness.focus();
      expect(await harness.isFocused()).toBe(true);
      const label = await harness.getButtonText();
      expect(label).toContain('Regular');
      expect(label).toContain('$25.00');
      expect(label).toContain('vetted only');
      expect(await harness.getVettedLockedScreenReaderText()).toBe(
        ', not available to you: this rate is for vetted community members',
      );
    });

    it('keeps the selected edge on a selected locked tier', async () => {
      await set((h) => {
        h.vettedAccess.set('locked');
        h.selected.set(true);
      });
      expect(await harness.hasStrongEdge()).toBe(false);
    });

    it('takes a locked tier out of the tab order while checkout is disabled', async () => {
      await set((h) => {
        h.vettedAccess.set('locked');
        h.disabled.set(true);
      });
      expect(await harness.isNativelyDisabled()).toBe(true);
    });

    it('says sold out or sales ended over vetted only', async () => {
      await set((h) => {
        h.vettedAccess.set('locked');
        h.soldOut.set(true);
      });
      expect(await harness.getUnavailableText()).toBe('Sold Out');
      expect(await harness.isVettedLocked()).toBe(false);
      expect(await harness.isPriceStruckThrough()).toBe(true);
      expect(await harness.isPriceLighterThanName()).toBe(false);
      expect(await harness.isNativelyDisabled()).toBe(true);

      await set((h) => h.salesStopped.set(true));
      expect(await harness.getUnavailableText()).toBe('Sales ended');
    });

    it('marks a granted tier for vetted members and lets it be picked', async () => {
      await set((h) => h.vettedAccess.set('granted'));
      expect(await harness.isVettedGranted()).toBe(true);
      // Same words as the locked marker (one vocabulary); the icon and the
      // card's state tell the two apart, and screen readers hear which.
      expect(await harness.getVettedGrantedText()).toBe('vetted only');
      expect(await harness.getVettedGrantedScreenReaderText()).toBe(
        ', you qualify for this rate',
      );
      expect(await harness.isVettedLocked()).toBe(false);
      expect(await harness.isDimmed()).toBe(false);
      expect(await harness.isPriceLighterThanName()).toBe(false);
      expect(await harness.isDisabled()).toBe(false);
      expect(await harness.hasDashedBorder()).toBe(false);
      await harness.click();
      expect(host.picked()).toBe('regular');
    });

    it('keeps the granted marker on a granted tier that sold out', async () => {
      await set((h) => {
        h.vettedAccess.set('granted');
        h.soldOut.set(true);
      });
      expect(await harness.isVettedGranted()).toBe(true);
      expect(await harness.getUnavailableText()).toBe('Sold Out');
    });

    it('lets the organizer preview open a locked tier', async () => {
      await set((h) => {
        h.vettedAccess.set('locked');
        h.activatable.set(true);
      });
      expect(await harness.isVettedLocked()).toBe(true);
      expect(await harness.isDisabled()).toBe(false);
      await harness.click();
      expect(host.picked()).toBe('regular');
    });
  });
});
