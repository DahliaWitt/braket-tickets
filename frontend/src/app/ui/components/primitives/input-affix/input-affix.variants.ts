import {cva} from 'class-variance-authority';

// The `[&>input]` padding rules outrank the input's own `px-*` classes, so the
// projected input needs no extra class.
export const inputAffixVariants = cva('group/affix relative block', {
  variants: {
    leading: {
      none: '',
      text: '[&>input]:pl-8',
      icon: '[&>input]:pl-10',
    },
    trailing: {
      none: '',
      text: '[&>input]:pr-8',
      icon: '[&>input]:pr-10',
    },
  },
  defaultVariants: {
    leading: 'none',
    trailing: 'none',
  },
});

export const affixSlotVariants = cva(
  'pointer-events-none absolute inset-y-0 flex items-center font-mono text-sm text-muted-foreground transition-colors group-focus-within/affix:text-foreground group-has-[input:disabled]/affix:opacity-50 motion-reduce:transition-none',
  {
    variants: {
      side: {
        leading: 'left-3.5',
        trailing: 'right-3.5',
      },
    },
  },
);
