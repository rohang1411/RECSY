/**
 * Parity between the buffered and the streaming Q&A paths.
 *
 * Contents: one case where both paths must return the same text, and one case that pins a known divergence.
 *
 * Notes: Plan 35 WP-12 and WP-23. `/api/ask` can serve either path (`ask_streaming` flag). The buffered path
 * removes the citation tags the consistency check rejects from the final text (`verifiedText`); the streaming
 * path has already shown the text, so it keeps the tags and reports the sentence for an inline "couldn't verify"
 * marker. The second test pins that difference. Offline callers (eval runners, MCP server) use
 * `runPhoneQnaCollected`, which returns what the streaming path shows; the third test pins that.
 * Fakes only: no network, no database.
 *
 * Used by: Vitest.
 */
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';

import type { HybridRetriever } from '@/services/retrieval/retriever';
import type { RetrievalResult, RetrievedChunk } from '@/services/retrieval/types';

import { runPhoneQna } from './answer';
import { runPhoneQnaCollected, runPhoneQnaStream } from './answer-stream';

const log = pino({ level: 'silent' });
const ID = '00000000-0000-0000-0000-0000000000aa';

const chunk: RetrievedChunk = {
  chunkId: ID,
  sourceId: 'src-1',
  text: 'Fast charging is supported and the camera is sharp. The screen is bright outdoors.',
  source: {
    id: 'src-1',
    type: 'article',
    title: 'Review',
    url: 'https://example.com/r',
    author: null,
    channel: null,
    publishedAt: new Date(),
  },
  anchor: null,
  startTs: null,
  score: 0.9,
};

function setup(answer: string) {
  const retriever = {
    search: vi.fn().mockResolvedValue({
      chunks: [chunk],
      debug: { totalMs: 1, fts: { ms: 1 }, vector: { ms: 1 } },
    } as unknown as RetrievalResult),
  } as unknown as HybridRetriever;
  const llm = {
    name: 'fake',
    chat: vi.fn().mockResolvedValue({
      text: answer,
      usage: { tokensIn: 1, tokensOut: 1 },
      model: 'fake-model',
      cached: false,
    }),
    chatStream: vi.fn().mockImplementation(async function* () {
      yield { type: 'text-delta', textDelta: answer };
      yield { type: 'finish', usage: { tokensIn: 1, tokensOut: 1 }, model: 'fake-model' };
    }),
    structured: vi.fn(),
  };
  return { retriever, llm };
}

async function bothPaths(answer: string) {
  const { retriever, llm } = setup(answer);
  const base = { phoneId: 'p-1', query: 'how is charging?', retriever, llm, log };
  const buffered = await runPhoneQna(base);
  let shown = '';
  let finalText = '';
  for await (const ev of runPhoneQnaStream(base)) {
    if (ev.type === 'delta') shown += ev.text;
    if (ev.type === 'final') finalText = ev.result.text;
  }
  return { buffered, shown, finalText };
}

describe('buffered and streaming Q&A parity', () => {
  it('returns the same text when every citation is entailed', async () => {
    const text = `Fast charging is supported [c:${ID}]. The camera is sharp [c:${ID}].`;
    const { buffered, shown, finalText } = await bothPaths(text);
    expect(buffered.text).toBe(text);
    expect(shown).toBe(text);
    expect(finalText).toBe(text);
  });

  it('known divergence: the buffered path strips a rejected citation tag, the streaming path shows it', async () => {
    const text = `The phone has a periscope lens that reaches Jupiter [c:${ID}].`;
    const { buffered, shown, finalText } = await bothPaths(text);
    expect(buffered.text).not.toContain(`[c:${ID}]`);
    expect(shown).toContain(`[c:${ID}]`);
    expect(finalText).toBe(shown);
    // Both count the claim as unsupported, so the difference is in what the user sees, not in the accounting.
    expect(buffered.unsupportedClaimCount).toBeGreaterThan(0);
  });

  it('the collected path returns what the user sees and lists the sentence the marker would flag', async () => {
    const text = `The phone has a periscope lens that reaches Jupiter [c:${ID}].`;
    const { retriever, llm } = setup(text);
    const out = await runPhoneQnaCollected({ phoneId: 'p-1', query: 'lens?', retriever, llm, log });
    expect(out.text).toBe(text);
    expect(out.unverifiedSentences).toEqual([
      'The phone has a periscope lens that reaches Jupiter .',
    ]);
  });
});
