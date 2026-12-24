/**
 * Hybrid retriever — composes vector + FTS + RRF + MMR + source coverage.
 *
 * Single entry point: {@link HybridRetriever.search}.
 *
 * High-level flow (matches ADR 0004):
 *
 *   1. Embed the query once via {@link LlmProvider.embed}.
 *   2. In parallel, run `VectorSearch` (cosine) and `FtsSearch` (tsvector,
 *      any-word fallback). Each returns up to `kPerRetriever` chunks.
 *   3. Fuse the two ranked lists with Reciprocal Rank Fusion.
 *   4. Rerank the top of the fused list with MMR to break near-duplicates.
 *   5. Apply source-coverage clamp so ≥3 distinct sources appear in the
 *      final set when the corpus can support it.
 *   6. Return `RetrievalResult` with per-stage timing for logs.
 *
 * Optional LLM rerank (ADR 0004) runs after MMR when
 * {@link RetrievalOptions.rerank} is `'llm'`, then coverage still runs on
 * the merged list (LLM head + MMR tail) so the diversity floor can apply.
 */
import type { Logger } from 'pino';
import type postgres from 'postgres';

import { toAppError, ValidationError } from '@/lib/errors';
import type { EmbedCapable, ChatCapable } from '@/services/llm/types';

import { enforceSourceCoverage } from './coverage';
import { llmRerankChunkOrder, mergeLlmHeadWithMmrTail } from './llm-rerank';
import { mmrRerank } from './mmr';
import { reciprocalRankFusion } from './rrf';
import { isQuarantined } from './source-quality';
import { batchFetchChunkEmbeddings } from './vector-cache';
import type {
  RetrievalDebug,
  RetrievalOptions,
  RetrievalRequest,
  RetrievalResult,
  RetrievedChunk,
  Retriever,
} from './types';
import { DEFAULT_OPTIONS } from './types';

export interface HybridRetrieverDeps {
  readonly vector: Retriever;
  readonly fts: Retriever;
  readonly llm: EmbedCapable & Partial<ChatCapable>;
  readonly log: Logger;
  readonly sql?: postgres.Sql;
  /**
   * Embedding model name. Falls back to the provider default.
   * Exposed as a dep so tests can swap in a stub provider without
   * depending on env.
   */
  readonly embeddingModel?: string;
}

/** Parameters accepted by {@link HybridRetriever.search}. */
export interface HybridSearchInput extends Omit<RetrievalRequest, 'k' | 'queryEmbedding'> {
  readonly options?: RetrievalOptions;
}

const QUERY_EMBEDDING_CACHE_MAX = 128;
let providerEmbeddingCaches = new WeakMap<EmbedCapable, Map<string, Promise<readonly number[]>>>();
let queryEmbeddingHits = 0;
let queryEmbeddingMisses = 0;

export function getCacheStats(): { hits: number; misses: number } {
  return { hits: queryEmbeddingHits, misses: queryEmbeddingMisses };
}

export function resetHybridRetrieverQueryEmbeddingCache(): void {
  providerEmbeddingCaches = new WeakMap();
  queryEmbeddingHits = 0;
  queryEmbeddingMisses = 0;
}

export class HybridRetriever {
  constructor(private readonly deps: HybridRetrieverDeps) {}

