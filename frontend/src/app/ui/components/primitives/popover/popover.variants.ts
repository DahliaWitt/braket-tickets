import {cva} from 'class-variance-authority';

export const popoverVariants = cva(
  'block rounded-md border border-border bg-popover p-2 text-popover-foreground shadow-lg backdrop-blur-md duration-150 outline-none data-[state=closed]:pointer-events-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95',
);
