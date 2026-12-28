import type {Meta, StoryObj} from '@storybook/angular-vite';

import {ZardTabs} from './tabs.directive';

const meta: Meta = {
  title: 'Braket/Primitives/Tabs',
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component:
          'Angular Aria tabs with Braket focus styling. Import ZardTabs and use the ngTabs, ngTabList, ngTab, ngTabPanel and ngTabContent directives. Set preserveContent on a panel to keep it mounted after its first visit.',
      },
    },
  },
  render: () => ({
    moduleMetadata: {imports: [...ZardTabs]},
    props: {selected: 'account'},
    template: `
      <div ngTabs>
        <div ngTabList [(selectedTab)]="selected" aria-label="Account settings" class="flex border-b border-border">
          @for (tab of ['account', 'security', 'notifications']; track tab) {
            <button
              type="button"
              ngTab
              [value]="tab"
              class="border-b-2 border-transparent px-4 py-3 font-mono text-sm tracking-widest text-muted-foreground uppercase transition-colors hover:text-foreground aria-selected:border-primary aria-selected:text-foreground"
            >{{ tab }}</button>
          }
        </div>
        @for (tab of ['account', 'security', 'notifications']; track tab) {
          <div ngTabPanel [value]="tab" class="pt-4">
            <ng-template ngTabContent>{{ tab }} settings</ng-template>
          </div>
        }
      </div>
    `,
  }),
};

export default meta;

export const Underline: StoryObj = {};
