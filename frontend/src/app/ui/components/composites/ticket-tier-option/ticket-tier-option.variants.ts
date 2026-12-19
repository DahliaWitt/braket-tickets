import {cva, type VariantProps} from 'class-variance-authority';

export const ticketTierOptionVariants = cva(
  'block rounded-lg border bg-background transition-all duration-200',
  {
    variants: {
      // The unselected edge comes from the compound variants below, so a
      // locked card's dashed edge never competes with `border-border`.
      selected: {
        true: 'border-secondary',
        false: '',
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
      {selected: false, locked: false, class: 'border-border'},
      // `border-border` all but vanishes on the dark background, so the
      // dashed edge uses a stronger neutral that reads in both themes.
      {selected: false, locked: true, class: 'border-muted-foreground/60'},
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
