/**
 * Unit tests for short citation IDs (Plan 35 WP-40).
 *
 * Contents: expansion, split tags, unknown numbers, and the prompt and both answer paths under the flag.
 * Notes: no model and no database.
 * Used by: Vitest.
 */
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type * as EnvExports from '@/env';
import type { HybridRetriever } from '@/services/retrieval/retriever';
import type { RetrievalResult } from '@/services/retrieval/types';

type EnvModule = typeof EnvExports;

const flags = vi.hoisted(() => ({ short: false }));

vi.mock('@/env', async (importOriginal) => {
  const real = await importOriginal<EnvModule>();
  return {
    env: new Proxy(real.env, {
      get: (target, key) =>
        key === 'CHAT_SHORT_CITATION_IDS' ? flags.short : Reflect.get(target, key),
    }),
  };
});

import { buildMessages, runPhoneQna } from './answer';
import { runPhoneQnaStream } from './answer-stream';
import { createShortIdExpander, expandShortIds, UNKNOWN_CHUNK_ID } from './short-citation-ids';

const ids = ['aaaaaaaa-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000002'];

describe('expandShortIds', () => {
  it('maps positions to chunk IDs and marks invented numbers', () => {
    expect(expandShortIds('a [c:2] b [c:9]', ids)).toBe(
      `a [c:${ids[1]}] b [c:${UNKNOWN_CHUNK_ID}]`,
    );
  });

  it('leaves full IDs and other brackets alone', () => {
    const text = `see [c:${ids[0]}] and [note] [3]`;
    expect(expandShortIds(text, ids)).toBe(text);
  });

  it('gives the same text however the stream is split', () => {
    const answer = 'Bright screen [c:1]. Weak battery [c:2] [sic]. Ends mid [c:';
    for (let size = 1; size <= 6; size += 1) {
      const expander = createShortIdExpander(ids);
      let out = '';
      for (let i = 0; i < answer.length; i += size) out += expander.push(answer.slice(i, i + size));
      out += expander.flush();
      expect(out).toBe(expandShortIds(answer, ids));
    }
  });
});

describe('prompt with short IDs', () => {
  const retrieval = {
    chunks: ids.map((chunkId) => ({
      chunkId,
      text: 'review text',
      source: { title: 'T', type: 'article' },
    })),
  } as unknown as RetrievalResult;
  const prompt = () =>
    buildMessages('q', retrieval, 'bad [c:7]')
      .map((m) => m.content)
      .join('\n');

  afterEach(() => {
    flags.short = false;
  });

  it('shows chunk IDs by default', () => {
    expect(prompt()).toContain(`id="${ids[0]}"`);
  });

  it('shows only positions when the flag is on, including the repair instruction', () => {
    flags.short = true;
    const text = prompt();
    expect(text).toContain('id="1"');
    expect(text).toContain('using ONLY these ids in [c:...] tags: 1, 2');
    expect(text).not.toContain(ids[0]);
  });
});

describe('both answer paths with short IDs', () => {
  const chunkText = 'Fast charging is supported and the camera is sharp.';
  const chunk = {
    chunkId: ids[0]!,
    sourceId: 's',
    text: chunkText,
    source: {
      id: 's',
      type: 'article',
      title: 'Review',
      url: 'https://example.com/r',
      author: null,
      channel: null,
      publishedAt: null,
    },
    score: 0.9,
  };
  const reply = 'Fast charging is supported [c:1]. The camera is sharp [c:4].';

  afterEach(() => {
    flags.short = false;
  });

  it('returns chunk IDs to the reader and strips an invented number while streaming', async () => {
    flags.short = true;
    const llm = {
      name: 'fake',
      chat: vi.fn(),
      chatStream: vi.fn().mockImplementation(async function* () {
        for (let i = 0; i < reply.length; i += 3) {
          yield { type: 'text-delta', textDelta: reply.slice(i, i + 3) };
        }
        yield { type: 'finish', usage: { tokensIn: 1, tokensOut: 1 }, model: 'fake' };
      }),
      structured: vi.fn(),
    };
    const retriever = {
      search: vi.fn().mockResolvedValue({
        chunks: [chunk],
        debug: { totalMs: 1, fts: { ms: 1 }, vector: { ms: 1 } },
      }),
    } as unknown as HybridRetriever;

    let shown = '';
    const cited: string[] = [];
    let repairs = 0;
    for await (const ev of runPhoneQnaStream({
      phoneId: 'p',
      query: 'how is charging?',
      retriever,
      llm,
      log: pino({ level: 'silent' }),
    })) {
      if (ev.type === 'delta') shown += ev.text;
      if (ev.type === 'citation') cited.push(ev.citation.chunkId);
      if (ev.type === 'final') repairs = ev.result.citationRepairs ?? 0;
    }

    expect(shown).toContain(`Fast charging is supported [c:${ids[0]}].`);
    expect(shown).not.toContain('[c:4]');
    expect(shown).not.toContain(UNKNOWN_CHUNK_ID);
    expect(cited).toEqual([ids[0]]);
    expect(repairs).toBe(1);
  });

  it('expands the buffered answer before validating it', async () => {
    flags.short = true;
    const llm = {
      name: 'fake',
      chat: vi.fn().mockResolvedValue({
        text: 'Fast charging is supported [c:1].',
        usage: { tokensIn: 1, tokensOut: 1 },
        model: 'fake',
        cached: false,
      }),
      chatStream: vi.fn(),
      structured: vi.fn(),
    };
    const retriever = {
      search: vi.fn().mockResolvedValue({
        chunks: [chunk],
        debug: { totalMs: 1, fts: { ms: 1 }, vector: { ms: 1 } },
      }),
    } as unknown as HybridRetriever;

    const result = await runPhoneQna({
      phoneId: 'p',
      query: 'how is charging?',
      retriever,
      llm,
      log: pino({ level: 'silent' }),
    });

    expect(result.text).toContain(`[c:${ids[0]}]`);
    expect(result.citations.map((c) => c.chunkId)).toEqual([ids[0]]);
    expect(llm.chat).toHaveBeenCalledTimes(1);
  });
});
