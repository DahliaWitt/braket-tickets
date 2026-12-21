import {
  afterNextRender,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  computed,
  contentChildren,
  Directive,
  DOCUMENT,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  model,
  output,
  signal,
  type TemplateRef,
  viewChild,
  viewChildren,
  ViewEncapsulation,
} from '@angular/core';
import {NgTemplateOutlet} from '@angular/common';

import type {ClassValue} from 'clsx';

import {mergeClasses} from '@ui/utils/merge-classes';
import {uniqueComponentId} from '@ui/utils/unique-id';
import {
  tabGroupVariants,
  tabListVariants,
  tabVariants,
  type ZardTabStyleVariants,
} from './tabs.variants';

@Directive({
  selector: 'button[zTabTrigger]',
  host: {
    role: 'tab',
    class:
      'cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
    '[attr.aria-selected]': 'zTabTrigger()',
    '[attr.tabindex]': 'zTabTrigger() ? 0 : -1',
    '(click)': 'activate()',
  },
})
export class ZardTabTriggerDirective {
  readonly zTabTrigger = input.required<boolean>();
  readonly zActivate = output<void>();
  private readonly button = inject<ElementRef<HTMLButtonElement>>(ElementRef);
  private readonly changeDetector = inject(ChangeDetectorRef);

  isTarget(target: EventTarget | null): boolean {
    return this.button.nativeElement === target;
  }

  activate(): void {
    this.zActivate.emit();
    // A following Tab key must see the new panel and tab order immediately.
    this.changeDetector.detectChanges();
    this.focus();
  }

  focus(): void {
    const button = this.button.nativeElement;
    button.focus({preventScroll: true});
    button.scrollIntoView?.({
      block: 'nearest',
      inline: 'nearest',
      behavior: 'instant',
    });
  }
}

@Directive({
  selector: '[zTabList]',
  host: {
    role: 'tablist',
    'aria-orientation': 'horizontal',
    '[attr.aria-label]': 'zTabList()',
    '(keydown)': 'onKeydown($event)',
  },
})
export class ZardTabListDirective {
  readonly zTabList = input.required<string>();
  private readonly triggers = contentChildren(ZardTabTriggerDirective);

  protected onKeydown(event: KeyboardEvent): void {
    if (event.altKey || event.ctrlKey || event.metaKey) return;

    const tabs = this.triggers();
    const currentIndex = tabs.findIndex((tab) => tab.isTarget(event.target));
    if (currentIndex === -1) return;

    const tabCount = tabs.length;
    let newIndex: number;

    switch (event.key) {
      case 'ArrowRight':
        newIndex = (currentIndex + 1) % tabCount;
        break;
      case 'ArrowLeft':
        newIndex = (currentIndex - 1 + tabCount) % tabCount;
        break;
      case 'Home':
        newIndex = 0;
        break;
      case 'End':
        newIndex = tabCount - 1;
        break;
      default:
        return;
    }

    event.preventDefault();
    const target = tabs[newIndex];
    if (target.zTabTrigger()) {
      target.focus();
    } else {
      target.activate();
    }
  }
}

@Component({
  selector: 'z-tab',
  template: `<ng-template #content><ng-content /></ng-template>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
})
export class ZardTabComponent {
  readonly id = uniqueComponentId('tab');
  readonly label = input.required<string>();
  readonly contentTemplate =
    viewChild.required<TemplateRef<unknown>>('content');
}

@Component({
  selector: 'z-tab-group',
  imports: [NgTemplateOutlet, ZardTabListDirective, ZardTabTriggerDirective],
  template: `
    <div [class]="listClasses()" [zTabList]="ariaLabel()">
      @for (tab of tabs(); track tab.id; let i = $index) {
        <button
          type="button"
          [attr.id]="'tab-' + groupId + '-' + tab.id"
          [zTabTrigger]="isTabActive(tab)"
          [attr.aria-controls]="'tabpanel-' + groupId + '-' + tab.id"
          [class]="getTabClasses(tab)"
          (zActivate)="setActive(i)"
        >
          {{ tab.label() }}
        </button>
      }
    </div>
    @for (tab of tabs(); track tab.id; let i = $index) {
      <div
        role="tabpanel"
        [attr.id]="'tabpanel-' + groupId + '-' + tab.id"
        [attr.aria-labelledby]="'tab-' + groupId + '-' + tab.id"
        [attr.tabindex]="0"
        [hidden]="!isTabActive(tab)"
        class="mt-4 outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
      >
        <ng-container [ngTemplateOutlet]="tab.contentTemplate()!" />
      </div>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  host: {'[class]': 'groupClasses()'},
  exportAs: 'zTabGroup',
})
export class ZardTabGroupComponent {
  protected readonly groupId = uniqueComponentId('tab-group');
  private readonly triggers = viewChildren(ZardTabTriggerDirective);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly activeTabId = signal<string | null>(null);
  private previousTabsSignature = '';

  readonly ariaLabel = input('Tabs');
  readonly zStyle = input<ZardTabStyleVariants>('underline');
  readonly activeIndex = model(0);
  readonly class = input<ClassValue>('');

  readonly tabs = contentChildren(ZardTabComponent);

  protected readonly groupClasses = computed(() =>
    mergeClasses(tabGroupVariants({zStyle: this.zStyle()}), this.class()),
  );

  protected readonly listClasses = computed(() =>
    mergeClasses(tabListVariants({zStyle: this.zStyle()})),
  );

  constructor() {
    effect(() => {
      const tabs = this.tabs();
      const tabsSignature = tabs.map((tab) => tab.id).join('|');
      const currentIndex = this.activeIndex();
      const currentTabId = this.activeTabId();

      if (tabs.length === 0) {
        if (currentTabId !== null) {
          this.activeTabId.set(null);
        }
        this.previousTabsSignature = tabsSignature;
        return;
      }

      const clampedIndex = Math.min(Math.max(currentIndex, 0), tabs.length - 1);
      const requestedTab = tabs[clampedIndex];
      const currentTabIndex = currentTabId
        ? tabs.findIndex((tab) => tab.id === currentTabId)
        : -1;
      const tabsChanged = tabsSignature !== this.previousTabsSignature;

      if (currentTabId === null || currentTabIndex === -1) {
        if (currentTabId) this.restoreFocusAfterRemoval();
        this.activeTabId.set(requestedTab.id);
        if (currentIndex !== clampedIndex) {
          this.activeIndex.set(clampedIndex);
        }
      } else if (tabsChanged) {
        if (currentIndex !== currentTabIndex) {
          this.activeIndex.set(currentTabIndex);
        }
      } else if (requestedTab.id !== currentTabId) {
        this.activeTabId.set(requestedTab.id);
      }

      this.previousTabsSignature = tabsSignature;
    });
  }

  private restoreFocusAfterRemoval(): void {
    const removed = this.triggers().find((tab) => tab.zTabTrigger());
    if (!removed?.isTarget(this.document.activeElement)) return;

    afterNextRender(
      () => {
        const selected = this.triggers().find((tab) => tab.zTabTrigger());
        selected?.focus();
      },
      {injector: this.injector},
    );
  }

  protected getTabClasses(tab: ZardTabComponent): string {
    return mergeClasses(
      tabVariants({zStyle: this.zStyle(), active: this.isTabActive(tab)}),
      'min-h-[44px]',
    );
  }

  protected setActive(index: number): void {
    const tab = this.tabs()[index];
    if (!tab) {
      return;
    }

    this.activeTabId.set(tab.id);
    this.activeIndex.set(index);
  }

  protected isTabActive(tab: ZardTabComponent): boolean {
    return this.activeTabId() === tab.id;
  }
}
