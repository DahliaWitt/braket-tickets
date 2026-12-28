import {toast} from 'ngx-sonner';
import {type BrowserPlatformService} from '@/core/services/browser-platform.service';
import {logger} from '@/utils/logger';

export interface CopyWithToastOptions {
  successMessage: string;
  /** When set, shows an error toast if clipboard write fails. */
  errorMessage?: string;
  /** Message passed to `logger.error` on failure; defaults to `errorMessage`. */
  logMessage?: string;
}

/**
 * Copies `text` to the clipboard through {@link BrowserPlatformService} and
 * emits consistent toast/log feedback. Returns `true` when the copy succeeds.
 */
export async function copyWithToast(
  browser: Pick<BrowserPlatformService, 'writeClipboardText'>,
  text: string,
  options: CopyWithToastOptions,
): Promise<boolean> {
  try {
    await browser.writeClipboardText(text);
    toast.success(options.successMessage);
    return true;
  } catch (error) {
    const logMessage = options.logMessage ?? options.errorMessage;
    if (logMessage) {
      logger.error(logMessage, error);
    }
    if (options.errorMessage) {
      toast.error(options.errorMessage);
    }
    return false;
  }
}
