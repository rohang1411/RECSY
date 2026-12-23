/**
 * Tests for batched chunk embedding.
 *
 * Contents: order across batches, concurrency cap, retry, give-up and count mismatch.
 *
 * Notes: fake provider; fake timers skip the retry backoff.
 *
 * Used by: `pnpm test:ingest`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { LlmProvider } from '../llm/types';

import { ChunkEmbedder } from './embedder';

const reply = (texts: readonly string[]) => ({
  embeddings: texts.map((t) => [Number(t)]),
  model: 'embed-model',
  usage: { tokensIn: texts.length },
});
const provider = (embed: (texts: readonly string[]) => unknown) =>
  ({ embed: vi.fn(embed) }) as unknown as LlmProvider;

describe('ChunkEmbedder', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not call the provider for no input', async () => {
    const llm = provider(async () => reply([]));
    await expect(new ChunkEmbedder(llm).embedAll([])).resolves.toMatchObject({ embeddings: [] });
    expect(llm.embed).not.toHaveBeenCalled();
  });

  it('keeps input order across batches even when a later batch finishes first', async () => {
    let running = 0;
    let peak = 0;
    const llm = provider(async (texts) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, texts[0] === '0' ? 20 : 1));
      running -= 1;
      return reply(texts);
    });
    const texts = ['0', '1', '2', '3', '4', '5', '6'];
    const out = await new ChunkEmbedder(llm, { batchSize: 2, concurrency: 2 }).embedAll(texts);
    expect(out.embeddings).toEqual(texts.map((t) => [Number(t)]));
    expect(out).toMatchObject({ model: 'embed-model', tokensIn: 7 });
    expect(llm.embed).toHaveBeenCalledTimes(4);
    expect(peak).toBe(2);
  });

  it('retries a transient failure and gives up after the limit', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const flaky = provider(async (texts) => {
      calls += 1;
      if (calls === 1) throw new Error('503');
      return reply(texts);
    });
    const ok = new ChunkEmbedder(flaky).embedAll(['1']);
    await vi.advanceTimersByTimeAsync(20_000);
    await expect(ok).resolves.toMatchObject({ embeddings: [[1]] });

    const down = provider(async () => {
      throw new Error('down');
    });
    const failed = expect(new ChunkEmbedder(down, { retries: 2 }).embedAll(['1'])).rejects.toThrow(
      'down',
    );
    await vi.advanceTimersByTimeAsync(60_000);
    await failed;
    expect(down.embed).toHaveBeenCalledTimes(3);
  });

  it('rejects a reply with the wrong number of vectors', async () => {
    const llm = provider(async () => reply(['1']));
    await expect(new ChunkEmbedder(llm).embedAll(['1', '2'])).rejects.toThrow('count mismatch');
  });
});
