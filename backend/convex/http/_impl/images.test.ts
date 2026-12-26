import {describe, expect, it, vi} from 'vitest';
import type {ActionCtx} from '../../_generated/server';
import {convexTest} from '../../setup.testing';
import {api, internal} from '../../_generated/api';
import type {Id} from '../../_generated/dataModel';
import {publishEmailImages, releaseImage} from '../../lib/images';
import {handlePublicImageGet} from './images';

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

const SITE = 'https://acme.convex.site';

function createCtx(overrides?: {
  runQuery?: ReturnType<typeof vi.fn>;
  storageGet?: ReturnType<typeof vi.fn>;
}): ActionCtx {
  return {
    runQuery: overrides?.runQuery ?? vi.fn(),
    storage: {get: overrides?.storageGet ?? vi.fn()},
  } as unknown as ActionCtx;
}

describe('handlePublicImageGet — route behavior', () => {
  it('streams a confirmed image with its content-type and an immutable cache', async () => {
    const blob = new Blob([PNG_BYTES.buffer as ArrayBuffer], {
      type: 'image/png',
    });
    const runQuery = vi
      .fn()
      .mockResolvedValue({storageId: 'sid1', contentType: 'image/png'});
    const storageGet = vi.fn().mockResolvedValue(blob);
    const ctx = createCtx({runQuery, storageGet});

    const res = await handlePublicImageGet(
      ctx,
      new Request(`${SITE}/api/images/sid1`),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/png');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Cache-Control')).toContain('immutable');
    const body = new Uint8Array(await res.arrayBuffer());
    expect(Array.from(body)).toEqual(Array.from(PNG_BYTES));
    // The query is asked for exactly the decoded path id.
    expect(runQuery).toHaveBeenCalledWith(
      internal.storage.files.getPublishedEmailImage,
      {storageId: 'sid1'},
    );
  });

  it('returns 404 (no-store) when the id is not a published email image', async () => {
    const runQuery = vi.fn().mockResolvedValue(null);
    const ctx = createCtx({runQuery});

    const res = await handlePublicImageGet(
      ctx,
      new Request(`${SITE}/api/images/unconfirmed`),
    );

    expect(res.status).toBe(404);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('returns 404 without querying when the id segment is empty', async () => {
    const runQuery = vi.fn();
    const ctx = createCtx({runQuery});

    const res = await handlePublicImageGet(
      ctx,
      new Request(`${SITE}/api/images/`),
    );

    expect(res.status).toBe(404);
    expect(runQuery).not.toHaveBeenCalled();
  });

  it('decodes a percent-encoded id before querying', async () => {
    const runQuery = vi.fn().mockResolvedValue(null);
    const ctx = createCtx({runQuery});

    await handlePublicImageGet(ctx, new Request(`${SITE}/api/images/a%2Fb`));

    expect(runQuery).toHaveBeenCalledWith(
      internal.storage.files.getPublishedEmailImage,
      {storageId: 'a/b'},
    );
  });
});

describe('getPublishedEmailImage — DB gate', () => {
  async function seedUploadedImage(contentType?: string): Promise<{
    t: ReturnType<typeof convexTest>;
    storageId: Id<'_storage'>;
  }> {
    const t = convexTest();
    const uploaderUserId = await t.mutation(
      api.testing.users.createUserDirectly,
      {email: 'uploader@example.com', name: 'Uploader'},
    );
    const storageId = await t.mutation(api.testing.images.seedImage, {
      uploaderUserId,
      contentType,
    });
    return {t, storageId};
  }

  /** Marks the image as published in a sent email (the send-handler step). */
  async function publish(
    t: ReturnType<typeof convexTest>,
    storageId: Id<'_storage'>,
  ): Promise<void> {
    await t.run((ctx) => publishEmailImages(ctx, [storageId]));
  }

  it('resolves a confirmed AND email-published upload', async () => {
    const {t, storageId} = await seedUploadedImage();
    await publish(t, storageId);
    const resolved = await t.query(
      internal.storage.files.getPublishedEmailImage,
      {storageId},
    );
    expect(resolved?.storageId).toBe(storageId);
    expect(typeof resolved?.contentType).toBe('string');
  });

  it('returns null for a confirmed upload never published in an email (poster scenario)', async () => {
    const {t, storageId} = await seedUploadedImage();
    const resolved = await t.query(
      internal.storage.files.getPublishedEmailImage,
      {storageId},
    );
    expect(resolved).toBeNull();
  });

  it('keeps serving after the event that also used the image drops it', async () => {
    const {t, storageId} = await seedUploadedImage();
    await publish(t, storageId);

    await t.run((ctx) => releaseImage(ctx, storageId));

    const resolved = await t.query(
      internal.storage.files.getPublishedEmailImage,
      {storageId},
    );
    expect(resolved?.storageId).toBe(storageId);
  });

  it('returns null (fail closed) for a malformed id', async () => {
    const t = convexTest();
    const resolved = await t.query(
      internal.storage.files.getPublishedEmailImage,
      {storageId: 'not-a-real-storage-id'},
    );
    expect(resolved).toBeNull();
  });

  it('clamps a non-image stored content-type to octet-stream (polyglot defense)', async () => {
    // Files stored before uploads were typed by their contents can carry
    // whatever type the client sent.
    const {t, storageId} = await seedUploadedImage('text/html');
    await publish(t, storageId);
    const resolved = await t.query(
      internal.storage.files.getPublishedEmailImage,
      {storageId},
    );
    expect(resolved?.contentType).toBe('application/octet-stream');
  });
});
