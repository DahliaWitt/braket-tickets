import {BrnPopoverImports} from '@spartan-ng/brain/popover';
import type {Meta, StoryObj} from '@storybook/angular-vite';

import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';

import {ZardPopoverComponent} from './popover.component';

const meta: Meta = {
  title: 'Braket/Primitives/Popover',
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component:
          'The Braket panel for `@spartan-ng/brain/popover`. The library handles opening, positioning, dismissal and focus.',
      },
    },
  },
};

export default meta;
type Story = StoryObj;

export const EventInfo: Story = {
  render: () => ({
    template: `
      <span brnPopover sideOffset="8" [role]="null">
        <button z-button zType="outline" brnPopoverTrigger>Event info</button>
        <z-popover *brnPopoverContent aria-label="Event info">
          <div class="min-w-56 space-y-3">
            <div>
              <p class="text-sm font-semibold">Void Sessions Vol. 12</p>
              <p class="text-xs text-muted-foreground">The Bunker, Brooklyn</p>
            </div>
            <div class="grid gap-1 text-xs text-muted-foreground">
              <p>Doors: 10pm</p>
              <p>Capacity: 72 / 100</p>
              <p>Tickets: General Admission, VIP</p>
            </div>
          </div>
        </z-popover>
      </span>
    `,
    moduleMetadata: {
      imports: [BrnPopoverImports, ZardButtonComponent, ZardPopoverComponent],
    },
  }),
};

export const OpenState: Story = {
  render: () => ({
    template: `
      <span brnPopover sideOffset="8" [role]="null" state="open">
        <button z-button zType="ghost" brnPopoverTrigger>Open preview</button>
        <z-popover *brnPopoverContent aria-label="Theme settings">
          <div class="min-w-56 space-y-2">
            <p class="text-sm font-semibold">Theme settings</p>
            <p class="text-xs text-muted-foreground">
              Opens with the page so the spacing and shadow can be reviewed.
            </p>
          </div>
        </z-popover>
      </span>
    `,
    moduleMetadata: {
      imports: [BrnPopoverImports, ZardButtonComponent, ZardPopoverComponent],
    },
  }),
};
