/**
 * Article adapter.
 *
 * Discovery: none. Article URLs come from the editorial feeds (`scripts/source-watch.ts` queues them) or from
 * `pnpm ingest --url`. The project has no search API, and search result pages are not scraped: the search
 * engine turns bots away, and posing as a browser to get past that is not acceptable.
 *
 * Fetch:
 *   - GET the URL through `PoliteHttp`, which names the bot, obeys robots.txt and spaces requests.
 *   - Parse HTML with `linkedom` (lightweight DOM impl).
 *   - Run `@mozilla/readability` (the same algorithm Firefox Reader View uses).
 *   - Persist the extracted plaintext as the canonical body.
 *
 * Chunking is delegated to the shared sentence-aligned chunker.
 *
 * Limitations:
 *   - Sites that hard-block bots will return a low-content page → we throw
 *     `NotFoundError` so the orchestrator records the failure and moves on.
 *   - JS-rendered single-page apps yield empty bodies; we don't headless-
 *     render. Acceptable for tech-blog / mainstream review sites.
 */
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';

import { NotFoundError } from '@/lib/errors';

import { chunkText } from '../chunking';
import { hashContent } from '../hashing';
import { makePoliteHttp, type PoliteHttp } from '../http';
import { mayBeCollected } from '../licence';
import { extractPublishedDate } from '../published-date';
import type {
  DiscoverOpts,
  PhoneRef,
  RawChunk,
  RawSource,
  SourceAdapter,
  SourceCandidate,
} from '../types';

const MIN_BODY_CHARS = 400;

export class ArticleAdapter implements SourceAdapter {
  readonly type = 'article' as const;
  private readonly http: PoliteHttp;

  constructor(opts: { readonly http?: PoliteHttp } = {}) {
    this.http = opts.http ?? makePoliteHttp();
  }

  async discover(_phone: PhoneRef, _opts: DiscoverOpts): Promise<SourceCandidate[]> {
    return [];
  }

  async fetch(candidate: SourceCandidate): Promise<RawSource> {
    if (!mayBeCollected(candidate.url)) {
      throw new NotFoundError('page whose licence permits this use', { url: candidate.url });
    }
    const { body: html } = await this.http.get(candidate.url, {
      accept: 'text/html,application/xhtml+xml',
    });
    // Plan 35 WP-27: read the date from the raw page before extraction strips the metadata tags.
    const publishedAt = candidate.publishedAt ?? extractPublishedDate(html);
    const extracted = extractArticle(html, candidate.url);

    if (!extracted.text || extracted.text.length < MIN_BODY_CHARS) {
      throw new NotFoundError(
        'Article body too short or unparseable — likely paywalled, JS-rendered, or blocked.',
        { url: candidate.url, length: extracted.text?.length ?? 0 },
      );
    }

    const body = normalizeWhitespace(extracted.text);
    const contentHash = hashContent(body);

    return {
      candidate: {
        ...candidate,
        // Promote the extracted title if the candidate didn't have one.
        title: candidate.title || extracted.title || candidate.url,
        author: candidate.author ?? extracted.byline ?? null,
        publishedAt,
      },
      body,
      contentHash,
      raw: {
        siteName: extracted.siteName ?? null,
        publishedAt,
        excerpt: extracted.excerpt ?? null,
        length: body.length,
      },
    };
  }

  chunk(raw: RawSource): RawChunk[] {
    const text = raw.body;
    const chunks = chunkText(text);
    return chunks.map((c) => ({
      chunkIndex: c.index,
      text: c.text,
      tokens: c.tokens,
      anchor: undefined,
      metadata: {},
    }));
  }
}

interface ExtractedArticle {
  title: string | null;
  byline: string | null;
  text: string;
  siteName: string | null;
  excerpt: string | null;
}

function extractArticle(html: string, url: string): ExtractedArticle {
  // linkedom is fast and dependency-free, and Readability only needs a DOM.
  // We pass the URL so Readability can resolve relative links internally.
  const { document } = parseHTML(html);
  // Readability expects `document.documentURI`; linkedom doesn't set it.
  try {
    Object.defineProperty(document, 'documentURI', { value: url, configurable: true });
  } catch {
    // Read-only; we tried. Readability will still mostly work without it.
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const reader = new Readability(document as any);
  const parsed = reader.parse();

  if (!parsed) {
    return { title: null, byline: null, text: '', siteName: null, excerpt: null };
  }
  return {
    title: parsed.title ?? null,
    byline: parsed.byline ?? null,
    text: parsed.textContent ?? '',
    siteName: parsed.siteName ?? null,
    excerpt: parsed.excerpt ?? null,
  };
}

function normalizeWhitespace(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
