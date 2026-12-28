import {describe, expect, it, onTestFinished, vi} from 'vitest';
import {MAX_IMAGE_BYTES} from '@shared/images';
import {api} from '../../_generated/api';
import type {ActionCtx} from '../../_generated/server';
import {type ConvexTestInstance, convexTest} from '../../setup.testing';
import {createImageUploadHandlers} from './image_upload';

const SITE_URL = 'https://braket.example';
const {handleImageUploadPost} = createImageUploadHandlers({
  allowedOrigins: [SITE_URL],
  effectiveSiteUrl: SITE_URL,
  emailSiteUrl: SITE_URL,
});

const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  ),
  (character) => character.charCodeAt(0),
);

function jpegOfSize(byteLength: number): Uint8Array<ArrayBuffer> {
  const jpeg = new Uint8Array(byteLength);
  jpeg.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
  return jpeg;
}

/** The same PNG with the chunk that marks it as animated. */
function animatedPng(): Uint8Array<ArrayBuffer> {
  const endOfHeaderChunk = 33;
  const animationChunk = new Uint8Array(20);
  animationChunk.set([0, 0, 0, 8, 0x61, 0x63, 0x54, 0x4c]);
  return Uint8Array.from([
    ...PNG.subarray(0, endOfHeaderChunk),
    ...animationChunk,
    ...PNG.subarray(endOfHeaderChunk),
  ]);
}

async function upload(
  t: Pick<ConvexTestInstance, 'run'>,
  body: BodyInit,
  contentType = 'image/png',
): Promise<{status: number; body: Record<string, string>}> {
  return await t.run(async (ctx) => {
    const response = await handleImageUploadPost(
      ctx as unknown as ActionCtx,
      new Request(`${SITE_URL}/api/images`, {
        method: 'POST',
        headers: {'Content-Type': contentType, Origin: SITE_URL},
        body,
      }),
    );
    return {status: response.status, body: await response.json()};
  });
}

async function listStoredFiles(t: ConvexTestInstance) {
  return await t.run(async (ctx) => ({
    files: await ctx.db.system.query('_storage').take(10),
    uploads: await ctx.db.query('confirmedUploads').take(10),
  }));
}

async function setupSignedInUser() {
  const t = convexTest();
  const userId = await t.mutation(api.testing.users.createUserDirectly, {
    email: 'uploader@example.com',
    name: 'Uploader',
  });
  return {t, userId, asUser: t.withIdentity({subject: userId})};
}

describe('POST /api/images', () => {
  it('stores the image for its uploader, typed by its contents', async () => {
    const {t, userId, asUser} = await setupSignedInUser();

    // The client claims HTML; the bytes are a PNG.
    const response = await upload(asUser, PNG, 'text/html');

    expect(response.status).toBe(200);
    expect(response.body['url']).toEqual(expect.any(String));
    const {files, uploads} = await listStoredFiles(t);
    expect(files).toEqual([
      expect.objectContaining({
        _id: response.body['storageId'],
        contentType: 'image/png',
      }),
    ]);
    expect(uploads).toEqual([
      expect.objectContaining({
        storageId: response.body['storageId'],
        uploaderUserId: userId,
      }),
    ]);
  });

  it('accepts animated PNGs and files at exactly the size limit', async () => {
    const {t, asUser} = await setupSignedInUser();

    expect((await upload(asUser, animatedPng())).status).toBe(200);
    expect((await upload(asUser, jpegOfSize(MAX_IMAGE_BYTES))).status).toBe(
      200,
    );

    const {files} = await listStoredFiles(t);
    expect(files.map((file) => file.contentType)).toEqual([
      'image/png',
      'image/jpeg',
    ]);
  });

  it.each([
    {problem: 'too large', body: jpegOfSize(MAX_IMAGE_BYTES + 1), status: 413},
    {problem: 'not an image', body: '<script>alert(1)</script>', status: 415},
    {
      problem: 'an SVG',
      body: '<svg xmlns="http://www.w3.org/2000/svg"/>',
      status: 415,
    },
    {problem: 'an unsupported format', body: '%PDF-1.4', status: 415},
    {problem: 'empty', body: '', status: 415},
  ])('stores nothing when the file is $problem', async ({body, status}) => {
    const {t, asUser} = await setupSignedInUser();

    const response = await upload(asUser, body);

    expect(response).toEqual({status, body: {error: expect.any(String)}});
    expect(await listStoredFiles(t)).toEqual({files: [], uploads: []});
  });

  it('stores nothing for a signed-out visitor', async () => {
    const t = convexTest();

    expect((await upload(t, PNG)).status).toBe(401);

    expect(await listStoredFiles(t)).toEqual({files: [], uploads: []});
  });

  it('stops a user after 10 uploads in a minute', async () => {
    // The limiter starts its window up to a minute back, at random. Zero
    // starts it at the first call, so it cannot end halfway through the test.
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    onTestFinished(() => {
      random.mockRestore();
    });

    const {asUser} = await setupSignedInUser();
    for (let i = 0; i < 10; i += 1) {
      expect((await upload(asUser, PNG)).status).toBe(200);
    }

    expect((await upload(asUser, PNG)).status).toBe(429);
  });
});
