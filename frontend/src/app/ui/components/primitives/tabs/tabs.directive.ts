import {Directive, inject} from '@angular/core';
import {Tab, TabContent, TabList, TabPanel, Tabs} from '@angular/aria/tabs';

@Directive({
  // eslint-disable-next-line @angular-eslint/directive-selector -- styles Aria's own directive
  selector: '[ngTab]',
  host: {
    class:
      'cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
    '(focus)': 'scrollIntoView()',
  },
})
export class ZardTabDirective {
  private readonly tab = inject(Tab);

  /** Browsers leave a focused tab clipped when it is already partly visible. */
  protected scrollIntoView(): void {
    this.tab.element.scrollIntoView?.({block: 'nearest', inline: 'nearest'});
  }
}

/** Aria marks inactive panels `inert` but leaves hiding them to us. */
@Directive({
  // eslint-disable-next-line @angular-eslint/directive-selector -- styles Aria's own directive
  selector: '[ngTabPanel]',
  host: {'[hidden]': '!panel.visible()'},
})
export class ZardTabPanelDirective {
  protected readonly panel = inject(TabPanel);
}

/** Angular Aria tabs plus Braket styling. Add to a component's `imports`. */
export const ZardTabs = [
  Tabs,
  TabList,
  Tab,
  TabPanel,
  TabContent,
  ZardTabDirective,
  ZardTabPanelDirective,
] as const;
