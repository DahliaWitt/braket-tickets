import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';

import {mergeClasses} from '@ui/utils/merge-classes';

/**
 * The host element is the skeleton. A static `class="..."` on `<z-skeleton>`
 * always lands on the host, so styling an inner element as well would apply
 * every consumer class twice (fractional widths, margins and opacity compound).
 */
@Component({
  selector: 'z-skeleton',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '',
  host: {
    role: 'presentation',
    'aria-hidden': 'true',
    '[class]': 'classes()',
    '[style.width]': 'width()',
    '[style.height]': 'height()',
  },
})
export class ZardSkeletonComponent {
  readonly class = input<string>('');
  readonly width = input<string>();
  readonly height = input<string>();
  readonly zAnimation = input<'pulse' | 'shimmer'>('pulse');

  // `block` is a utility rather than a :host rule so consumer display classes
  // such as `hidden md:block` win.
  protected readonly classes = computed(() =>
    mergeClasses(
      'block rounded-md bg-muted/50',
      this.zAnimation() === 'shimmer' ? 'animate-shimmer' : 'animate-pulse',
      this.class(),
    ),
  );
}
