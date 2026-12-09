/**
 * Query embedding cache for retrieval evals.
 *
 * Contents: `embeddingKey`, `withEmbeddingCache` and the `EmbeddingStore` interface.
 *
 * Notes: Plan 35 WP-11. A retrieval eval embeds every query once per system and once per run, which spends free
 * tier quota and makes a rerun depend on the provider being up. The cache is keyed by model, task type and text
 * hash, so a changed model or text can never reuse a stale vector. It wraps any object that has `embed` and
 * passes every other member through untouched. Persistence is the caller's: the script stores vectors as JSONL in
 * the private eval store (vectors of query text are private data, never the public repo).
 *
 * Used by: `scripts/eval-retrieval-v3.ts`.
 */
import { createHash } from 'node:crypto';

import type { EmbedOptions, EmbedResult, LlmProvider, LlmUsageContext } from '@/services/llm/types';

export interface EmbeddingStore {
  get(key: string): readonly number[] | undefined;
  set(key: string, vector: readonly number[]): void;
}

export const embeddingKey = (model: string, taskType: string, text: string): string =>
  createHash('sha256').update(`${model}\n${taskType}\n${text}`).digest('hex');

export interface CacheStats {
  hits: number;
  misses: number;
}

/** Wrap a provider so `embed` is served from the store when every text is cached and only misses go to the API. */
export function withEmbeddingCache<T extends Pick<LlmProvider, 'embed'>>(
  inner: T,
  store: EmbeddingStore,
  defaultModel: string,
  stats: CacheStats = { hits: 0, misses: 0 },
): T {
  const embed = async (
    texts: readonly string[],
    model?: string,
    usageContext?: LlmUsageContext,
    options?: EmbedOptions,
  ): Promise<EmbedResult> => {
    const m = model ?? defaultModel;
    const task = options?.taskType ?? 'none';
    const keys = texts.map((t) => embeddingKey(m, task, t));
    const vectors: (readonly number[] | undefined)[] = keys.map((k) => store.get(k));
    const missIdx = vectors.flatMap((v, i) => (v === undefined ? [i] : []));
    stats.hits += texts.length - missIdx.length;
    stats.misses += missIdx.length;
    let tokensIn = 0;
    if (missIdx.length > 0) {
      const fresh = await inner.embed(
        missIdx.map((i) => texts[i]!),
        model,
        usageContext,
        options,
      );
      if (fresh.embeddings.length !== missIdx.length)
        throw new Error('Embedding provider returned a different number of vectors than texts');
      tokensIn = fresh.usage.tokensIn;
      missIdx.forEach((i, j) => {
        vectors[i] = fresh.embeddings[j]!;
        store.set(keys[i]!, fresh.embeddings[j]!);
      });
    }
    return { embeddings: vectors as (readonly number[])[], model: m, usage: { tokensIn } };
  };
  return new Proxy(inner, {
    get(target, prop) {
      if (prop === 'embed') return embed;
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === 'function'
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}
