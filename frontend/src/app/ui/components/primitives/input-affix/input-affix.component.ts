import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  ViewEncapsulation,
} from '@angular/core';

import type {ClassValue} from 'clsx';

import {ZardIconComponent} from '@ui/components/primitives/icon/icon.component';
import type {ZardIcon} from '@ui/components/primitives/icon/icons';
import {mergeClasses} from '@ui/utils/merge-classes';
import {affixSlotVariants, inputAffixVariants} from './input-affix.variants';

/**
 * Decorative leading/trailing affix inside a projected native `<input>`.
 * Affixes are `aria-hidden`; put anything a screen reader needs (currency,
 * format) in the input's label.
 */
@Component({
  selector: 'bra-input-affix',
  imports: [ZardIconComponent],
  template: `
    @if (leadingIcon(); as icon) {
      <span
        aria-hidden="true"
        data-slot="leading"
        [attr.data-icon]="icon"
        [class]="leadingClasses"
      >
        <z-icon [zType]="icon" class="size-4" />
      </span>
    } @else if (leading()) {
      <span aria-hidden="true" data-slot="leading" [class]="leadingClasses">{{
        leading()
      }}</span>
    }
    <ng-content />
    @if (trailingIcon(); as icon) {
      <span
        aria-hidden="true"
        data-slot="trailing"
        [attr.data-icon]="icon"
        [class]="trailingClasses"
      >
        <z-icon [zType]="icon" class="size-4" />
      </span>
    } @else if (trailing()) {
      <span aria-hidden="true" data-slot="trailing" [class]="trailingClasses">{{
        trailing()
      }}</span>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  host: {'[class]': 'classes()'},
  exportAs: 'braInputAffix',
})
export class BraInputAffixComponent {
  /** Short leading text, e.g. `$`. One or two characters. */
  readonly leading = input<string>('');
  readonly leadingIcon = input<ZardIcon | null>(null);
  /** Short trailing text, e.g. `%`. One or two characters. */
  readonly trailing = input<string>('');
  readonly trailingIcon = input<ZardIcon | null>(null);
  readonly class = input<ClassValue>('');

  protected readonly leadingClasses = affixSlotVariants({side: 'leading'});
  protected readonly trailingClasses = affixSlotVariants({side: 'trailing'});

  protected readonly classes = computed(() =>
    mergeClasses(
      inputAffixVariants({
        leading: this.leadingIcon() ? 'icon' : this.leading() ? 'text' : 'none',
        trailing: this.trailingIcon()
          ? 'icon'
          : this.trailing()
            ? 'text'
            : 'none',
      }),
      this.class(),
    ),
  );
}
