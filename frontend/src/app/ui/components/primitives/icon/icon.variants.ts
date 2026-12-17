import {cva, type VariantProps} from 'class-variance-authority';

// Applied to the <z-icon> host; display comes from the component stylesheet.
export const iconVariants = cva('shrink-0 origin-center', {
  variants: {
    zSize: {
      sm: 'size-3',
      default: 'size-3.5',
      lg: 'size-4',
      xl: 'size-5',
    },
  },
  defaultVariants: {
    zSize: 'default',
  },
});

export type ZardIconVariants = VariantProps<typeof iconVariants>;
