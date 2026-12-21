import {describe, it, expect} from 'vitest';
import {
  getTicketTierMaxCents,
  MAX_TICKET_PRICE_CENTS,
} from '@shared/domain/ticket-tier';
import {
  amountToSliderValue,
  getSliderControlBounds,
  getTierAmountSlider,
  LOG_SLIDER_STEPS,
  sliderValueToAmount,
} from './tier-amount-slider';

describe('getTierAmountSlider', () => {
  it('slides a bounded range linearly across exactly its range', () => {
    expect(
      getTierAmountSlider({kind: 'range', minCents: 500, maxCents: 1000}),
    ).toEqual({scale: 'linear', minCents: 500, maxCents: 1000});
  });

  it('caps an open-ended range at three times the minimum', () => {
    expect(getTierAmountSlider({kind: 'range', minCents: 10000})).toEqual({
      scale: 'log',
      minCents: 10000,
      maxCents: 30000,
    });
  });

  it('gives an open-ended range at least a $200 ceiling', () => {
    expect(getTierAmountSlider({kind: 'range', minCents: 2500})).toEqual({
      scale: 'log',
      minCents: 2500,
      maxCents: 20000,
    });
  });

  it('slides a $0 open-ended range linearly up to $200', () => {
    expect(getTierAmountSlider({kind: 'range', minCents: 0})).toEqual({
      scale: 'linear',
      minCents: 0,
      maxCents: 20000,
    });
  });

  it('stretches an open-ended ceiling to reach the default', () => {
    expect(
      getTierAmountSlider({kind: 'range', minCents: 2500, defaultCents: 50000}),
    ).toEqual({scale: 'log', minCents: 2500, maxCents: 50000});
  });

  it('stretches an open-ended ceiling to reach a typed amount, in whole dollars', () => {
    expect(getTierAmountSlider({kind: 'range', minCents: 0}, 80050)).toEqual({
      scale: 'linear',
      minCents: 0,
      maxCents: 80100,
    });
  });

  it('never stretches past the per-ticket cap', () => {
    const slider = getTierAmountSlider({kind: 'range', minCents: 0}, 5_000_000);
    expect(slider.maxCents).toBe(
      getTicketTierMaxCents({kind: 'range', minCents: 0}),
    );
  });

  it('caps an open-ended ceiling from a high minimum at the per-ticket cap', () => {
    // Three times $9,000 would be $27,000.
    const slider = getTierAmountSlider({kind: 'range', minCents: 900_000});
    expect(slider.maxCents).toBe(MAX_TICKET_PRICE_CENTS);
    expect(
      getTierAmountSlider({kind: 'range', minCents: MAX_TICKET_PRICE_CENTS})
        .maxCents,
    ).toBe(MAX_TICKET_PRICE_CENTS);
  });

  it('ignores the reach on a bounded range', () => {
    expect(
      getTierAmountSlider({kind: 'range', minCents: 500, maxCents: 1000}, 9000),
    ).toEqual({scale: 'linear', minCents: 500, maxCents: 1000});
  });
});

describe('getSliderControlBounds', () => {
  it('uses whole dollars around the range for a linear slider', () => {
    expect(
      getSliderControlBounds({scale: 'linear', minCents: 550, maxCents: 1050}),
    ).toEqual({min: 5, max: 11});
  });

  it('uses positions for a log slider', () => {
    expect(
      getSliderControlBounds({scale: 'log', minCents: 2500, maxCents: 20000}),
    ).toEqual({min: 0, max: LOG_SLIDER_STEPS});
  });
});

describe('linear slider conversion', () => {
  const slider = getTierAmountSlider({
    kind: 'range',
    minCents: 500,
    maxCents: 1000,
  });

  it('maps whole dollars to cents and back', () => {
    expect(amountToSliderValue(slider, 700)).toBe(7);
    expect(sliderValueToAmount(slider, 7)).toBe(700);
  });

  it('rounds slider values to whole cents', () => {
    expect(sliderValueToAmount(slider, 8.333)).toBe(833);
  });

  it('draws an amount between dollars at the nearest dollar', () => {
    expect(amountToSliderValue(slider, 750)).toBe(8);
  });

  it('clamps amounts outside the range to its ends', () => {
    expect(amountToSliderValue(slider, 100)).toBe(5);
    expect(amountToSliderValue(slider, 500000)).toBe(10);
    expect(sliderValueToAmount(slider, 2)).toBe(500);
    expect(sliderValueToAmount(slider, 40)).toBe(1000);
  });

  describe('with a minimum in cents', () => {
    // $12.50-$30 with a $20 default.
    const cents = getTierAmountSlider({
      kind: 'range',
      minCents: 1250,
      maxCents: 3000,
      defaultCents: 2000,
    });

    it('steps through whole dollars', () => {
      expect(getSliderControlBounds(cents)).toEqual({min: 12, max: 30});
      expect(sliderValueToAmount(cents, 13)).toBe(1300);
      expect(sliderValueToAmount(cents, 20)).toBe(2000);
    });

    it('keeps the bottom step at the minimum', () => {
      expect(sliderValueToAmount(cents, 12)).toBe(1250);
      expect(amountToSliderValue(cents, 1250)).toBe(12);
    });

    it('draws the default where it is', () => {
      expect(amountToSliderValue(cents, 2000)).toBe(20);
    });
  });
});

describe('log slider conversion', () => {
  const slider = getTierAmountSlider({kind: 'range', minCents: 2500});

  it('maps the ends exactly to the bounds', () => {
    expect(sliderValueToAmount(slider, 0)).toBe(2500);
    expect(sliderValueToAmount(slider, LOG_SLIDER_STEPS)).toBe(20000);
    expect(amountToSliderValue(slider, 2500)).toBe(0);
    expect(amountToSliderValue(slider, 20000)).toBe(LOG_SLIDER_STEPS);
  });

  it('clamps amounts outside the slider range to its ends', () => {
    expect(amountToSliderValue(slider, 100)).toBe(0);
    expect(amountToSliderValue(slider, 500000)).toBe(LOG_SLIDER_STEPS);
  });

  it('places the geometric midpoint at the middle position', () => {
    // sqrt(25 * 200) = 70.71
    expect(amountToSliderValue(slider, 7071)).toBe(50);
    expect(sliderValueToAmount(slider, 50)).toBe(7100);
  });

  it('rounds middle positions to whole dollars', () => {
    for (let position = 1; position < LOG_SLIDER_STEPS; position++) {
      expect(sliderValueToAmount(slider, position) % 100).toBe(0);
    }
  });

  it('never rounds below a fractional minimum', () => {
    // $0.10 * (200 / 0.10)^(1/100) = $0.108, which rounds to $0.
    const tiny = getTierAmountSlider({kind: 'range', minCents: 10});
    expect(sliderValueToAmount(tiny, 1)).toBe(10);
  });

  it('is monotonic', () => {
    let previous = 0;
    for (let position = 0; position <= LOG_SLIDER_STEPS; position++) {
      const amount = sliderValueToAmount(slider, position);
      expect(amount).toBeGreaterThanOrEqual(previous);
      previous = amount;
    }
  });
});
