import {inject} from '@angular/core';
import {type CanDeactivateFn} from '@angular/router';
import {AuthService} from '@/core/services/auth.service';
import {BraAlertDialogService} from '@ui/components/composites/alert-dialog/alert-dialog.service';

export interface HasUnsavedChanges {
  isDirty: () => boolean;
}

export function confirmDiscardUnsavedChanges(
  dialogService: BraAlertDialogService,
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    dialogService.confirm({
      zTitle: 'Unsaved Changes',
      zDescription:
        'You have unsaved changes that will be lost. Are you sure you want to leave?',
      zOkText: 'Discard Changes',
      zCancelText: 'Keep Editing',
      zOkDestructive: true,
      zMaskClosable: false,
      zOnOk: () => resolve(true),
      zOnCancel: () => resolve(false),
    });
  });
}

/**
 * Prompts the user to confirm navigation when a component has unsaved changes.
 * Uses BraAlertDialogService to stay consistent with the app's theme
 * rather than the browser's native confirm() dialog.
 */
export const unsavedChangesGuard: CanDeactivateFn<HasUnsavedChanges> = (
  component,
  _route,
  _state,
  nextState,
) => {
  // A signed-out user cannot keep a protected editor open by cancelling.
  if (
    !component.isDirty() ||
    (/^\/login(?:\?|$)/.test(nextState.url) &&
      !inject(AuthService).isAuthenticated())
  ) {
    return true;
  }

  return confirmDiscardUnsavedChanges(inject(BraAlertDialogService));
};
