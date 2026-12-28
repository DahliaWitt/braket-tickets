import {cva} from 'class-variance-authority';

export const segmentedControlVariants = cva(
  'rounded-sm border border-foreground bg-background',
  {
    variants: {
      fullWidth: {
        true: 'flex w-full',
        false: 'inline-flex max-w-full',
      },
    },
    defaultVariants: {
      fullWidth: false,
    },
  },
);

export const segmentVariants = cva(
  'min-h-10 min-w-0 cursor-pointer px-4 py-2 font-mono text-xs tracking-wide lowercase transition-colors disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none',
  {
    variants: {
      selected: {
        true: 'bg-foreground text-background',
        false: 'text-foreground hover:bg-muted disabled:hover:bg-transparent',
      },
      fullWidth: {
        true: 'flex-1 basis-0',
        false: '',
      },
    },
    defaultVariants: {
      selected: false,
      fullWidth: false,
    },
  },
);
