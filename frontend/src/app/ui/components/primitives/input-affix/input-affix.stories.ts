import type {Meta, StoryObj} from '@storybook/angular-vite';

import {ZardInputDirective} from '@ui/components/primitives/input/input.directive';
import {BraInputAffixComponent} from './input-affix.component';

const meta: Meta<BraInputAffixComponent> = {
  title: 'Braket/Primitives/Input Affix',
  component: BraInputAffixComponent,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component:
          'Wraps a projected native `<input>` and shows a decorative leading or trailing affix (text such as `$`, or an icon) inside it. Works with Signal Forms `[formField]` and with plain `[value]`/`(input)`. Affixes are hidden from screen readers, so say "price (usd)" in the label if it matters.',
      },
    },
  },
  argTypes: {
    leading: {control: 'text'},
    trailing: {control: 'text'},
    leadingIcon: {control: 'text'},
    trailingIcon: {control: 'text'},
  },
  args: {leading: '$', trailing: '', leadingIcon: null, trailingIcon: null},
};

export default meta;
type Story = StoryObj<BraInputAffixComponent>;

export const Money: Story = {
  render: (args) => ({
    props: args,
    template: `
      <div class="max-w-[240px]">
        <label class="mono-label mb-2 block text-2xs" for="story-min">minimum</label>
        <bra-input-affix [leading]="leading" [trailing]="trailing" [leadingIcon]="leadingIcon" [trailingIcon]="trailingIcon">
          <input zInput id="story-min" inputmode="decimal" value="60" />
        </bra-input-affix>
      </div>
    `,
    moduleMetadata: {imports: [BraInputAffixComponent, ZardInputDirective]},
  }),
};

export const DateAndTime: Story = {
  render: () => ({
    template: `
      <div class="flex max-w-[480px] gap-4">
        <bra-input-affix trailingIcon="calendar" class="flex-1">
          <input zInput aria-label="date" value="Sat, Dec 15" />
        </bra-input-affix>
        <bra-input-affix trailingIcon="clock" class="w-36">
          <input zInput aria-label="starts" value="8:00 PM" />
        </bra-input-affix>
      </div>
    `,
    moduleMetadata: {imports: [BraInputAffixComponent, ZardInputDirective]},
  }),
};

export const SearchIcon: Story = {
  render: () => ({
    template: `
      <div class="max-w-[320px]">
        <bra-input-affix leadingIcon="search">
          <input zInput type="search" aria-label="filter attendees" placeholder="search..." />
        </bra-input-affix>
      </div>
    `,
    moduleMetadata: {imports: [BraInputAffixComponent, ZardInputDirective]},
  }),
};
