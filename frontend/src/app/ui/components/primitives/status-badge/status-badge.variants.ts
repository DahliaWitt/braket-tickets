import {cva, type VariantProps} from 'class-variance-authority';

export const statusBadgeVariants = cva(
  'mono-label inline-flex items-center font-normal',
  {
    variants: {
      status: {
        success: 'text-success',
        warning: 'text-warning',
        destructive: 'text-destructive-text',
        info: 'text-info-text',
        muted: 'text-muted-foreground',
        primary: 'text-primary',
        secondary: 'text-secondary-text',
        accent: 'text-accent-text',
      },
      size: {
        sm: 'text-2xs',
        md: 'text-xs',
      },
    },
    defaultVariants: {status: 'muted', size: 'sm'},
  },
);

export type BraStatusBadgeVariants = VariantProps<typeof statusBadgeVariants>;