  async search(input: HybridSearchInput): Promise<RetrievalResult> {
    const start = performance.now();
    const { phoneId, query } = input;
    const opts = resolveOptions(input.options);

    if (!query || !query.trim()) {
      throw new ValidationError('HybridRetriever.search: query must be non-empty', {
        phoneId,
      });
    }

    const log = this.deps.log.child({ phoneId, retriever: 'hybrid' });
    log.debug({ opts }, 'hybrid retrieval begin');

    // Step 1: launch FTS immediately in parallel with query embedding.
    // FTS only requires raw query text, so running it concurrently with the
    // embedding model HTTP call saves 50-100ms on the critical path.
    const ftsPromise = (async () => {
      const stageStart = performance.now();
      try {
        const chunks = await this.deps.fts.search({ phoneId, query, k: opts.kPerRetriever });
        return {
          chunks,
          ms: performance.now() - stageStart,
          error: undefined as string | undefined,
        };
      } catch (err) {
        const error = toAppError(err).message;
        log.warn({ err: error }, 'fts retriever failed');
        return {
          chunks: [] as readonly RetrievedChunk[],
          ms: performance.now() - stageStart,
          error,
        };
      }
    })();

    // Step 2: embed the query.
    const embeddingStart = performance.now();
    const queryEmbedding = await this.embedQuery(query);
    const embeddingMs = performance.now() - embeddingStart;

    // Step 3: launch vector search with query embedding, then await both vector and FTS.
    const vectorPromise = (async () => {
      const stageStart = performance.now();
      try {
        const chunks = await this.deps.vector.search({
          phoneId,
          query,
          k: opts.kPerRetriever,
          queryEmbedding,
        });
        return {
          chunks,
          ms: performance.now() - stageStart,
          error: undefined as string | undefined,
        };
      } catch (err) {
        const error = toAppError(err).message;
        log.warn({ err: error }, 'vector retriever failed');
        return {
          chunks: [] as readonly RetrievedChunk[],
          ms: performance.now() - stageStart,
          error,
        };
      }
    })();

    const [vectorResult, ftsResult] = await Promise.all([vectorPromise, ftsPromise]);
    const qualityStart = performance.now();
    const excludedChunkIds = [
      ...new Set(
        [...vectorResult.chunks, ...ftsResult.chunks]
          .filter((chunk) => isQuarantined(chunk))
          .map((chunk) => chunk.chunkId),
      ),
    ];
    const vectorChunks = vectorResult.chunks.filter((chunk) => !isQuarantined(chunk));
    const ftsChunks = ftsResult.chunks.filter((chunk) => !isQuarantined(chunk));
    const sourceQuality = { ms: performance.now() - qualityStart, excludedChunkIds };
    const vectorMs = vectorResult.ms;
    const ftsMs = ftsResult.ms;

    if (vectorChunks.length === 0 && ftsChunks.length === 0) {
      log.info({ query }, 'hybrid retrieval returned no candidates');
      return buildResult({
        sourceQuality,
        phoneId,
        query,
        embeddingMs,
        vectorMs,
        ftsMs,
        vectorError: vectorResult.error,
        ftsError: ftsResult.error,
        vectorCount: 0,
        ftsCount: 0,
        final: [],
        relaxed: false,
        sourceCount: 0,
        start,
      });
    }

    // Step 3: RRF.
    const rrfStart = performance.now();
    const fused = reciprocalRankFusion(
      [
        { retriever: 'vector', chunks: vectorChunks },
        { retriever: 'fts', chunks: ftsChunks },
      ],
      {
        k: opts.rrfK,
        retrieverWeights: opts.retrieverWeights,
      },
    );
    const rrfMs = performance.now() - rrfStart;

    // Step 4: MMR. Fetch vectors on demand, only for the bounded prefix
    // (min(targetResults * 3, fused.length)). Every candidate needs one,
    // including keyword-only hits: MMR treats a missing vector as identical
    // to everything, which drops that chunk and, once one is picked, turns
    // the diversity penalty off for all the others.
    const mmrCap = Math.min(opts.targetResults * 3, fused.length);
    let mmrCandidates = fused.slice(0, mmrCap);

    if (this.deps.sql) {
      const missingEmbeddingIds = mmrCandidates
        .filter((c) => !c.embedding || c.embedding.length === 0)
        .map((c) => c.chunkId);

      if (missingEmbeddingIds.length > 0) {
        try {
          const embeddingMap = await batchFetchChunkEmbeddings(this.deps.sql, missingEmbeddingIds);
          mmrCandidates = mmrCandidates.map((c) => {
            const emb = embeddingMap.get(c.chunkId);
            return emb ? { ...c, embedding: emb } : c;
          });
        } catch (fetchErr) {
          log.warn(
            { err: fetchErr },
            'failed to batch-fetch MMR prefix embeddings; continuing with available',
          );
        }
      }
    }

    const mmrStart = performance.now();
    const mmrRanked = mmrRerank(mmrCandidates, {
      lambda: opts.mmrLambda,
      k: opts.targetResults * 2,
    });
    const mmrMs = performance.now() - mmrStart;

    // Step 5 (optional): LLM rerank — replace MMR prefix when successful.
    let rankedForCoverage = mmrRanked;
    let llmRerankTelemetry: RetrievalDebug['llmRerank'] | undefined;

    if (
      opts.rerank === 'llm' &&
      this.deps.llm.structured &&
      mmrRanked.length >= opts.targetResults
    ) {
      const rrStart = performance.now();
      const rerank = await llmRerankChunkOrder({
        llm: { name: this.deps.llm.name, structured: this.deps.llm.structured },
        query,
        pool: mmrRanked,
        targetResults: opts.targetResults,
        poolSizeCap: opts.llmRerankPoolSize,
      });
      const wallMs = performance.now() - rrStart;

      if (rerank.ok) {
        rankedForCoverage = mergeLlmHeadWithMmrTail(rerank.result.orderedChunks, mmrRanked);
        llmRerankTelemetry = {
          ms: rerank.result.ms,
          poolSize: Math.min(opts.llmRerankPoolSize, mmrRanked.length),
          applied: true,
        };
        log.debug({ llmRerankMs: rerank.result.ms, wallMs }, 'llm rerank applied');
      } else {
        llmRerankTelemetry = {
          ms: rerank.ms,
          poolSize: Math.min(opts.llmRerankPoolSize, mmrRanked.length),
          applied: false,
          fallback: rerank.reason,
        };
        log.warn({ reason: rerank.reason, wallMs }, 'llm rerank failed; using MMR order');
      }
    }

    // Step 6: source coverage clamp.
    const coverage = enforceSourceCoverage(rankedForCoverage, {
      k: opts.targetResults,
      minDistinctSources: opts.minDistinctSources,
    });

    const vectorSims = vectorChunks.map((c) => c.score).sort((a, b) => b - a);
    const maxVectorSimilarity = vectorSims[0] ?? 0;
    const thirdVectorSimilarity = vectorSims.length >= 3 ? vectorSims[2] : undefined;
    const ftsTopRank =
      ftsChunks.length > 0 ? Math.max(...ftsChunks.map((c) => c.score)) : undefined;
    const allWords = ftsChunks.filter((c) => c.keywordMatch !== 'any-word');
    const allWordsTopRank =
      allWords.length > 0 ? Math.max(...allWords.map((c) => c.score)) : undefined;

    const result = buildResult({
      sourceQuality,
      rrfCount: fused.length,
      mmrCount: mmrRanked.length,
      phoneId,
      query,
      embeddingMs,
      vectorMs,
      ftsMs,
      vectorError: vectorResult.error,
      ftsError: ftsResult.error,
      rrfMs,
      mmrMs,
      vectorCount: vectorChunks.length,
      ftsCount: ftsChunks.length,
      maxVectorSimilarity,
      thirdVectorSimilarity,
      ftsTopRank,
      allWordsCount: allWords.length,
      allWordsTopRank,
      final: coverage.chunks,
      relaxed: coverage.relaxed,
      sourceCount: coverage.sourceCount,
      start,
      llmRerank: llmRerankTelemetry,
    });

    log.info(
      {
        finalCount: result.chunks.length,
        sourceCount: coverage.sourceCount,
        relaxed: coverage.relaxed,
        totalMs: result.debug.totalMs,
      },
      'hybrid retrieval complete',
    );

    return result;
  }

