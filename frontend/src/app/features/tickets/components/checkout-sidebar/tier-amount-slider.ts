import {
  getTicketTierMaxCents,
  getTicketTierStartingCents,
  type TicketTierPricing,
} from '@shared/domain/ticket-tier';

type RangePricing = Extract<TicketTierPricing, {kind: 'range'}>;

/** Fallback base for an open-ended range that starts at $0. */
const OPEN_ENDED_FALLBACK_BASE_CENTS = 4000;
/** An open-ended slider always reaches at least this far. */
const OPEN_ENDED_MIN_CEILING_CENTS = 20000;
/** Discrete positions on the logarithmic slider. */
export const LOG_SLIDER_STEPS = 100;

/**
 * How the amount slider for a range tier maps to cents.
 *
 * - `linear`: slider values are dollars from `minCents` to `maxCents`.
 * - `log`: slider values are positions 0..{@link LOG_SLIDER_STEPS}, spread
 *   logarithmically from `minCents` to `maxCents`, so small amounts near the
 *   minimum stay easy to pick on a wide open-ended range.
 */
export interface TierAmountSlider {
  scale: 'linear' | 'log';
  minCents: number;
  maxCents: number;
}

/**
 * Slider bounds for a range tier. A bounded range slides across exactly its
 * range, so the slider never offers an amount the backend rejects. An
 * open-ended range has no maximum, so the slider stops at three times the
 * minimum or $200, whichever is higher, stretched to reach the tier's
 * default and `reachCents` (an amount the buyer typed) so neither pins the
 * thumb at the end and gets lost on the next touch. It never passes the
 * per-ticket cap.
 */
export function getTierAmountSlider(
  pricing: RangePricing,
  reachCents = 0,
): TierAmountSlider {
  if (pricing.maxCents !== undefined) {
    return {
      scale: 'linear',
      minCents: pricing.minCents,
      maxCents: pricing.maxCents,
    };
  }

  const base =
    pricing.minCents > 0 ? pricing.minCents : OPEN_ENDED_FALLBACK_BASE_CENTS;
  const ceiling = Math.max(
    base * 3,
    OPEN_ENDED_MIN_CEILING_CENTS,
    getTicketTierStartingCents(pricing),
    reachCents,
  );
  return {
    // A log scale needs a positive start; a $0 open-ended range slides linearly.
    scale: pricing.minCents > 0 ? 'log' : 'linear',
    minCents: pricing.minCents,
    // Whole dollars, so the linear grid ends on a step.
    maxCents: Math.min(
      Math.ceil(ceiling / 100) * 100,
      getTicketTierMaxCents(pricing),
    ),
  };
}

/**
 * Bounds of the `z-slider` control, in its own units. A linear slider steps
 * in whole dollars from the dollar at or below the minimum, so a range like
 * $12.50-$30 can still land on $13, $20, and so on; the ends clamp back to
 * the range in {@link sliderValueToAmount}.
 */
export function getSliderControlBounds(slider: TierAmountSlider): {
  min: number;
  max: number;
} {
  return slider.scale === 'log'
    ? {min: 0, max: LOG_SLIDER_STEPS}
    : {
        min: Math.floor(slider.minCents / 100),
        max: Math.ceil(slider.maxCents / 100),
      };
}

/** Slider control value for an amount in cents. */
export function amountToSliderValue(
  slider: TierAmountSlider,
  amountCents: number,
): number {
  const {minCents, maxCents} = slider;
  if (slider.scale === 'linear') {
    // Always a point on the control's whole-dollar grid inside its bounds:
    // z-slider draws anything outside them at its default, and snaps an
    // off-grid value to the next step, which would draw $12.50 at $13.
    const {min, max} = getSliderControlBounds(slider);
    if (amountCents <= minCents) return min;
    if (amountCents >= maxCents) return max;
    return Math.min(max, Math.max(min, Math.round(amountCents / 100)));
  }

  if (amountCents <= minCents) return 0;
  if (amountCents >= maxCents) return LOG_SLIDER_STEPS;
  return Math.round(
    (LOG_SLIDER_STEPS * Math.log(amountCents / minCents)) /
      Math.log(maxCents / minCents),
  );
}

/**
 * Amount in cents for a slider control value. Positions between the ends are
 * whole dollars within the bounds; the ends map exactly to them.
 */
export function sliderValueToAmount(
  slider: TierAmountSlider,
  value: number,
): number {
  const {minCents, maxCents} = slider;
  if (slider.scale === 'linear') {
    return Math.min(maxCents, Math.max(minCents, Math.round(value * 100)));
  }

  if (value <= 0) return minCents;
  if (value >= LOG_SLIDER_STEPS) return maxCents;
  const dollars =
    (minCents / 100) * Math.pow(maxCents / minCents, value / LOG_SLIDER_STEPS);
  // Rounding to whole dollars must not cross a fractional minimum.
  return Math.min(maxCents, Math.max(minCents, Math.round(dollars) * 100));
}
