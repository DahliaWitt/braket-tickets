import type {BrowserPlatformService} from './browser-platform.service';

export const GUEST_LIST_TOKEN_STORAGE_PREFIX = 'bt-guest-list-token:';
export const GUEST_LIST_RECENT_ASSIGNMENT_STORAGE_KEY =
  'bt-guest-list-recent-assignment';
/**
 * sessionStorage key for an emailed-link token that was scrubbed from the URL
 * but has not had a definitive server answer yet (tab-scoped).
 */
export const GUEST_LIST_PENDING_TOKEN_SESSION_KEY =
  'bt-guest-list-pending-token';

type GuestListCredentialStorage = Pick<
  BrowserPlatformService,
  | 'removeLocalStorageItem'
  | 'removeLocalStorageItemsWithPrefix'
  | 'removeSessionStorageItem'
>;

export function guestListTokenStorageKey(assignmentId: string): string {
  return `${GUEST_LIST_TOKEN_STORAGE_PREFIX}${assignmentId}`;
}

export function forgetAllGuestListCredentials(
  storage: GuestListCredentialStorage,
): void {
  storage.removeLocalStorageItemsWithPrefix(GUEST_LIST_TOKEN_STORAGE_PREFIX);
  storage.removeLocalStorageItem(GUEST_LIST_RECENT_ASSIGNMENT_STORAGE_KEY);
  storage.removeSessionStorageItem(GUEST_LIST_PENDING_TOKEN_SESSION_KEY);
}
