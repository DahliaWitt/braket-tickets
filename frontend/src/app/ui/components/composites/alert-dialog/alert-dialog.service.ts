import {inject, Injectable} from '@angular/core';

import type {BraDialogOptions} from '../dialog/dialog.component';
import type {BraDialogRef} from '../dialog/dialog-ref';
import {BraDialogService} from '../dialog/dialog.service';

export type BraAlertDialogOptions<T> = Omit<
  BraDialogOptions<T, unknown>,
  'zClosable' | 'zHideFooter' | 'zVariant'
>;

@Injectable({
  providedIn: 'root',
})
export class BraAlertDialogService {
  private readonly dialog = inject(BraDialogService);

  create<T>(options: BraAlertDialogOptions<T>): BraDialogRef<T> {
    return this.dialog.create({
      ...options,
      zClosable: false,
      zVariant: 'alert',
    });
  }

  confirm<T>(options: BraAlertDialogOptions<T>): BraDialogRef<T> {
    return this.create({
      ...options,
      zOkText: options.zOkText ?? 'Confirm',
      zCancelText: options.zCancelText ?? 'Cancel',
    });
  }

  info<T>(options: BraAlertDialogOptions<T>): BraDialogRef<T> {
    return this.create({
      ...options,
      zOkText: options.zOkText ?? 'OK',
      zCancelText: null,
    });
  }
}
