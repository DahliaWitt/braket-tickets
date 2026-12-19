import type {Meta, StoryObj} from '@storybook/angular-vite';

import {ZardButtonComponent} from '@ui/components/primitives/button/button.component';
import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {ZardInputDirective} from '@ui/components/primitives/input/input.directive';
import {
  ZardAccordionComponent,
  ZardAccordionContentDirective,
  ZardAccordionItemComponent,
} from './accordion.component';

const imports = [
  ZardAccordionComponent,
  ZardAccordionItemComponent,
  ZardAccordionContentDirective,
  ZardButtonComponent,
  ZardIconComponent,
  ZardInputDirective,
];

const meta: Meta<ZardAccordionComponent> = {
  title: 'Braket/Composites/Accordion',
  component: ZardAccordionComponent,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component:
          'Single-open collapsible group ("zippy"). Closed items take a light tint, the open item a darker one. `section` bodies sit on the page background inside a tinted frame; `row` bodies share the open tint. Bind `[(zValue)]` to control which item is open.',
      },
    },
  },
  argTypes: {
    zValue: {control: 'text', description: 'Value of the open item.'},
    zCollapsible: {control: 'boolean'},
    zVariant: {control: 'select', options: ['section', 'row']},
  },
  args: {
    zValue: 'details',
    zCollapsible: true,
    zVariant: 'section',
  },
};

export default meta;
type Story = StoryObj<ZardAccordionComponent>;

export const Sections: Story = {
  render: (args) => ({
    props: args,
    template: `
      <div class="max-w-[720px]">
        <z-accordion [(zValue)]="zValue" [zCollapsible]="zCollapsible" zVariant="section" [zHeadingLevel]="2">
          <z-accordion-item zValue="details">
            <span zAccordionTitle>details</span>
            <span zAccordionSummary>warehouse night vol. 4, Sat, Dec 15, 8:00 PM</span>
            <ng-template zAccordionContent>
              <label class="mono-label mb-2 block text-2xs" for="story-title">title</label>
              <input zInput id="story-title" value="warehouse night vol. 4" />
            </ng-template>
          </z-accordion-item>
          <z-accordion-item zValue="tickets">
            <span zAccordionTitle>tickets</span>
            <span zAccordionSummary>3 tiers, 150 tickets total</span>
            <ng-template zAccordionContent>
              <p class="text-sm text-muted-foreground">tier list goes here.</p>
            </ng-template>
          </z-accordion-item>
          <z-accordion-item zValue="who-can-buy">
            <span zAccordionTitle>who can buy</span>
            <span zAccordionSummary>private</span>
            <ng-template zAccordionContent>
              <p class="text-sm text-muted-foreground">visibility settings.</p>
            </ng-template>
          </z-accordion-item>
          <z-accordion-item zValue="description">
            <span zAccordionTitle>description</span>
            <span zAccordionSummary>not written yet</span>
            <ng-template zAccordionContent>
              <p class="text-sm text-muted-foreground">rich text editor.</p>
            </ng-template>
          </z-accordion-item>
        </z-accordion>
      </div>
    `,
    moduleMetadata: {imports},
  }),
};

export const TierRows: Story = {
  args: {zValue: 'supporter', zVariant: 'row'},
  render: (args) => ({
    props: {
      ...args,
      tiers: [
        {
          id: 'regular',
          name: 'Regular',
          sub: 'Standard admission',
          price: '$25.00',
          sold: '86 sold',
        },
        {
          id: 'supporter',
          name: 'Supporter',
          sub: 'Help us make events sustainable',
          price: 'from $60.00',
          sold: '12 sold',
        },
        {
          id: 'community',
          name: 'Community',
          sub: 'No one turned away for lack of funds',
          price: '$20 to $100',
          sold: '20 of 20 sold',
        },
      ],
    },
    template: `
      <div class="max-w-[680px]">
        <z-accordion [(zValue)]="zValue" zVariant="row" [zHeadingLevel]="3">
          @for (tier of tiers; track tier.id; let first = $first; let last = $last) {
            <z-accordion-item [zValue]="tier.id">
              <div zAccordionLeading class="flex flex-col justify-center pl-1">
                <button z-button zType="ghost" zSize="sm" type="button" [zDisabled]="first" [attr.aria-label]="'move ' + tier.name + ' up'">
                  <z-icon zType="chevron-up" class="size-3.5" />
                </button>
                <button z-button zType="ghost" zSize="sm" type="button" [zDisabled]="last" [attr.aria-label]="'move ' + tier.name + ' down'">
                  <z-icon zType="chevron-down" class="size-3.5" />
                </button>
              </div>
              <span zAccordionTitle>{{ tier.name }}</span>
              <span zAccordionSummary>{{ tier.sub }}</span>
              <span zAccordionMeta>
                <span class="block">{{ tier.price }}</span>
                <span class="block text-2xs text-muted-foreground">{{ tier.sold }}</span>
              </span>
              <ng-template zAccordionContent>
                <label class="mono-label mb-2 block text-2xs" [for]="'tier-name-' + tier.id">tier name</label>
                <input zInput class="bg-background" [id]="'tier-name-' + tier.id" [value]="tier.name" />
              </ng-template>
            </z-accordion-item>
          }
        </z-accordion>
      </div>
    `,
    moduleMetadata: {imports},
  }),
  parameters: {
    docs: {
      description: {
        story:
          'Tier rows: reorder buttons sit in the `zAccordionLeading` slot, outside the trigger, so they work without opening the row.',
      },
    },
  },
};

export const Standalone: Story = {
  render: () => ({
    props: {open: false},
    template: `
      <div class="max-w-[480px]">
        <z-accordion-item [(zOpen)]="open">
          <span zAccordionTitle>advanced</span>
          <span zAccordionSummary>2 options</span>
          <p class="text-sm">eager content stays in the DOM while hidden.</p>
        </z-accordion-item>
      </div>
    `,
    moduleMetadata: {imports},
  }),
};
