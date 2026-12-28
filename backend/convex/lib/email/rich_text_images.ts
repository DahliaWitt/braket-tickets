import type {RichBodyDoc, RichTextNode} from './rich_text_validator';

/**
 * Collects every image-node `storageId` (in document order, may contain
 * duplicates) from a validated rich body document.
 */
export function collectImageStorageIds(doc: RichBodyDoc): string[] {
  const ids: string[] = [];
  const visit = (node: RichTextNode): void => {
    if (node.type === 'image') {
      const storageId = node.attrs?.['storageId'];
      if (typeof storageId === 'string') {
        ids.push(storageId);
      }
    }
    for (const child of node.content ?? []) {
      visit(child);
    }
  };
  visit(doc);
  return ids;
}

/**
 * Builds a `storageId -> durable image URL` map for the renderer. The URL is
 * the public, server-owned image route on the Convex site domain
 * (`{apiSiteBase}/api/images/{storageId}`); it is NOT signed and does not
 * expire, so sent emails keep their images indefinitely.
 */
export function buildImageUrlMap(
  storageIds: readonly string[],
  apiSiteBase: string,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const storageId of storageIds) {
    map.set(
      storageId,
      `${apiSiteBase}/api/images/${encodeURIComponent(storageId)}`,
    );
  }
  return map;
}
