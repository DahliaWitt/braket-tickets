import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';

import {injectExposesStateProvider} from '@spartan-ng/brain/core';
import type {ClassValue} from 'clsx';

import {popoverVariants} from './popover.variants';

import {mergeClasses} from '@ui/utils/merge-classes';

/**
 * The styled panel of a popover. `@spartan-ng/brain/popover` owns opening,
 * positioning, dismissal and focus:
 *
 * ```html
 * <span brnPopover sideOffset="8" [role]="null">
 *   <button type="button" brnPopoverTrigger>Open</button>
 *   <z-popover *brnPopoverContent aria-label="Details">...</z-popover>
 * </span>
 * ```
 *
 * The panel is the dialog, because the library gives its own dialog wrapper
 * no way to take an accessible name. `[role]="null"` turns that wrapper off.
 */
@Component({
  selector: 'z-popover',
  template: `<ng-content />`,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: 'dialog',
    '[class]': 'classes()',
    '[attr.data-state]': 'state?.()',
  },
})
export class ZardPopoverComponent {
  readonly class = input<ClassValue>('');

  protected readonly state = injectExposesStateProvider({optional: true})
    ?.state;

  protected readonly classes = computed(() =>
    mergeClasses(popoverVariants(), this.class()),
  );
}
