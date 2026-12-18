import type {Meta, StoryObj} from '@storybook/angular-vite';

import {
  BraSegmentedControlComponent,
  type BraSegmentedOption,
} from './segmented-control.component';

const PRICE_OPTIONS: readonly BraSegmentedOption[] = [
  {value: 'fixed', label: 'one price'},
  {value: 'range', label: 'buyer picks the amount'},
];

const meta: Meta<BraSegmentedControlComponent> = {
  title: 'Braket/Primitives/Segmented Control',
  component: BraSegmentedControlComponent,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component:
          'Single-select control with radio-group semantics and arrow-key navigation. Use `[(value)]`, `[value]` + `(valueChange)`, or Signal Forms `[formField]`.',
      },
    },
  },
  argTypes: {
    fullWidth: {control: 'boolean'},
    disabled: {control: 'boolean'},
    value: {control: 'select', options: ['fixed', 'range', null]},
  },
  args: {
    options: PRICE_OPTIONS,
    value: 'range',
    fullWidth: true,
    disabled: false,
    ariaLabel: 'pricing',
  },
};

export default meta;
type Story = StoryObj<BraSegmentedControlComponent>;

export const FullWidth: Story = {
  render: (args) => ({
    props: args,
    template: `
      <div class="max-w-[640px]">
        <bra-segmented-control
          [options]="options"
          [(value)]="value"
          [fullWidth]="fullWidth"
          [disabled]="disabled"
          [ariaLabel]="ariaLabel"
        />
      </div>
    `,
    moduleMetadata: {imports: [BraSegmentedControlComponent]},
  }),
};

export const ContentSized: Story = {
  args: {
    fullWidth: false,
    value: 'draft',
    ariaLabel: 'community visibility',
    options: [
      {value: 'draft', label: 'Draft'},
      {value: 'published', label: 'Published', disabled: true},
    ],
  },
  render: FullWidth.render,
  parameters: {
    docs: {
      description: {
        story:
          'Inline, content-sized segments. The second option is disabled and skipped by arrow keys.',
      },
    },
  },
};
