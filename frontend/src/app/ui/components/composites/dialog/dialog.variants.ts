import {cva, type VariantProps} from 'class-variance-authority';

const CENTERED =
  'top-[50%] left-[50%] max-h-[calc(100dvh-2rem)] max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] rounded-lg sm:max-w-[425px]';

export const dialogVariants = cva(
  'fixed z-50 flex w-full flex-col gap-4 border border-border bg-background p-6 shadow-lg',
  {
    variants: {
      zVariant: {
        default: CENTERED,
        // Bottom sheet on phones; the centered dialog from `sm` up.
        sheet:
          'dialog-sheet inset-x-0 bottom-0 max-h-[85dvh] rounded-none border-x-0 border-b-0 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:inset-x-auto sm:top-[50%] sm:bottom-auto sm:left-[50%] sm:max-h-[calc(100dvh-2rem)] sm:max-w-[425px] sm:translate-x-[-50%] sm:translate-y-[-50%] sm:rounded-lg sm:border sm:pb-6',
      },
    },
    defaultVariants: {
      zVariant: 'default',
    },
  },
);

export type BraDialogVariant = NonNullable<
  VariantProps<typeof dialogVariants>['zVariant']
>;
