import {
  ChangeDetectionStrategy,
  Component,
  input,
  type OnInit,
} from '@angular/core';
import {reportDeferLoadFailure} from './defer-load-failure';

/**
 * Place inside every `@defer` block's `@error` branch so the failed load is
 * reported. Renders nothing. `defer-error-blocks.spec.ts` enforces it.
 */
@Component({
  selector: 'app-defer-load-failure',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '',
})
export class DeferLoadFailureComponent implements OnInit {
  /** Stable block name; becomes the `defer_block` Sentry tag. */
  readonly block = input.required<string>();

  ngOnInit(): void {
    reportDeferLoadFailure(this.block());
  }
}
