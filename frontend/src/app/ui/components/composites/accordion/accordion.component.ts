import {NgTemplateOutlet} from '@angular/common';
import {
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  contentChild,
  Directive,
  forwardRef,
  inject,
  InjectionToken,
  input,
  model,
  TemplateRef,
  ViewEncapsulation,
} from '@angular/core';

import type {ClassValue} from 'clsx';

import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import {mergeClasses} from '@ui/utils/merge-classes';
import {uniqueComponentId} from '@ui/utils/unique-id';
import {
  accordionHeaderVariants,
  accordionLabelVariants,
  accordionPanelVariants,
  accordionSummaryVariants,
  accordionTitleVariants,
  accordionTriggerVariants,
  accordionVariants,
  type ZardAccordionVariant,
} from './accordion.variants';

export type ZardAccordionHeadingLevel = 2 | 3 | 4 | 5 | 6;

/**
 * Marks lazy body content: `<ng-template zAccordionContent>…</ng-template>`.
 * The template is created when the item opens and destroyed when it closes.
 */
@Directive({selector: 'ng-template[zAccordionContent]'})
export class ZardAccordionContentDirective {
  readonly template = inject<TemplateRef<unknown>>(TemplateRef);
}

/**
 * The nearest group. Each item re-provides it as null, so an item nested in
 * another item's body does not join the outer group.
 */
const ZARD_ACCORDION = new InjectionToken<ZardAccordionComponent | null>(
  'ZARD_ACCORDION',
);

/**
 * Single-open group. `zValue` holds the open item's value (or null);
 * bind `[(zValue)]` to control it from the parent, or leave it unbound.
 */
@Component({
  selector: 'z-accordion',
  template: `<ng-content />`,
  styles: `
    @keyframes z-accordion-in {
      from {
        opacity: 0;
        transform: translateY(-4px);
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  host: {
    'data-slot': 'accordion',
    '[attr.data-accordion-id]': 'groupId',
    '[class]': 'classes()',
  },
  providers: [
    {
      provide: ZARD_ACCORDION,
      useExisting: forwardRef(() => ZardAccordionComponent),
    },
  ],
  exportAs: 'zAccordion',
})
export class ZardAccordionComponent {
  readonly groupId = uniqueComponentId('z-accordion');
  readonly zValue = model<string | null>(null);
  /** When false, clicking the open item keeps it open. */
  readonly zCollapsible = input(true, {transform: booleanAttribute});
  readonly zVariant = input<ZardAccordionVariant>('section');
  readonly zHeadingLevel = input<ZardAccordionHeadingLevel | null>(null);
  readonly class = input<ClassValue>('');

  protected readonly classes = computed(() =>
    mergeClasses(accordionVariants(), this.class()),
  );

  isOpen(value: string): boolean {
    return this.zValue() === value;
  }

  toggle(value: string): void {
    if (this.zValue() === value) {
      if (this.zCollapsible()) {
        this.zValue.set(null);
      }
      return;
    }
    this.zValue.set(value);
  }
}

@Component({
  selector: 'z-accordion-item',
  imports: [NgTemplateOutlet, ZardIconComponent],
  template: `
    <div [class]="headerClasses()" data-slot="accordion-header">
      <ng-content select="[zAccordionLeading]" />
      <div
        class="flex min-w-0 flex-1"
        [attr.role]="headingLevel() ? 'heading' : null"
        [attr.aria-level]="headingLevel()"
      >
        <button
          type="button"
          data-slot="accordion-trigger"
          [id]="triggerId"
          [attr.aria-expanded]="isOpen()"
          [attr.aria-controls]="panelId"
          [disabled]="zDisabled()"
          [class]="triggerClasses()"
          (click)="toggle()"
        >
          <span [class]="labelClasses()">
            <span [class]="titleClasses()" data-slot="accordion-title">
              <ng-content select="[zAccordionTitle]" />
            </span>
            <span [class]="summaryClasses" data-slot="accordion-summary">
              <ng-content select="[zAccordionSummary]" />
            </span>
          </span>
          <span
            class="shrink-0 text-right font-mono text-xs empty:hidden"
            data-slot="accordion-meta"
          >
            <ng-content select="[zAccordionMeta]" />
          </span>
          <z-icon
            zType="chevron-right"
            class="size-4 shrink-0 motion-safe:transition-transform motion-safe:duration-200"
            [class.rotate-90]="isOpen()"
          />
        </button>
      </div>
    </div>
    <div
      role="region"
      data-slot="accordion-panel"
      [id]="panelId"
      [attr.aria-labelledby]="triggerId"
      [attr.data-state]="isOpen() ? 'open' : 'closed'"
      [hidden]="!isOpen()"
      [class]="panelClasses()"
    >
      <ng-content />
      @if (isOpen() && lazyContent(); as lazy) {
        <ng-container [ngTemplateOutlet]="lazy.template" />
      }
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  host: {
    'data-slot': 'accordion-item',
    '[class]': 'hostClasses()',
    '[attr.data-value]': 'value()',
    '[attr.data-state]': "isOpen() ? 'open' : 'closed'",
    '[attr.data-disabled]': 'zDisabled() || null',
    '[attr.data-accordion-owner]': 'group?.groupId ?? null',
  },
  providers: [{provide: ZARD_ACCORDION, useValue: null}],
  exportAs: 'zAccordionItem',
})
export class ZardAccordionItemComponent {
  protected readonly group = inject(ZARD_ACCORDION, {
    optional: true,
    skipSelf: true,
  });
  private readonly uid = uniqueComponentId('z-accordion-item');

