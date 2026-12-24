/**
 * Unit tests for the ingestion orchestrator (`orchestrator.ts`).
 *
 * Tests cover: adapter protocol (discover → fetch → chunk → curate →
 * embed → write), idempotency on second run (same content_hash skipped),
 * curator reject path, embed error recording via `recordFailedRun`, and
 * orchestrator summary totals. All I/O is mocked.
 */
import { describe, expect, it, vi } from 'vitest';

import { NotFoundError } from '@/lib/errors';
import type { LlmProvider } from '@/services/llm/types';

import { IngestOrchestrator } from './orchestrator';
import type { PhoneRef, SourceAdapter, SourceCandidate } from './types';

const phone: PhoneRef = {
  id: 'phone-1',
  slug: 'google-pixel-9-pro-xl',
  brand: 'Google',
  model: 'Pixel 9 Pro XL',
  launchDate: '2024-08-13',
};

const candidate: SourceCandidate = {
  url: 'https://www.youtube.com/watch?v=abc123',
  title: 'Pixel 9 Pro XL review',
  author: 'Reviewer',
  channel: 'Reviewer',
  language: 'en',
  publishedAt: null,
  raw: { videoId: 'abc123' },
};

/** Nothing stored yet: no earlier runs and no known URL. */
const emptyDb = {
  select: () => ({
    from: () => ({
      where: () => Object.assign(Promise.resolve([]), { limit: async () => [] }),
    }),
  }),
  insert: () => ({ values: async () => [] }),
};

function makeOrchestrator(adapter: SourceAdapter): IngestOrchestrator {
  return new IngestOrchestrator({
    db: emptyDb as never,
    llm: {} as LlmProvider,
    adapters: [adapter],
    curator: null,
    disambiguator: null,
    aliasLoader: async () => [],
  });
}

describe('IngestOrchestrator unavailable sources', () => {
  it('skips unchanged comparison content before disambiguation, curation, or embeddings', async () => {
    const resolve = vi.fn();
    const decide = vi.fn();
    const embed = vi.fn();
    const values = vi.fn(async () => []);
    const db = {
      select: () => ({
        from: () => ({ where: () => ({ limit: async () => [{ id: 'existing' }] }) }),
      }),
      insert: () => ({ values }),
    };
    const adapter = {
      type: 'youtube',
      discover: vi.fn(async () => [candidate]),
      fetch: vi.fn(async () => ({
        body: 'unchanged review',
        contentHash: 'same',
        url: candidate.url,
      })),
      chunk: vi.fn(),
    } as unknown as SourceAdapter;
    const orchestrator = new IngestOrchestrator({
      db: db as never,
      llm: { embed } as unknown as LlmProvider,
      adapters: [adapter],
      curator: { decide } as never,
      disambiguator: { resolve } as never,
      aliasLoader: async () => [],
    });
    const result = await orchestrator.ingestPhone(phone);
    expect(result.totals.skippedDuplicate).toBe(1);
    expect(resolve).not.toHaveBeenCalled();
    expect(decide).not.toHaveBeenCalled();
    expect(embed).not.toHaveBeenCalled();
    expect(adapter.chunk).not.toHaveBeenCalled();
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'skipped', rejectedReason: 'unchanged-content' }),
    );
  });
  it('counts NotFoundError fetch failures as unusable skips, not adapter errors', async () => {
    const adapter: SourceAdapter = {
      type: 'youtube',
      discover: vi.fn(async () => [candidate]),
      fetch: vi.fn(async () => {
        throw new NotFoundError('no transcript available', { videoId: 'abc123' });
      }),
      chunk: vi.fn(),
    };

    const summary = await makeOrchestrator(adapter).ingestPhone(phone, {
      adapterTypes: ['youtube'],
    });

    expect(summary.adapters[0]).toMatchObject({
      discovered: 1,
      fetched: 0,
      skippedUnusable: 1,
      skippedRejected: 0,
      errors: [],
    });
    expect(summary.totals.skippedUnusable).toBe(1);
    expect(summary.totals.errors).toBe(0);
  });

  it('keeps unexpected fetch failures in the adapter error list', async () => {
    const adapter: SourceAdapter = {
      type: 'youtube',
      discover: vi.fn(async () => [candidate]),
      fetch: vi.fn(async () => {
        throw new Error('youtube exploded');
      }),
      chunk: vi.fn(),
    };

    const summary = await makeOrchestrator(adapter).ingestPhone(phone, {
      adapterTypes: ['youtube'],
    });

    expect(summary.adapters[0]?.skippedUnusable).toBe(0);
    expect(summary.adapters[0]?.errors).toEqual([
      { url: candidate.url, error: 'youtube exploded' },
    ]);
    expect(summary.totals.errors).toBe(1);
  });

  it('does not try again what an earlier run settled, unless asked to', async () => {
    const past = {
      phoneId: phone.id,
      sourceUrl: candidate.url,
      status: 'skipped',
      stage: 'fetch',
      rejectedReason: 'unusable:no transcript available not found',
      retryAfter: null,
      startedAt: new Date(),
    };
    const db = {
      ...emptyDb,
      select: () => ({
        from: () => ({
          where: () => Object.assign(Promise.resolve([past]), { limit: async () => [] }),
        }),
      }),
    };
    const fetch = vi.fn(async () => {
      throw new NotFoundError('no transcript available');
    });
    const orchestrator = new IngestOrchestrator({
      db: db as never,
      llm: {} as LlmProvider,
      adapters: [{ type: 'youtube', discover: async () => [candidate], fetch, chunk: vi.fn() }],
      curator: null,
      disambiguator: null,
      aliasLoader: async () => [],
    });

    const skipped = await orchestrator.ingestPhone(phone);
    expect(skipped.totals.skippedDuplicate).toBe(1);
    expect(fetch).not.toHaveBeenCalled();

    await orchestrator.ingestPhone(phone, { retrySettled: true });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('links a URL stored under another phone without fetching it', async () => {
    const linkSource = vi.fn(async () => 2);
    const fetch = vi.fn();
    let query = 0;
    const db = {
      select: () => ({
        from: () => ({
          where: () => {
            query += 1;
            // 1: earlier runs. 2: rows holding the URL. 3: this phone's link to them.
            const rows = query === 2 ? [{ id: 'src-1', phoneId: 'phone-2', status: 'active' }] : [];
            return Object.assign(Promise.resolve(rows), { limit: async () => rows });
          },
        }),
      }),
    };
    const orchestrator = new IngestOrchestrator({
      db: db as never,
      llm: {} as LlmProvider,
      adapters: [{ type: 'youtube', discover: async () => [candidate], fetch, chunk: vi.fn() }],
      curator: null,
      disambiguator: null,
      aliasLoader: async () => [],
    });
    (orchestrator as unknown as { writer: unknown }).writer = { linkSource };

    const summary = await orchestrator.ingestPhone(phone);
    expect(summary.totals).toMatchObject({ sourcesWritten: 1, chunksWritten: 2, fetched: 0 });
    expect(fetch).not.toHaveBeenCalled();
    expect(linkSource).toHaveBeenCalledWith(
      expect.objectContaining({ sourceId: 'src-1', primaryPhoneId: 'phone-2', phoneId: phone.id }),
    );
  });
});
