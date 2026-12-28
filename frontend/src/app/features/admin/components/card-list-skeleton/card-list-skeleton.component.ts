import {ChangeDetectionStrategy, Component} from '@angular/core';
import {ZardSkeletonComponent} from '@ui/components/primitives/skeleton/skeleton.component';

/** Placeholder for a row of three stat cards above a list of cards. */
@Component({
  selector: 'app-card-list-skeleton',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ZardSkeletonComponent],
  host: {class: 'block'},
  template: `
    <div class="mb-8 grid grid-cols-1 gap-6 sm:grid-cols-3">
      @for (i of [1, 2, 3]; track i) {
        <div class="rounded-lg border border-border bg-card/80 p-6">
          <z-skeleton class="mb-3 h-3 w-20" />
          <z-skeleton class="h-8 w-16" />
        </div>
      }
    </div>
    <div class="space-y-4">
      @for (i of [1, 2, 3]; track i) {
        <div class="space-y-3 rounded-lg border border-border bg-card/80 p-6">
          <div class="flex items-center justify-between">
            <z-skeleton class="h-5 w-32" />
            <z-skeleton class="h-5 w-16" />
          </div>
          <z-skeleton class="h-4 w-48" />
          <div class="flex gap-2">
            <z-skeleton class="h-8 w-20" />
            <z-skeleton class="h-8 w-20" />
          </div>
        </div>
      }
    </div>
  `,
})
export class CardListSkeletonComponent {}