  /** Identifies the item inside a group. Defaults to a generated id. */
  readonly zValue = input<string>('');
  /** Open state for an item used outside a `z-accordion`. Ignored inside a group. */
  readonly zOpen = model(false);
  readonly zDisabled = input(false, {transform: booleanAttribute});
  /** Overrides the group's variant. */
  readonly zVariant = input<ZardAccordionVariant | undefined>(undefined);
  /** Overrides the group's heading level. */
  readonly zHeadingLevel = input<ZardAccordionHeadingLevel | null | undefined>(
    undefined,
  );
  readonly class = input<ClassValue>('');

  protected readonly lazyContent = contentChild(ZardAccordionContentDirective, {
    descendants: false,
  });

  protected readonly triggerId = `${this.uid}-trigger`;
  protected readonly panelId = `${this.uid}-panel`;

  readonly value = computed(() => this.zValue() || this.uid);
  readonly isOpen = computed(() =>
    this.group ? this.group.isOpen(this.value()) : this.zOpen(),
  );

  private readonly variant = computed<ZardAccordionVariant>(
    () => this.zVariant() ?? this.group?.zVariant() ?? 'section',
  );
  protected readonly headingLevel = computed(() => {
    const own = this.zHeadingLevel();
    return own === undefined ? (this.group?.zHeadingLevel() ?? null) : own;
  });

  protected readonly hostClasses = computed(() =>
    mergeClasses('block', this.class()),
  );
  protected readonly headerClasses = computed(() =>
    accordionHeaderVariants({zVariant: this.variant(), open: this.isOpen()}),
  );
  protected readonly triggerClasses = computed(() =>
    accordionTriggerVariants({zVariant: this.variant()}),
  );
  protected readonly labelClasses = computed(() =>
    accordionLabelVariants({zVariant: this.variant()}),
  );
  protected readonly titleClasses = computed(() =>
    accordionTitleVariants({zVariant: this.variant(), open: this.isOpen()}),
  );
  protected readonly summaryClasses = accordionSummaryVariants();
  protected readonly panelClasses = computed(() =>
    accordionPanelVariants({zVariant: this.variant()}),
  );

  toggle(): void {
    if (this.zDisabled()) return;
    if (this.group) {
      this.group.toggle(this.value());
      return;
    }
    this.zOpen.update((open) => !open);
  }
}
