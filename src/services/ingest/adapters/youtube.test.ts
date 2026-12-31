/**
 * Tests for YouTube search discovery.
 *
 * Contents: results about a sibling model must not be returned for a phone, and they must not use up the limit.
 * Notes: `youtubei.js` is mocked, so nothing touches the network.
 * Used by: `pnpm test:ingest`.
 */
import { describe, expect, it, vi } from 'vitest';

import type { PhoneRef } from '../types';
import { YouTubeAdapter } from './youtube';

const titles = vi.hoisted(() => ({ current: [] as string[] }));

vi.mock('youtubei.js', () => ({
  Log: { setLevel: () => {}, Level: { NONE: 0 } },
  Innertube: {
    create: async () => ({
      search: async () => ({
        results: titles.current.map((title, i) => ({ id: `video${i}`, title: { text: title } })),
      }),
    }),
  },
}));

const phone = (brand: string, model: string): PhoneRef => ({
  id: 'p1',
  slug: `${brand}-${model}`.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
  brand,
  model,
  launchDate: null,
});

async function discover(target: PhoneRef, results: string[], limit = 10): Promise<string[]> {
  titles.current = results;
  const found = await new YouTubeAdapter().discover(target, { limit });
  return found.map((c) => c.title);
}

describe('YouTubeAdapter.discover', () => {
  it('drops videos about sibling models', async () => {
    const found = await discover(phone('Samsung', 'Galaxy S23'), [
      'Samsung Galaxy S23 Ultra review',
      'Galaxy S23 FE after 6 months',
      'Galaxy S23+ camera test',
      'Galaxy S23 review: the small one',
      'Best phones of the year',
    ]);
    expect(found).toEqual(['Galaxy S23 review: the small one']);
  });

  it('fills the limit from matching videos only', async () => {
    const found = await discover(
      phone('Google', 'Pixel 8a'),
      ['Pixel 8 Pro review', 'Google Pixel 8a review', 'Pixel 8a one year later'],
      2,
    );
    expect(found).toEqual(['Google Pixel 8a review', 'Pixel 8a one year later']);
  });

  it('accepts names written without 5G or parentheses', async () => {
    expect(await discover(phone('Samsung', 'Galaxy M36 5G'), ['Galaxy M36 unboxing'])).toHaveLength(
      1,
    );
    expect(
      await discover(phone('Nothing', 'Phone (2a)'), ['Nothing Phone 2a review']),
    ).toHaveLength(1);
    expect(
      await discover(phone('Nothing', 'Phone (2a)'), ['Nothing Phone 2a Plus review']),
    ).toEqual([]);
  });
});
