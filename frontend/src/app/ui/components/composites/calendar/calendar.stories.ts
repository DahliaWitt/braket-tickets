import type {Meta, StoryObj} from '@storybook/angular-vite';

import {BraCalendarComponent} from './calendar.component';

const meta: Meta<BraCalendarComponent> = {
  title: 'Braket/Composites/Calendar',
  component: BraCalendarComponent,
  tags: ['autodocs'],
  parameters: {
    layout: 'centered',
    docs: {
      description: {
        component:
          'The single-date month grid inside the date picker. `@spartan-ng/brain/calendar` handles the days, limits and keyboard.',
      },
    },
  },
  render: (args) => ({
    props: args,
    template: `
      <div class="rounded-md border border-border bg-popover">
        <bra-calendar
          [value]="value"
          [disabled]="disabled"
          [minDate]="minDate"
          [maxDate]="maxDate"
        />
      </div>
    `,
  }),
};

export default meta;
type Story = StoryObj<BraCalendarComponent>;

export const Selected: Story = {
  args: {value: new Date(2026, 5, 20)},
};

export const Empty: Story = {
  args: {value: null},
};

export const LimitedDates: Story = {
  args: {
    value: new Date(2026, 5, 20),
    minDate: new Date(2026, 5, 10),
    maxDate: new Date(2026, 5, 25),
  },
};

export const Disabled: Story = {
  args: {value: new Date(2026, 5, 20), disabled: true},
};
