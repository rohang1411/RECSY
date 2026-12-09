/**
 * Candidate pooling for relevance labeling (TREC-style).
 *
 * Contents: `chunkKey`, `buildPool`, `poolStats` and `uniqueContribution`.
 *
 * Notes: Plan 35 WP-10 step 2. For each query and phone, every retrieval system (vector only, FTS only, fused,
 * fused with MMR, fused with LLM rerank) contributes its top K, and a few random chunks of the same phone are
 * added so the labels include clear negatives and the pool is not only what our own systems like. Labeling the
 * union lets recall be measured for every system, including ones built later. A chunk is identified by
 * `sourceId:contentHash`, which survives re-ingest (chunk row IDs do not). Systems and the random sampler are
 * injected, so this module needs no database; the CLI wires the real retrievers. Passage text is private data.
 *
 * Used by: `scripts/eval-gold.ts` (pool command).
 */
import { createHash } from 'node:crypto';

export interface PoolChunk {
  readonly chunkId: string;
  readonly sourceId: string;
  readonly text: string;
  /** `chunks.content_hash`; null for old rows, in which case the text hash is used. */
  readonly contentHash?: string | null;
}

export interface PoolSystem {
  readonly name: string;
  /** Returns chunks best first. */
  search(query: string, phoneId: string, k: number): Promise<readonly PoolChunk[]>;
}

export interface RandomChunkSampler {
  /** Up to `n` random active chunks of the phone, none of whose keys are in `exclude`. */
  sample(phoneId: string, n: number, exclude: ReadonlySet<string>): Promise<readonly PoolChunk[]>;
}

export interface PoolEntry {
  readonly queryId: string;
  readonly phoneSlug: string;
  readonly key: string;
  readonly sourceId: string;
  readonly text: string;
  /** 1-based rank by each system that returned the chunk. */
  readonly ranks: Readonly<Record<string, number>>;
  readonly origin: 'retrieved' | 'random';
}

export function chunkKey(c: Pick<PoolChunk, 'sourceId' | 'text' | 'contentHash'>): string {
  const h = c.contentHash || createHash('sha256').update(c.text).digest('hex').slice(0, 16);
  return `${c.sourceId}:${h}`;
}

export interface PoolInput {
  readonly queryId: string;
  readonly query: string;
  readonly phoneId: string;
  readonly phoneSlug: string;
  readonly systems: readonly PoolSystem[];
  readonly sampler: RandomChunkSampler;
  /** Depth per system (Plan 35: 20). */
  readonly topK?: number;
  /** Random same-phone chunks to add (Plan 35: 5). */
  readonly randomExtra?: number;
}

export async function buildPool(input: PoolInput): Promise<PoolEntry[]> {
  const topK = input.topK ?? 20;
  const randomExtra = input.randomExtra ?? 5;
  const entries = new Map<string, { chunk: PoolChunk; ranks: Record<string, number> }>();
  for (const system of input.systems) {
    const results = await system.search(input.query, input.phoneId, topK);
    results.slice(0, topK).forEach((chunk, i) => {
      const key = chunkKey(chunk);
      const entry = entries.get(key) ?? { chunk, ranks: {} };
      // Keep the best rank if a system returns the same content twice.
      entry.ranks[system.name] = Math.min(entry.ranks[system.name] ?? Infinity, i + 1);
      entries.set(key, entry);
    });
  }
  const pool: PoolEntry[] = [...entries.entries()].map(([key, e]) => ({
    queryId: input.queryId,
    phoneSlug: input.phoneSlug,
    key,
    sourceId: e.chunk.sourceId,
    text: e.chunk.text,
    ranks: e.ranks,
    origin: 'retrieved',
  }));
  if (randomExtra > 0) {
    const extra = await input.sampler.sample(input.phoneId, randomExtra, new Set(entries.keys()));
    for (const chunk of extra) {
      const key = chunkKey(chunk);
      if (entries.has(key)) continue;
      entries.set(key, { chunk, ranks: {} });
      pool.push({
        queryId: input.queryId,
        phoneSlug: input.phoneSlug,
        key,
        sourceId: chunk.sourceId,
        text: chunk.text,
        ranks: {},
        origin: 'random',
      });
    }
  }
  return pool;
}

export interface PoolStats {
  readonly entries: number;
  readonly retrieved: number;
  readonly random: number;
  /** Entries found by exactly one system, by system name. */
  readonly uniqueBySystem: Readonly<Record<string, number>>;
}

export function poolStats(pool: readonly PoolEntry[]): PoolStats {
  const unique: Record<string, number> = {};
  for (const e of pool) {
    const names = Object.keys(e.ranks);
    if (names.length === 1) unique[names[0]!] = (unique[names[0]!] ?? 0) + 1;
  }
  return {
    entries: pool.length,
    retrieved: pool.filter((e) => e.origin === 'retrieved').length,
    random: pool.filter((e) => e.origin === 'random').length,
    uniqueBySystem: unique,
  };
}

/**
 * Per system: relevant entries (grade at or above `threshold`) that only that system returned, and the share of
 * all relevant entries that is. Needs labels, so it is run after labeling. Entries are keyed `queryId|key`.
 */
export function uniqueContribution(
  pool: readonly PoolEntry[],
  grades: ReadonlyMap<string, number>,
  threshold = 2,
): Record<string, { unique: number; share: number | null }> {
  const relevant = pool.filter((e) => (grades.get(`${e.queryId}|${e.key}`) ?? -1) >= threshold);
  const out: Record<string, { unique: number; share: number | null }> = {};
  const systems = new Set(pool.flatMap((e) => Object.keys(e.ranks)));
  for (const s of systems) {
    const unique = relevant.filter((e) => Object.keys(e.ranks).length === 1 && s in e.ranks).length;
    out[s] = { unique, share: relevant.length > 0 ? unique / relevant.length : null };
  }
  return out;
}
