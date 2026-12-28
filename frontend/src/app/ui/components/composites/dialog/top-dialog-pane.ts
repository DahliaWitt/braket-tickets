import {InjectionToken, signal} from '@angular/core';

/**
 * Overlay pane of the topmost open dialog. Kept apart from the dialog service
 * so the app shell can read it without loading CDK Dialog at startup.
 */
export const TOP_DIALOG_PANE = new InjectionToken('TopDialogPane', {
  providedIn: 'root',
  factory: () => signal<HTMLElement | undefined>(undefined),
});
