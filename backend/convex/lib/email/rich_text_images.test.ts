import {describe, expect, it} from 'vitest';
import {buildImageUrlMap, collectImageStorageIds} from './rich_text_images';
import type {RichBodyDoc} from './rich_text_validator';

describe('collectImageStorageIds', () => {
  it('collects storage ids from nested image nodes in document order', () => {
    const doc: RichBodyDoc = {
      type: 'doc',
      content: [
        {type: 'image', attrs: {storageId: 'a', alt: ''}},
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [{type: 'image', attrs: {storageId: 'b', alt: ''}}],
            },
          ],
        },
        {type: 'paragraph', content: [{type: 'text', text: 'x'}]},
      ],
    };
    expect(collectImageStorageIds(doc)).toEqual(['a', 'b']);
  });

  it('returns an empty array for a document with no images', () => {
    const doc: RichBodyDoc = {
      type: 'doc',
      content: [{type: 'paragraph', content: [{type: 'text', text: 'x'}]}],
    };
    expect(collectImageStorageIds(doc)).toEqual([]);
  });
});

describe('buildImageUrlMap', () => {
  it('maps each storage id to a durable /api/images/<id> url on the base', () => {
    const map = buildImageUrlMap(['sid1', 'sid2'], 'https://acme.convex.site');
    expect(map.get('sid1')).toBe('https://acme.convex.site/api/images/sid1');
    expect(map.get('sid2')).toBe('https://acme.convex.site/api/images/sid2');
  });

  it('url-encodes the storage id', () => {
    const map = buildImageUrlMap(['a/b'], 'https://acme.convex.site');
    expect(map.get('a/b')).toBe('https://acme.convex.site/api/images/a%2Fb');
  });
});
