/**
 * Tests for clean contextual embeddings: raw excerpt in `text`, preamble only in the embedding input.
 *
 * Contents: `stripLegacyPreamble`, `buildReembedInput`, orchestrator embed input and stored text, vector reuse rules.
 *
 * Notes: Plan 35 WP-20. The orchestrator is driven with a fake adapter, a fake embedding provider and a spy
 * writer; no database is opened.
 *
 * Used by: `pnpm vitest run src/services/ingest`.
 */
import { describe, expect, it, vi } from 'vitest';

import type { LlmProvider } from '@/services/llm/types';

import {
  buildReembedInput,
  CHUNK_EMBEDDING_VERSION,
  formatContextualPreamble,
  stripLegacyPreamble,
} from './chunking';
import { IngestOrchestrator } from './orchestrator';
import type { PhoneRef, SourceAdapter, SourceCandidate } from './types';

const phone: PhoneRef = {
  id: 'phone-1',
  slug: 'google-pixel-9-pro',
  brand: 'Google',
  model: 'Pixel 9 Pro',
  launchDate: '2024-08-13',
};

const candidate: SourceCandidate = {
  url: 'https://example.com/review',
  title: 'Pixel 9 Pro review',
  author: 'Alex',
  channel: null,
  language: 'en',
  publishedAt: null,
  raw: {},
};

const RAW = 'The battery lasts about two days with light use.';

describe('stripLegacyPreamble', () => {
  it('removes a leading template header and keeps plain text unchanged', () => {
    const header = formatContextualPreamble({
      phoneBrand: 'Google',
      phoneModel: 'Pixel 9 Pro',
      sourceCreator: 'Alex',
      sourceType: 'article',
      primarySubject: 'Review',
    });
    expect(stripLegacyPreamble(`${header}\n${RAW}`)).toBe(RAW);
    expect(stripLegacyPreamble(RAW)).toBe(RAW);
  });
});

describe('buildReembedInput', () => {
  const base = {
    text: RAW,
    rawExcerpt: RAW,
    contextualPreamble: null,
    startTs: 125,
    phoneBrand: 'Google',
    phoneModel: 'Pixel 9 Pro',
    sourceAuthor: null,
    sourceChannel: 'Chan',
    sourceType: 'youtube',
    sourceTitle: 'Pixel 9 Pro review',
  };

  it('rebuilds a missing preamble from the phone and source and keeps the excerpt raw', () => {
    const r = buildReembedInput(base);
    expect(r.rawExcerpt).toBe(RAW);
    expect(r.preamble).toContain('[TARGET PHONE: Google Pixel 9 Pro]');
    expect(r.preamble).toContain('[SOURCE: Chan (youtube)]');
    expect(r.preamble).toContain('[VIDEO TIMESTAMP: 2:05]');
    expect(r.embeddingText).toBe(`${r.preamble}\n${RAW}`.trim());
  });

  it('keeps a stored preamble and recovers the excerpt from legacy text', () => {
    const r = buildReembedInput({
      ...base,
      rawExcerpt: null,
      text: `[TARGET PHONE: Google Pixel 9 Pro]\n---\n${RAW}`,
      contextualPreamble: '[STORED]',
    });
    expect(r.preamble).toBe('[STORED]');
    expect(r.rawExcerpt).toBe(RAW);
  });
});

describe('orchestrator embedding input', () => {
  function build(embed: ReturnType<typeof vi.fn>) {
    const adapter: SourceAdapter = {
      type: 'article',
      discover: async () => [candidate],
      fetch: async () => ({ candidate, contentHash: 'h1', body: RAW, raw: {} }),
      chunk: () => [{ chunkIndex: 0, text: RAW, tokens: 10 }],
    } as unknown as SourceAdapter;
    // Nothing stored yet: no earlier runs, no known URL, no existing source.
    const db = {
      select: () => ({
        from: () => ({
          where: () => Object.assign(Promise.resolve([]), { limit: async () => [] }),
        }),
      }),
    };
    const llm = { embed } as unknown as LlmProvider;
    const orch = new IngestOrchestrator({
      db: db as never,
      llm,
      adapters: [adapter],
      curator: null,
      disambiguator: null,
      aliasLoader: async () => [],
    });
    const writeSource = vi.fn(async () => ({ skipped: false, sourceId: 's1', chunkCount: 1 }));
    (orch as unknown as { writer: unknown }).writer = {
      writeSource,
      recordFailedRun: vi.fn(),
      recordRejectedRun: vi.fn(),
    };
    return { orch, writeSource };
  }

  it('embeds preamble plus excerpt but hands the writer the raw excerpt as text', async () => {
    const embed = vi.fn(async (input: { texts: string[] } | string[]) => {
      const texts = Array.isArray(input) ? input : input.texts;
      return { embeddings: texts.map(() => [0.1, 0.2]), model: 'm', usage: { tokensIn: 1 } };
    });
    const { orch, writeSource } = build(embed);
    await orch.ingestPhone(phone, {});
    expect(embed).toHaveBeenCalledTimes(1);
    const sent = JSON.stringify(embed.mock.calls[0]);
    expect(sent).toContain('[TARGET PHONE: Google Pixel 9 Pro]');
    expect(sent).toContain(RAW);
    const written = (
      writeSource.mock.calls[0] as unknown as [
        {
          preparedChunks: {
            raw: { text: string; rawExcerpt: string; contextualPreamble: string };
          }[];
        },
      ]
    )[0].preparedChunks[0]!.raw;
    expect(written.text).toBe(RAW);
    expect(written.rawExcerpt).toBe(RAW);
    expect(written.text).not.toContain('[TARGET PHONE');
    expect(written.contextualPreamble).toContain('[TARGET PHONE: Google Pixel 9 Pro]');
  });
});

describe('vector reuse', () => {
  function reuse(
    stored: Record<string, unknown>[],
    candidates: { embeddingText: string; rawExcerpt: string }[],
  ) {
    const orch = new IngestOrchestrator({
      db: { select: () => ({ from: () => ({ where: async () => stored }) }) } as never,
      llm: {} as LlmProvider,
      adapters: [],
      curator: null,
      disambiguator: null,
      aliasLoader: async () => [],
    });
    return (
      orch as unknown as {
        findReusableChunks: (s: string, p: string, c: typeof candidates) => Promise<Set<number>>;
      }
    ).findReusableChunks('src-1', 'phone-1', candidates);
  }

  it('reuses a vector only when hash, preamble and embedding version all match', async () => {
    const { chunkContentHashes } = await import('./hashing');
    const [hash] = chunkContentHashes('src-1', [{ phoneId: 'phone-1', rawExcerpt: RAW }]);
    const preamble = '[TARGET PHONE: Google Pixel 9 Pro]';
    const row = {
      contentHash: hash,
      rawExcerpt: RAW,
      contextualPreamble: preamble,
      embeddingVersion: CHUNK_EMBEDDING_VERSION,
      status: 'active',
    };
    const cand = [{ embeddingText: `${preamble}\n${RAW}`, rawExcerpt: RAW }];
    expect([...(await reuse([row], cand))]).toEqual([0]);
    // The preamble changed (for example a new video title): the embedding input differs, so re-embed.
    expect((await reuse([row], [{ ...cand[0]!, embeddingText: `[OTHER]\n${RAW}` }])).size).toBe(0);
    // The stored vector came from the raw excerpt alone: never reuse it.
    expect((await reuse([{ ...row, embeddingVersion: 'legacy-raw' }], cand)).size).toBe(0);
    // A retired row is not reusable.
    expect((await reuse([{ ...row, status: 'retired' }], cand)).size).toBe(0);
  });
});
