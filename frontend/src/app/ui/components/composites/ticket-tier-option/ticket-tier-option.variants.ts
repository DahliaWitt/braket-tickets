import {cva, type VariantProps} from 'class-variance-authority';

export const ticketTierOptionVariants = cva(
  'block rounded-lg border bg-background transition-all duration-200',
  {
    variants: {
      selected: {
        true: 'border-secondary',
        false: 'border-border',
      },
      // Dims with a muted fill instead of opacity, which would take the small
      // muted and destructive labels below 4.5:1 contrast.
      dimmed: {
        true: 'bg-muted/40',
        false: '',
      },
      // A tier only vetted members can buy: a dashed edge marks it apart from
      // sold-out tiers without leaning on color.
      locked: {
        true: 'border-dashed',
        false: '',
      },
      // Only a card that responds to a click gets a hover state.
      interactive: {
        true: '',
        false: '',
      },
    },
    compoundVariants: [
      {
        interactive: true,
        selected: false,
        class: 'hover:border-foreground/50 hover:bg-muted/40',
      },
      {
        interactive: true,
        selected: true,
        class: 'hover:bg-secondary/10',
      },
    ],
    defaultVariants: {
      selected: false,
      dimmed: false,
      locked: false,
      interactive: false,
    },
  },
);

export type BraTicketTierOptionVariants = VariantProps<
  typeof ticketTierOptionVariants
>;
