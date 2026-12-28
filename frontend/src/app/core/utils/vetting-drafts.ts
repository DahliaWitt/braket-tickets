const PREFIX = 'vetting-form-';

/** Where one person's unsent answers to one community are kept in this tab. */
export function vettingDraftKey(userId: string, routeId: string): string {
  return `${PREFIX}${userId}-${routeId}`;
}

/** Deletes saved answers in this tab, except those of `keepUserId`. */
export function clearVettingDrafts(keepUserId?: string): void {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (!key.startsWith(PREFIX)) continue;
      if (keepUserId && key.startsWith(vettingDraftKey(keepUserId, ''))) {
        continue;
      }
      sessionStorage.removeItem(key);
    }
  } catch {
    // Without sessionStorage there are no drafts to delete.
  }
}
