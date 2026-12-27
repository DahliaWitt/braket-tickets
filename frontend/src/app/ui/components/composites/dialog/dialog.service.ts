import {Dialog, DIALOG_DATA} from '@angular/cdk/dialog';
import {inject, Injectable, type Type} from '@angular/core';

import {mergeMap, startWith} from 'rxjs';

import {generateId} from '@ui/utils/merge-classes';

import {BraDialogRef} from './dialog-ref';
import {
  BraDialogComponent,
  BraDialogOptions,
  BraDialogTextComponent,
} from './dialog.component';
import {TOP_DIALOG_PANE} from './top-dialog-pane';

export const BRA_MODAL_DATA = DIALOG_DATA;

@Injectable({
  providedIn: 'root',
})
export class BraDialogService {
  private readonly dialog = inject(Dialog);
  private readonly topDialogPane = inject(TOP_DIALOG_PANE);

  constructor() {
    this.dialog.afterOpened
      .pipe(
        mergeMap(({overlayRef}) =>
          overlayRef.detachments().pipe(startWith(undefined)),
        ),
      )
      .subscribe(() => {
        // A closing dialog stays in `openDialogs` until its exit animation ends.
        const top = this.dialog.openDialogs.findLast(({overlayRef}) =>
          overlayRef.hasAttached(),
        );
        this.topDialogPane.set(top?.overlayRef.overlayElement);
      });
  }

  create<T, U>(options: BraDialogOptions<T, U>): BraDialogRef<T> {
    const id = generateId('dialog');
    const content = options.zContent;
    let dialogRef!: BraDialogRef<T>;

    try {
      this.dialog.open<unknown, U, T>(
        !content || typeof content === 'string'
          ? (BraDialogTextComponent as Type<T>)
          : content,
        {
          id,
          role: options.zVariant === 'alert' ? 'alertdialog' : 'dialog',
          ariaLabelledBy: options.zTitle ? `${id}-title` : null,
          ariaDescribedBy: options.zDescription ? `${id}-description` : null,
          backdropClass: ['cdk-overlay-dark-backdrop', 'bra-dialog-backdrop'],
          data: options.zData,
          viewContainerRef: options.zViewContainerRef,
          // BraDialogRef owns dismissal so the exit animation can play.
          disableClose: true,
          closeOnOverlayDetachments: false,
          container: {
            type: BraDialogComponent,
            providers: () => [{provide: BraDialogOptions, useValue: options}],
          },
          providers: (cdkRef, _config, outlet) => {
            const container = outlet as BraDialogComponent;
            dialogRef = new BraDialogRef<T>(cdkRef, options, container);
            container.dialogRef = dialogRef;
            return [
              {provide: BraDialogRef, useValue: dialogRef},
              {provide: BraDialogOptions, useValue: options},
            ];
          },
          templateContext: () => ({dialogRef}),
        },
      );
    } catch (error) {
      // CDK shows the container before it builds the content, and leaves it up.
      (dialogRef as BraDialogRef<T> | undefined)?.close();
      throw error;
    }

    return dialogRef;
  }
}
