import {BraDialogHarness} from '../dialog/dialog.component.harness';

export class BraAlertDialogComponentHarness extends BraDialogHarness {
  static override hostSelector = 'bra-dialog[role="alertdialog"]';
}

export {BraAlertDialogComponentHarness as BraAlertDialogHarness};
