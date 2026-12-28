import {Directive} from '@angular/core';

import {
  BrnTooltip,
  provideBrnTooltipDefaultOptions,
} from '@spartan-ng/brain/tooltip';

import {tooltipArrowVariants, tooltipVariants} from './tooltip.variants';

/**
 * Braket styling and defaults for `@spartan-ng/brain/tooltip`.
 *
 * Opens on mouse hover and keyboard focus, never on touch. Text that touch
 * users need belongs in a popover or on the page.
 */
@Directive({
  selector: '[zTooltip]',
  hostDirectives: [
    {
      directive: BrnTooltip,
      inputs: ['brnTooltip: zTooltip', 'position: zPosition'],
    },
  ],
  providers: [
    provideBrnTooltipDefaultOptions({
      showDelay: 150,
      hideDelay: 100,
      tooltipContentClasses: tooltipVariants(),
      arrowClasses: (position) => tooltipArrowVariants({position}),
      svgClasses:
        'block size-2.5 translate-y-[calc(-50%-2px)] rotate-45 rounded-[2px] bg-foreground fill-foreground',
    }),
  ],
})
export class ZardTooltipDirective {}
