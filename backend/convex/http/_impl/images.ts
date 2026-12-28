import {internal} from '../../_generated/api';
import type {ActionCtx} from '../../_generated/server';

const IMAGE_PATH_PREFIX = '/api/images/';

/** Not cached, because the image may be published in an email later. */
function notFound(): Response {
  return new Response('Not found', {
    status: 404,
    headers: {'Cache-Control': 'no-store'},
  });
}

/**
 * `GET /api/images/{storageId}`: serves the images used in sent emails.
 *
 * There is no sign-in, because email apps can't send one. Only images recorded in
 * `richEmailImages` are served, so event posters, community logos and unsent
 * drafts return 404. An id always points to the same file, so responses can be
 * cached for good.
 */
export async function handlePublicImageGet(
  ctx: ActionCtx,
  request: Request,
): Promise<Response> {
  const url = new URL(request.url);
  const prefixIndex = url.pathname.indexOf(IMAGE_PATH_PREFIX);
  if (prefixIndex < 0) {
    return notFound();
  }
  const rawId = url.pathname.slice(prefixIndex + IMAGE_PATH_PREFIX.length);
  if (rawId.length === 0) {
    return notFound();
  }

  let storageId: string;
  try {
    storageId = decodeURIComponent(rawId);
  } catch {
    return notFound();
  }

  const published = await ctx.runQuery(
    internal.storage.files.getPublishedEmailImage,
    {storageId},
  );
  if (published === null) {
    return notFound();
  }

  const blob = await ctx.storage.get(published.storageId);
  if (blob === null) {
    return notFound();
  }

  return new Response(blob, {
    status: 200,
    headers: {
      'Content-Type': published.contentType,
      // Never let the browser MIME-sniff user-uploaded bytes into an executable
      // type — defends against image/HTML polyglots served on the site domain.
      'X-Content-Type-Options': 'nosniff',
      // Content-addressed id → immutable, cache aggressively (1 year).
      'Cache-Control': 'public, max-age=31536000, immutable',
    },
  });
}
