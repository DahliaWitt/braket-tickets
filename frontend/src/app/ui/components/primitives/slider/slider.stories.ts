import type {Meta, StoryObj} from '@storybook/angular-vite';

import {ZardSliderComponent} from './slider.component';

const meta: Meta<ZardSliderComponent> = {
  title: 'Braket/Primitives/Slider',
  component: ZardSliderComponent,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component:
          'Buyers use it in the checkout sidebar to choose a sliding-scale amount. `@spartan-ng/brain/slider` handles dragging and the keyboard.',
      },
    },
  },
  args: {
    zMin: 0,
    zMax: 100,
    zValue: 35,
    zStep: 1,
    zDisabled: false,
    zAriaLabel: 'Amount',
  },
  render: (args) => ({
    props: args,
    template: `
      <div class="w-64">
        <z-slider
          [zMin]="zMin"
          [zMax]="zMax"
          [zValue]="zValue"
          [zStep]="zStep"
          [zDisabled]="zDisabled"
          [zAriaLabel]="zAriaLabel"
          (zSlideIndexChange)="zValue = $event"
        />
        <p class="font-mono text-xs text-muted-foreground">{{ zValue }}</p>
      </div>
    `,
  }),
};

export default meta;
type Story = StoryObj<ZardSliderComponent>;

export const CheckoutAmount: Story = {};

export const WithStep: Story = {args: {zValue: 50, zStep: 25}};

export const Disabled: Story = {args: {zDisabled: true}};
