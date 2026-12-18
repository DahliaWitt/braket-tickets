import {
  ChangeDetectionStrategy,
  Component,
  computed,
  afterNextRender,
  EnvironmentInjector,
  inject,
  input,
  ViewEncapsulation,
} from '@angular/core';

import type {ClassValue} from 'clsx';

import {BraDropdownService} from './dropdown.service';
import {
  dropdownItemVariants,
  type BraDropdownItemVariants,
} from './dropdown.variants';

import {mergeClasses, transform} from '@ui/utils/merge-classes';

type MenuItemRole = 'menuitem' | 'menuitemradio' | 'menuitemcheckbox';

@Component({
  selector: 'bra-dropdown-menu-item, [bra-dropdown-menu-item]',
  template: ` <ng-content /> `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  host: {
    '[class]': 'classes()',
    '[attr.data-disabled]': 'disabled() || null',
    '[attr.data-variant]': 'variant()',
    '[attr.data-inset]': 'inset() || null',
    '[attr.aria-disabled]': 'disabled() ? "true" : null',
    '[attr.role]': 'role()',
    '(click.prevent-with-stop)': 'onClick()',
    '[attr.tabindex]': '"-1"',
  },
  exportAs: 'braDropdownMenuItem',
})
export class BraDropdownMenuItemComponent {
  private readonly dropdownService = inject(BraDropdownService);
  // Not this item's injector: that would tie the hook to the view the item is
  // declared in, and a click that destroys that view (an @if or @for toggled
  // by the click) would drop the hook and leave the menu open.
  private readonly environmentInjector = inject(EnvironmentInjector);

  readonly variant = input<BraDropdownItemVariants['variant']>('default');
  readonly inset = input(false, {transform});
  readonly disabled = input(false, {transform});
  readonly class = input<ClassValue>('');
  readonly role = input<MenuItemRole>('menuitem');

  onClick() {
    if (this.disabled()) {
      return;
    }

    // Close after the click finishes dispatching, so other click listeners on
    // this item still run before the overlay (and this element) is removed.
    afterNextRender(() => this.dropdownService.close(), {
      injector: this.environmentInjector,
    });
  }

  protected readonly classes = computed(() =>
    mergeClasses(
      dropdownItemVariants({
        variant: this.variant(),
        inset: this.inset(),
      }),
      this.class(),
    ),
  );
}
