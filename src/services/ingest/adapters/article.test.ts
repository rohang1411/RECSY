/**
 * Tests for the article adapter: page extraction and what it refuses.
 *
 * Contents: fetch of a readable page, rejection of short, failed, disallowed and unlicensed pages, and no search.
 *
 * Notes: the network is faked.
 *
 * Used by: `pnpm test:ingest`.
 */
import { describe, expect, it, vi } from 'vitest';

import { makePoliteHttp } from '../http';
import { ArticleAdapter } from './article';

function adapterServing(body: string, status = 200, robots = '') {
  const fetch = vi.fn(async (url: RequestInfo | URL) =>
    String(url).endsWith('/robots.txt') ? new Response(robots) : new Response(body, { status }),
  );
  const http = makePoliteHttp({
    fetchImpl: fetch as unknown as typeof globalThis.fetch,
    rateLimitOptions: { defaultMs: 0, jitter: 0 },
  });
  return { adapter: new ArticleAdapter({ http }), fetch };
}
const phone = { id: 'p', slug: 'acme-one', brand: 'Acme', model: 'One', launchDate: null };
const candidate = {
  url: 'https://reviews.example/one',
  title: '',
  author: null,
  channel: null,
  language: 'en',
  publishedAt: null,
  raw: {},
};
const paragraph = 'The battery lasts through a long day of mixed use and charges quickly. ';
const page = `<html><head><title>Acme One review</title></head><body><article><h1>Acme One review</h1><p>${paragraph.repeat(10)}</p></article></body></html>`;

describe('ArticleAdapter', () => {
  it('discovers nothing and searches nowhere', async () => {
    const { adapter, fetch } = adapterServing(page);
    await expect(adapter.discover(phone, { limit: 5 })).resolves.toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('extracts the article text and takes its title', async () => {
    const { adapter } = adapterServing(page);
    const source = await adapter.fetch(candidate);
    expect(source.body).toContain('battery lasts through a long day');
    expect(source.candidate.title).toContain('Acme One review');
    expect(source.contentHash).toBeTruthy();
    expect(adapter.chunk(source).length).toBeGreaterThan(0);
  });

  it('rejects a page that is too short, and an HTTP error', async () => {
    const short = adapterServing(
      '<html><body><article><p>Subscribe to read.</p></article></body></html>',
    );
    await expect(short.adapter.fetch(candidate)).rejects.toThrow('too short');
    await expect(adapterServing('nope', 403).adapter.fetch(candidate)).rejects.toThrow('HTTP 403');
  });

  it('does not fetch a page that robots.txt disallows', async () => {
    const { adapter, fetch } = adapterServing(page, 200, 'User-agent: *\nDisallow: /one');
    await expect(adapter.fetch(candidate)).rejects.toThrow('robots.txt disallowed');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('does not collect from a site whose licence forbids it', async () => {
    const { adapter, fetch } = adapterServing(page);
    await expect(
      adapter.fetch({ ...candidate, url: 'https://www.gsmarena.com/acme_one-review-1.php' }),
    ).rejects.toThrow('licence');
    expect(fetch).not.toHaveBeenCalled();
  });
});
