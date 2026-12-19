import type {Meta, StoryObj} from '@storybook/angular-vite';

import {BraRuleHeadingComponent} from './rule-heading.component';

const meta: Meta<BraRuleHeadingComponent> = {
  title: 'Braket/Primitives/Rule Heading',
  component: BraRuleHeadingComponent,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component:
          'Small mono heading with a hairline rule running to the right edge. Separates bands inside a form ("price", "sales", "when"). Set `level` to fit the page outline (default 3).',
      },
    },
  },
  argTypes: {
    level: {control: 'select', options: [2, 3, 4, 5, 6]},
  },
  args: {level: 3},
};

export default meta;
type Story = StoryObj<BraRuleHeadingComponent>;

export const Default: Story = {
  render: (args) => ({
    props: args,
    template: `
      <div class="max-w-[640px] space-y-6">
        <bra-rule-heading [level]="level">price</bra-rule-heading>
        <bra-rule-heading [level]="level">sales</bra-rule-heading>
        <bra-rule-heading [level]="level">at checkout</bra-rule-heading>
      </div>
    `,
    moduleMetadata: {imports: [BraRuleHeadingComponent]},
  }),
};
