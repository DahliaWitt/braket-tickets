import {convexTest} from '../setup.testing';
import {describe, it, expect} from 'vitest';
import {api} from '../_generated/api';
import type {Id} from '../_generated/dataModel';

const IMAGE_URL = 'https://example.com/avatar.png';

async function seedUserWithNameAndImage(
  t: ReturnType<typeof convexTest>,
  email: string,
): Promise<Id<'users'>> {
  const userId = await t.mutation(api.testing.users.createUserDirectly, {
    name: 'Original Name',
    email,
  });
  await t
    .withIdentity({subject: userId})
    .mutation(api.users.profile.update, {image: IMAGE_URL});
  return userId;
}

async function readUser(t: ReturnType<typeof convexTest>, userId: Id<'users'>) {
  return await t.run(async (ctx) => await ctx.db.get('users', userId));
}

describe('users.profile.update', () => {
  it('keeps the stored image when only the name is sent', async () => {
    const t = convexTest();
    const userId = await seedUserWithNameAndImage(t, 'name-only@example.com');

    await t
      .withIdentity({subject: userId})
      .mutation(api.users.profile.update, {name: 'New Name'});

    const user = await readUser(t, userId);
    expect(user?.name).toBe('New Name');
    expect(user?.image).toBe(IMAGE_URL);
  });

  it('keeps the stored name when only the image is sent', async () => {
    const t = convexTest();
    const userId = await seedUserWithNameAndImage(t, 'image-only@example.com');

    await t.withIdentity({subject: userId}).mutation(api.users.profile.update, {
      image: 'https://example.com/new.png',
    });

    const user = await readUser(t, userId);
    expect(user?.name).toBe('Original Name');
    expect(user?.image).toBe('https://example.com/new.png');
  });

  it('changes nothing when no fields are sent', async () => {
    const t = convexTest();
    const userId = await seedUserWithNameAndImage(t, 'no-fields@example.com');

    await t
      .withIdentity({subject: userId})
      .mutation(api.users.profile.update, {});

    const user = await readUser(t, userId);
    expect(user?.name).toBe('Original Name');
    expect(user?.image).toBe(IMAGE_URL);
  });

  it.each([
    ['empty', ''],
    ['whitespace-only', '   '],
  ])(
    'rejects an %s name and keeps the stored profile',
    async (_label, name) => {
      const t = convexTest();
      const userId = await seedUserWithNameAndImage(
        t,
        `blank-name-${name.length}@example.com`,
      );

      await expect(
        t
          .withIdentity({subject: userId})
          .mutation(api.users.profile.update, {name}),
      ).rejects.toThrow('Name is required');

      const user = await readUser(t, userId);
      expect(user?.name).toBe('Original Name');
      expect(user?.image).toBe(IMAGE_URL);
    },
  );

  it.each([
    ['empty', ''],
    ['whitespace-only', '   '],
  ])(
    'rejects an %s image and keeps the stored profile',
    async (_label, image) => {
      const t = convexTest();
      const userId = await seedUserWithNameAndImage(
        t,
        `blank-image-${image.length}@example.com`,
      );

      await expect(
        t
          .withIdentity({subject: userId})
          .mutation(api.users.profile.update, {image}),
      ).rejects.toThrow('Image is required');

      const user = await readUser(t, userId);
      expect(user?.name).toBe('Original Name');
      expect(user?.image).toBe(IMAGE_URL);
    },
  );
});
