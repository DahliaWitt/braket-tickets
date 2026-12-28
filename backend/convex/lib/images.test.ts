import {describe, expect, it} from 'vitest';
import {type ConvexTestInstance, convexTest} from '../setup.testing';
import {api} from '../_generated/api';
import type {Id} from '../_generated/dataModel';
import {areImagesUploadedBy, publishEmailImages, releaseImage} from './images';

async function createUser(
  t: ConvexTestInstance,
  email: string,
): Promise<Id<'users'>> {
  return await t.mutation(api.testing.users.createUserDirectly, {
    email,
    name: 'Test User',
  });
}

async function setupUploadedImage(): Promise<{
  t: ConvexTestInstance;
  uploaderId: Id<'users'>;
  image: Id<'_storage'>;
}> {
  const t = convexTest();
  const uploaderId = await createUser(t, 'uploader@example.com');
  const image = await t.mutation(api.testing.images.seedImage, {
    uploaderUserId: uploaderId,
  });
  return {t, uploaderId, image};
}

/** What is left of an image: the file itself, and the record of its owner. */
async function findImage(
  t: ConvexTestInstance,
  image: Id<'_storage'>,
): Promise<{file: boolean; uploadRecord: boolean}> {
  return await t.run(async (ctx) => ({
    file: (await ctx.db.system.get('_storage', image)) !== null,
    uploadRecord:
      (await ctx.db
        .query('confirmedUploads')
        .withIndex('by_storageId', (q) => q.eq('storageId', image))
        .first()) !== null,
  }));
}

describe('image ownership', () => {
  it.each(['unrecorded', 'malformed'] as const)(
    'rejects a list containing an %s image',
    async (kind) => {
      const {t, uploaderId, image} = await setupUploadedImage();
      const badImage =
        kind === 'malformed'
          ? 'not-a-real-storage-id'
          : await t.mutation(api.testing.images.seedImage, {});

      const accepted = await t.run((ctx) =>
        areImagesUploadedBy(ctx, [image, badImage], uploaderId),
      );

      expect(accepted).toBe(false);
    },
  );
});

describe('publishEmailImages', () => {
  it('records each image once, keeping the first publish time', async () => {
    const {t, image} = await setupUploadedImage();
    const listPublished = () =>
      t.run((ctx) => ctx.db.query('richEmailImages').take(10));

    await t.run((ctx) => publishEmailImages(ctx, [image, image]));
    const afterFirstSend = await listPublished();
    await t.run((ctx) => publishEmailImages(ctx, [image]));

    expect(afterFirstSend).toHaveLength(1);
    expect(await listPublished()).toEqual(afterFirstSend);
  });
});

describe('releaseImage', () => {
  it('deletes the file and its upload record', async () => {
    const {t, image} = await setupUploadedImage();

    await t.run((ctx) => releaseImage(ctx, image));

    expect(await findImage(t, image)).toEqual({
      file: false,
      uploadRecord: false,
    });
  });

  it('keeps an image that a sent email links to', async () => {
    const {t, image} = await setupUploadedImage();
    await t.run((ctx) => publishEmailImages(ctx, [image]));

    await t.run((ctx) => releaseImage(ctx, image));

    expect(await findImage(t, image)).toEqual({file: true, uploadRecord: true});
  });

  it.each(['event', 'community'] as const)(
    'keeps an image that another %s still uses',
    async (user) => {
      const {t, image} = await setupUploadedImage();
      const organizerId = await t.mutation(
        api.testing.communities.seedOrganizer,
        {name: 'Org', logoStorageId: user === 'community' ? image : undefined},
      );
      if (user === 'event') {
        await t.mutation(api.testing.events.seedEvent, {
          title: 'Event',
          date: '2030-05-01T20:00:00.000Z',
          organizerId,
          poster: image,
        });
      }

      await t.run((ctx) => releaseImage(ctx, image));

      expect(await findImage(t, image)).toEqual({
        file: true,
        uploadRecord: true,
      });
    },
  );

  it('ignores files that are already gone', async () => {
    const {t, image} = await setupUploadedImage();

    await t.run(async (ctx) => {
      await releaseImage(ctx, image);
      await releaseImage(ctx, image);
    });

    expect((await findImage(t, image)).file).toBe(false);
  });
});
