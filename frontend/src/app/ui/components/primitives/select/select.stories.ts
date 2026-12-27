import type {Meta, StoryObj} from '@storybook/angular-vite';

import {ZardSelectComponent} from './select.component';

const meta: Meta<ZardSelectComponent> = {
  title: 'Braket/Primitives/Select',
  component: ZardSelectComponent,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component:
          'Single select built on the Angular Aria combobox and listbox. Bind [(value)], or [formField] with Signal Forms. Always give it a name with zAriaLabel or zAriaLabelledBy.',
      },
    },
  },
  args: {
    zAriaLabel: 'Ticket tier',
    zPlaceholder: 'Select tier...',
    zOptions: [
      {value: 'regular', label: 'Regular'},
      {value: 'supporter', label: 'Supporter'},
      {value: 'community', label: 'Community'},
    ],
  },
};

export default meta;
type Story = StoryObj<ZardSelectComponent>;

export const Default: Story = {};

export const Selected: Story = {args: {value: 'supporter'}};

export const Disabled: Story = {args: {value: 'regular', disabled: true}};

export const DisabledOption: Story = {
  args: {
    zOptions: [
      {value: 'regular', label: 'Regular'},
      {value: 'supporter', label: 'Supporter (sold out)', disabled: true},
      {value: 'community', label: 'Community'},
    ],
  },
};

export const Invalid: Story = {
  args: {required: true, invalid: true, touched: true},
};

export const LongLabels: Story = {
  args: {
    class: 'w-48',
    zOptions: [
      {value: 'a', label: 'Friends of the venue with an accessibility request'},
      {value: 'b', label: 'General admission'},
    ],
  },
};
