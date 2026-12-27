import type {DialogRef} from '@angular/cdk/dialog';
import {hasModifierKey} from '@angular/cdk/keycodes';

import {AsyncSubject, filter, take} from 'rxjs';

import type {
  BraDialogComponent,
  BraDialogOptions,
  OnClickCallback,
} from './dialog.component';

export class BraDialogRef<T = unknown, R = unknown> {
  private readonly closed = new AsyncSubject<R | undefined>();
  private result?: R;
  private closing = false;

  /** Emits once, as soon as the dialog is dismissed; late subscribers get it too. */
  readonly afterClosed$ = this.closed.asObservable();

  constructor(
    private readonly cdkRef: DialogRef<R, T>,
    private readonly options: BraDialogOptions<T, unknown>,
    container: BraDialogComponent,
  ) {
    // CDK's `disableClose` covers Escape and the backdrop together, but
    // `zMaskClosable: false` must still let Escape cancel.
    if (options.zMaskClosable ?? true) {
      cdkRef.backdropClick.subscribe(() => this.cancel());
    }
    cdkRef.keydownEvents
      .pipe(filter((event) => event.key === 'Escape' && !hasModifierKey(event)))
      .subscribe((event) => {
        event.preventDefault();
        this.cancel();
      });

    cdkRef.overlayRef
      .detachments()
      .pipe(take(1))
      .subscribe(() => {
        void container.whenRemoved().then(() => cdkRef.close(this.result));
        // The Back button removes the overlay without going through `close()`.
        if (!this.closing) options.zOnCancel?.(this.componentInstance as T);
        this.closed.next(this.result);
        this.closed.complete();
      });
  }

  get componentInstance(): T | null {
    return this.cdkRef.componentInstance;
  }

  /**
   * Detaches instead of calling CDK's `close()`, which removes the element at
   * once. Detaching returns focus, unblocks the page and leaves the element in
   * place until `animate.leave` finishes.
   */
  close(result?: R): void {
    if (!this.cdkRef.overlayRef.hasAttached()) return;
    this.closing = true;
    this.result = result;
    this.cdkRef.overlayRef.detach();
  }

  ok(): void {
    this.closeUnlessPrevented(this.options.zOnOk);
  }

  cancel(): void {
    this.closeUnlessPrevented(this.options.zOnCancel);
  }

  private closeUnlessPrevented(callback?: OnClickCallback<T>): void {
    const result = callback?.(this.componentInstance as T);
    if (result !== false) this.close(result as R);
  }
}
