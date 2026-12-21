import {cva, type VariantProps} from 'class-variance-authority';

export const accordionVariants = cva('flex flex-col gap-0.5');

export const accordionHeaderVariants = cva(
  'flex items-stretch transition-colors motion-reduce:transition-none',
  {
    variants: {
      zVariant: {
        section: '',
        row: '',
      },
      open: {
        true: 'bg-muted',
        false: 'bg-muted/50 hover:bg-muted/80',
      },
    },
    defaultVariants: {
      zVariant: 'section',
      open: false,
    },
  },
);

export const accordionTriggerVariants = cva(
  'flex min-h-11 w-full min-w-0 cursor-pointer items-center gap-4 text-left text-foreground disabled:cursor-not-allowed disabled:opacity-50',
  {
    variants: {
      zVariant: {
        section: 'px-4 py-4',
        row: 'px-3 py-3',
      },
    },
    defaultVariants: {
      zVariant: 'section',
    },
  },
);

export const accordionLabelVariants = cva('flex min-w-0 flex-1', {
  variants: {
    zVariant: {
      section: 'flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-6',
      row: 'flex-col gap-0.5',
    },
  },
  defaultVariants: {
    zVariant: 'section',
  },
});

export const accordionTitleVariants = cva('min-w-0', {
  variants: {
    zVariant: {
      section:
        'font-mono text-xs tracking-widest uppercase sm:w-28 sm:shrink-0',
      row: 'truncate font-display text-sm font-semibold',
    },
    open: {
      true: '',
      false: '',
    },
  },
  compoundVariants: [{zVariant: 'section', open: true, class: 'font-bold'}],
  defaultVariants: {
    zVariant: 'section',
    open: false,
  },
});

export const accordionSummaryVariants = cva(
  'block min-w-0 truncate font-mono text-2xs text-muted-foreground empty:hidden',
);

export const accordionPanelVariants = cva(
  'motion-safe:data-[state=open]:animate-[z-accordion-in_150ms_ease-out]',
  {
    variants: {
      zVariant: {
        // Open section bodies sit on the page background inside a frame in the open tint.
        section: 'border-x-2 border-b-2 border-muted bg-background p-4 sm:p-5',
        // Open row bodies share the open tint so inputs sit on it.
        row: 'bg-muted px-3 pt-1 pb-4 sm:px-4',
      },
    },
    defaultVariants: {
      zVariant: 'section',
    },
  },
);

export type ZardAccordionVariant = NonNullable<
  VariantProps<typeof accordionTriggerVariants>['zVariant']
>;
