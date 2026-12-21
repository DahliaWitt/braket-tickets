import {Meta, StoryObj} from '@storybook/angular-vite';
import type {TicketTierInput} from '@shared/domain/ticket-tier';
import {BraTicketTierOptionComponent} from './ticket-tier-option.component';

const SUPPORTER: TicketTierInput = {
  id: 'supporter',
  name: 'Supporter',
  description: 'Help us make events sustainable',
  details:
    'The Supporter tier is for those who want to financially contribute to making these events happen. Completely optional, no perks.',
  pricing: {kind: 'range', minCents: 6000},
};

const meta: Meta<BraTicketTierOptionComponent> = {
  title: 'Braket/Composites/TicketTierOption',
  component: BraTicketTierOptionComponent,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component:
          'One tier in the buyer tier list. Checkout and the event editor buyer preview both render it. While selected it shows the longer note and any content the host projects under it (the checkout amount slider).',
      },
    },
  },
  argTypes: {
    selected: {control: 'boolean'},
    soldOut: {control: 'boolean'},
    salesStopped: {control: 'boolean'},
    disabled: {control: 'boolean'},
    activatableWhenUnavailable: {control: 'boolean'},
  },
  args: {
    tier: {
      id: 'regular',
      name: 'Regular',
      description: 'Standard admission',
      pricing: {kind: 'fixed', priceCents: 2500},
    },
    selected: false,
    soldOut: false,
    salesStopped: false,
    disabled: false,
    activatableWhenUnavailable: false,
  },
  render: (args) => ({
    props: args,
    template: `
      <div class="mx-auto max-w-md p-8">
        <bra-ticket-tier-option
          [tier]="tier"
          [selected]="selected"
          [soldOut]="soldOut"
          [salesStopped]="salesStopped"
          [disabled]="disabled"
          [activatableWhenUnavailable]="activatableWhenUnavailable"
        />
      </div>
    `,
  }),
};
export default meta;

type Story = StoryObj<BraTicketTierOptionComponent>;

export const FixedPrice: Story = {};

export const OpenRangeSelected: Story = {
  args: {tier: SUPPORTER, selected: true},
};

/** A longer note with no subtext sits right under the name. */
export const NoteWithoutSubtext: Story = {
  args: {
    tier: {
      id: 'regular',
      name: 'Regular',
      details: 'Doors at nine. Bring a photo ID.',
      pricing: {kind: 'fixed', priceCents: 2500},
    },
    selected: true,
  },
};

export const BoundedRange: Story = {
  args: {
    tier: {
      id: 'community',
      name: 'Community',
      description: 'No one turned away for lack of funds',
      pricing: {kind: 'range', minCents: 2000, maxCents: 10000},
    },
  },
};

export const SoldOut: Story = {
  args: {soldOut: true},
};

export const SalesEnded: Story = {
  args: {salesStopped: true},
};

/** Organizer preview: reads as ended but still opens the tier when clicked. */
export const SalesEndedActivatable: Story = {
  args: {salesStopped: true, activatableWhenUnavailable: true},
};

/** Vetted only, and the viewer is not vetted: the host projects the way forward. */
export const Locked: Story = {
  args: {locked: true},
  render: (args) => ({
    props: args,
    template: `
      <div class="mx-auto max-w-md p-8">
        <bra-ticket-tier-option [tier]="tier" [locked]="locked">
          <a tierOptionAction href="#" class="font-mono text-2xs tracking-widest text-secondary-text uppercase underline">apply for vetting</a>
        </bra-ticket-tier-option>
      </div>
    `,
  }),
};

export const WithProjectedContent: Story = {
  args: {tier: SUPPORTER, selected: true},
  render: (args) => ({
    props: args,
    template: `
      <div class="mx-auto max-w-md p-8">
        <bra-ticket-tier-option [tier]="tier" [selected]="selected">
          <div class="rounded border border-secondary/30 p-3 font-mono text-sm">$ 60</div>
        </bra-ticket-tier-option>
      </div>
    `,
  }),
};

export const TierList: Story = {
  render: () => ({
    props: {
      tiers: [
        {
          id: 'regular',
          name: 'Regular',
          description: 'Standard admission',
          pricing: {kind: 'fixed', priceCents: 2500},
        },
        SUPPORTER,
        {
          id: 'community',
          name: 'Community',
          description: 'No one turned away for lack of funds',
          pricing: {kind: 'range', minCents: 2000, maxCents: 10000},
          salesStopped: true,
        },
      ] satisfies TicketTierInput[],
    },
    template: `
      <div class="mx-auto max-w-md space-y-3 p-8">
        @for (tier of tiers; track tier.id) {
          <bra-ticket-tier-option
            [tier]="tier"
            [selected]="tier.id === 'supporter'"
            [salesStopped]="tier.salesStopped ?? false"
          />
        }
      </div>
    `,
  }),
};
