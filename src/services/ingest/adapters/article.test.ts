/**
 * Tests for the article adapter: discovery limited to trusted domains, and page extraction.
 *
 * Contents: discovery filtering and link unwrapping, fetch of a readable page, rejection of short or failed pages.
 *
 * Notes: the network and the domain list are faked.
 *
 * Used by: `pnpm test:ingest`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ArticleAdapter } from './article';

const domains = vi.hoisted(() => ({ rows: [] as { host: string }[] }));
vi.mock('@/services/db/client', () => ({
  getDb: () => ({ select: () => ({ from: () => ({ where: async () => domains.rows }) }) }),
}));

const serve = (body: string, status = 200) => {
  const fetch = vi.fn().mockImplementation(async () => new Response(body, { status }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
};
const phone = { id: 'p', slug: 'acme-one', brand: 'Acme', model: 'One', launchDate: null };
const link = (href: string) => `<a class="result-link" href="${href}">Review</a>`;
const candidate = {
  url: 'https://reviews.example/one',
  title: '',
  author: null,
  channel: null,
  language: 'en',
  publishedAt: null,
  raw: {},
};

describe('ArticleAdapter', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps only results on trusted domains, once each', async () => {
    domains.rows = [{ host: 'reviews.example' }, { host: 'youtube.com' }];
    const wrapped = `//duckduckgo.com/l/?uddg=${encodeURIComponent('https://www.reviews.example/one')}`;
    serve(
      link(wrapped) +
        link(wrapped) +
        link('https://youtube.com/watch?v=1') +
        link('https://spam.example/one'),
    );
    const found = await new ArticleAdapter().discover(phone, { limit: 5 });
    expect(found.map((c) => c.url)).toEqual(['https://www.reviews.example/one']);
  });

  it('does not search when no domain is trusted', async () => {
    domains.rows = [{ host: 'reddit.com' }];
    const fetch = serve('');
    await expect(new ArticleAdapter().discover(phone, { limit: 5 })).resolves.toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('extracts the article text and takes its title', async () => {
    const paragraph = 'The battery lasts through a long day of mixed use and charges quickly. ';
    serve(
      `<html><head><title>Acme One review</title></head><body><article><h1>Acme One review</h1><p>${paragraph.repeat(10)}</p></article></body></html>`,
    );
    const source = await new ArticleAdapter().fetch(candidate);
    expect(source.body).toContain('battery lasts through a long day');
    expect(source.candidate.title).toContain('Acme One review');
    expect(source.contentHash).toBeTruthy();
    expect(new ArticleAdapter().chunk(source).length).toBeGreaterThan(0);
  });

  it('rejects a page that is too short, and an HTTP error', async () => {
    serve('<html><body><article><p>Subscribe to read.</p></article></body></html>');
    await expect(new ArticleAdapter().fetch(candidate)).rejects.toThrow('too short');
    serve('nope', 403);
    await expect(new ArticleAdapter().fetch(candidate)).rejects.toThrow('HTTP 403');
  });
});