  private async embedQuery(query: string): Promise<readonly number[]> {
    const { llm, embeddingModel } = this.deps;
    let queryEmbeddingCache = providerEmbeddingCaches.get(llm);
    if (!queryEmbeddingCache) {
      queryEmbeddingCache = new Map();
      providerEmbeddingCaches.set(llm, queryEmbeddingCache);
    }
    // Keyed on the normalised text, so the same question typed with other spacing is not embedded twice.
    const normalised = query.normalize('NFKC').replace(/\s+/g, ' ').trim();
    const key = `${embeddingModel ?? 'default'}\0RETRIEVAL_QUERY\0${normalised}`;
    let cached = queryEmbeddingCache.get(key);

    if (cached) {
      queryEmbeddingHits++;
    } else {
      queryEmbeddingMisses++;
      cached = llm
        .embed(
          [query],
          embeddingModel,
          {
            area: 'Retrieval',
            feature: 'Query embedding',
            source: 'HybridRetriever',
          },
          { taskType: 'RETRIEVAL_QUERY' },
        )
        .then(({ embeddings }) => {
          const vec = embeddings[0];
          if (!vec || vec.length === 0) {
            throw toAppError(new Error('embed() returned empty result for query'));
          }
          return vec;
        })
        .catch((err) => {
          queryEmbeddingCache.delete(key);
          throw err;
        });
      rememberQueryEmbedding(queryEmbeddingCache, key, cached);
    }

    return cached;
  }
}

