import {cva, type VariantProps} from 'class-variance-authority';

const CENTERED =
  'top-[50%] left-[50%] max-h-[calc(100dvh-2rem)] max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] rounded-lg zoom-in-95 zoom-out-95';

export const dialogVariants = cva(
  'fixed z-50 flex w-full flex-col gap-4 border border-border bg-background p-6 shadow-lg duration-150 fade-in-0 fade-out-0 outline-none',
  {
    variants: {
      zVariant: {
        default: `${CENTERED} sm:max-w-[425px]`,
        alert: `${CENTERED} sm:max-w-lg`,
        // Bottom sheet on phones; the centered dialog from `sm` up.
        sheet:
          'inset-x-0 bottom-0 max-h-[85dvh] rounded-none border-x-0 border-b-0 pb-[max(1.5rem,env(safe-area-inset-bottom))] max-sm:slide-in-from-bottom max-sm:slide-out-to-bottom sm:inset-x-auto sm:top-[50%] sm:bottom-auto sm:left-[50%] sm:max-h-[calc(100dvh-2rem)] sm:max-w-[425px] sm:translate-x-[-50%] sm:translate-y-[-50%] sm:rounded-lg sm:border sm:pb-6 sm:zoom-in-95 sm:zoom-out-95',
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
