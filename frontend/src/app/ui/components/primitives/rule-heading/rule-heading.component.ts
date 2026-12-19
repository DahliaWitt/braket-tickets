import {NgTemplateOutlet} from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  numberAttribute,
  ViewEncapsulation,
} from '@angular/core';

import type {ClassValue} from 'clsx';

import {mergeClasses} from '@ui/utils/merge-classes';

export type BraRuleHeadingLevel = 2 | 3 | 4 | 5 | 6;

const HEADING_CLASSES =
  'shrink-0 font-mono text-2xs font-bold tracking-widest text-foreground uppercase';

/** Small mono heading followed by a hairline rule to the right edge. */
@Component({
  selector: 'bra-rule-heading',
  imports: [NgTemplateOutlet],
  template: `
    @switch (level()) {
      @case (2) {
        <h2 [class]="headingClasses">
          <ng-container [ngTemplateOutlet]="label" />
        </h2>
      }
      @case (4) {
        <h4 [class]="headingClasses">
          <ng-container [ngTemplateOutlet]="label" />
        </h4>
      }
      @case (5) {
        <h5 [class]="headingClasses">
          <ng-container [ngTemplateOutlet]="label" />
        </h5>
      }
      @case (6) {
        <h6 [class]="headingClasses">
          <ng-container [ngTemplateOutlet]="label" />
        </h6>
      }
      @default {
        <h3 [class]="headingClasses">
          <ng-container [ngTemplateOutlet]="label" />
        </h3>
      }
    }
    <span
      aria-hidden="true"
      data-slot="rule"
      class="h-px min-w-4 flex-1 bg-border"
    ></span>
    <ng-template #label><ng-content /></ng-template>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  host: {'[class]': 'classes()'},
  exportAs: 'braRuleHeading',
})
export class BraRuleHeadingComponent {
  readonly level = input<BraRuleHeadingLevel, unknown>(3, {
    transform: (value: unknown) => toLevel(numberAttribute(value, 3)),
  });
  readonly class = input<ClassValue>('');

  protected readonly headingClasses = HEADING_CLASSES;
  protected readonly classes = computed(() =>
    mergeClasses('flex items-center gap-3', this.class()),
  );
}

function toLevel(value: number): BraRuleHeadingLevel {
  return value >= 2 && value <= 6 ? (value as BraRuleHeadingLevel) : 3;
}
