/**
 * Tests for the query embedding cache.
 *
 * Contents: hit and miss accounting, key separation by model and task type, order preservation, pass-through of
 * other members.
 *
 * Notes: Plan 35 WP-11. The fake provider counts the texts it is asked to embed and returns a vector derived from
 * the text length, so a wrong merge order is visible.
 *
 * Used by: Vitest.
 */
import { describe, expect, it } from 'vitest';

import { embeddingKey, withEmbeddingCache, type EmbeddingStore } from './embed-cache';

function setup() {
  const asked: string[] = [];
  const inner = {
    name: 'fake',
    marker() {
      return this.name;
    },
    async embed(texts: readonly string[]) {
      asked.push(...texts);
      return {
        embeddings: texts.map((t) => [t.length, 1]),
        model: 'm',
        usage: { tokensIn: texts.length },
      };
    },
  };
  const map = new Map<string, readonly number[]>();
  const store: EmbeddingStore = { get: (k) => map.get(k), set: (k, v) => void map.set(k, v) };
  return { asked, inner, store, map };
}

describe('withEmbeddingCache', () => {
  it('embeds only the misses and keeps the input order', async () => {
    const { asked, inner, store } = setup();
    const stats = { hits: 0, misses: 0 };
    const c = withEmbeddingCache(inner as never, store, 'm', stats) as typeof inner;
    await c.embed(['bb']);
    const r = await c.embed(['a', 'bb', 'cccc']);
    expect(asked).toEqual(['bb', 'a', 'cccc']);
    expect(r.embeddings).toEqual([
      [1, 1],
      [2, 1],
      [4, 1],
    ]);
    expect(stats).toEqual({ hits: 1, misses: 3 });
  });

  it('does not call the provider when everything is cached', async () => {
    const { asked, inner, store } = setup();
    const c = withEmbeddingCache(inner as never, store, 'm') as typeof inner;
    await c.embed(['x', 'y']);
    asked.length = 0;
    const r = await c.embed(['y', 'x']);
    expect(asked).toEqual([]);
    expect(r.usage.tokensIn).toBe(0);
  });

  it('keys on model and task type', () => {
    expect(embeddingKey('m1', 'q', 't')).not.toBe(embeddingKey('m2', 'q', 't'));
    expect(embeddingKey('m', 'q', 't')).not.toBe(embeddingKey('m', 'd', 't'));
    expect(embeddingKey('m', 'q', 't')).toBe(embeddingKey('m', 'q', 't'));
  });

  it('passes other members through bound to the original', () => {
    const { inner, store } = setup();
    const c = withEmbeddingCache(inner as never, store, 'm') as typeof inner;
    expect(c.name).toBe('fake');
    expect(c.marker()).toBe('fake');
  });

  it('rejects a provider that returns the wrong number of vectors', async () => {
    const { store } = setup();
    const bad = {
      embed: async (_t: readonly string[]) => ({
        embeddings: [],
        model: 'm',
        usage: { tokensIn: 0 },
      }),
    };
    const c = withEmbeddingCache(bad as never, store, 'm') as typeof bad;
    await expect(c.embed(['a'])).rejects.toThrow(/different number/);
  });
});