function rememberQueryEmbedding(
  queryEmbeddingCache: Map<string, Promise<readonly number[]>>,
  key: string,
  value: Promise<readonly number[]>,
): void {
  if (queryEmbeddingCache.size >= QUERY_EMBEDDING_CACHE_MAX) {
    const oldest = queryEmbeddingCache.keys().next().value;
    if (oldest !== undefined) queryEmbeddingCache.delete(oldest);
  }
  queryEmbeddingCache.set(key, value);
}

function resolveOptions(partial: RetrievalOptions | undefined): Required<RetrievalOptions> {
  return {
    ...DEFAULT_OPTIONS,
    ...(partial ?? {}),
  };
}

interface BuildResultArgs {
  readonly sourceQuality?: RetrievalDebug['sourceQuality'];
  readonly rrfCount?: number;
  readonly mmrCount?: number;
  readonly phoneId: string;
  readonly query: string;
  readonly embeddingMs: number;
  readonly vectorMs: number;
  readonly ftsMs: number;
  readonly vectorError?: string;
  readonly ftsError?: string;
  readonly rrfMs?: number;
  readonly mmrMs?: number;
  readonly vectorCount: number;
  readonly ftsCount: number;
  readonly maxVectorSimilarity?: number;
  readonly thirdVectorSimilarity?: number;
  readonly ftsTopRank?: number;
  readonly allWordsCount?: number;
  readonly allWordsTopRank?: number;
  readonly final: readonly RetrievedChunk[];
  readonly relaxed: boolean;
  readonly sourceCount: number;
  readonly start: number;
  readonly llmRerank?: RetrievalDebug['llmRerank'];
}

function buildResult(args: BuildResultArgs): RetrievalResult {
  return {
    chunks: args.final,
    debug: {
      phoneId: args.phoneId,
      query: args.query,
      embedding: { ms: args.embeddingMs },
      ...(args.sourceQuality ? { sourceQuality: args.sourceQuality } : {}),
      vector: {
        count: args.vectorCount,
        ms: args.vectorMs,
        ...(args.maxVectorSimilarity !== undefined
          ? { maxSimilarity: args.maxVectorSimilarity }
          : {}),
        ...(args.thirdVectorSimilarity !== undefined
          ? { thirdSimilarity: args.thirdVectorSimilarity }
          : {}),
        ...(args.vectorError ? { error: args.vectorError } : {}),
      },
      fts: {
        count: args.ftsCount,
        ms: args.ftsMs,
        ...(args.ftsTopRank !== undefined ? { topRank: args.ftsTopRank } : {}),
        allWordsCount: args.allWordsCount ?? 0,
        ...(args.allWordsTopRank !== undefined ? { allWordsTopRank: args.allWordsTopRank } : {}),
        ...(args.ftsError ? { error: args.ftsError } : {}),
      },
      rrf: { count: args.rrfCount ?? args.final.length, ms: args.rrfMs ?? 0 },
      mmr: { count: args.mmrCount ?? args.final.length, ms: args.mmrMs ?? 0 },
      coverage: { sourceCount: args.sourceCount, relaxed: args.relaxed },
      ...(args.llmRerank !== undefined ? { llmRerank: args.llmRerank } : {}),
      totalMs: performance.now() - args.start,
    },
  };
}
