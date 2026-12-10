/**
 * Offline replay of the hybrid retriever's fusion stages on stored candidate lists.
 *
 * Contents: `replayHybrid`, `FusionParams`, `DEFAULT_FUSION`, types `StoredChunk` and `UnitCandidates`.
 *
 * Notes: Plan 35 WP-22. Given the vector and FTS candidate lists a search produced (with vector embeddings for MMR),
 * this reruns the same pure stages production runs after retrieval: weighted reciprocal rank fusion, the bounded
 * MMR prefix (`targetResults * 3` candidates, MMR keeps `targetResults * 2`) and the source-coverage clamp. It calls
 * the production functions, not copies, so a change to them is picked up. It does not replay the LLM rerank.
 * Because the lists are stored once, a whole parameter grid costs no database or embedding calls.
 *
 * Used by: `src/services/eval/tuning/grid.ts`, `scripts/eval-tuning.ts`.
 */
import { enforceSourceCoverage } from '@/services/retrieval/coverage';
import { mmrRerank } from '@/services/retrieval/mmr';
import { reciprocalRankFusion } from '@/services/retrieval/rrf';
import { DEFAULT_OPTIONS, type RetrievedChunk } from '@/services/retrieval/types';

export interface StoredChunk {
  /** Judging key, `sourceId:contentHash`. */
  readonly key: string;
  readonly chunkId: string;
  readonly sourceId: string;
  readonly score: number;
  /** Present for vector hits, used by MMR. */
  readonly embedding?: readonly number[];
}

export interface UnitCandidates {
  readonly unitId: string;
  readonly vector: readonly StoredChunk[];
  readonly fts: readonly StoredChunk[];
}

export interface FusionParams {
  readonly rrfK: number;
  readonly wVector: number;
  readonly wFts: number;
  readonly mmrLambda: number;
  readonly targetResults: number;
  readonly minDistinctSources: number;
}

export const DEFAULT_FUSION: FusionParams = {
  rrfK: DEFAULT_OPTIONS.rrfK,
  wVector: DEFAULT_OPTIONS.retrieverWeights.vector,
  wFts: DEFAULT_OPTIONS.retrieverWeights.fts,
  mmrLambda: DEFAULT_OPTIONS.mmrLambda,
  targetResults: DEFAULT_OPTIONS.targetResults,
  minDistinctSources: DEFAULT_OPTIONS.minDistinctSources,
};

const asChunk = (c: StoredChunk): RetrievedChunk =>
  ({
    chunkId: c.chunkId,
    sourceId: c.sourceId,
    text: c.key,
    score: c.score,
    ...(c.embedding ? { embedding: c.embedding } : {}),
  }) as unknown as RetrievedChunk;

/** Final ranked judging keys, best first, for one unit under the given parameters. */
export function replayHybrid(unit: UnitCandidates, p: FusionParams): string[] {
  const keyById = new Map<string, string>();
  for (const c of [...unit.vector, ...unit.fts]) keyById.set(c.chunkId, c.key);
  const embeddings = new Map(
    unit.vector.filter((c) => c.embedding).map((c) => [c.chunkId, c.embedding!] as const),
  );
  const fused = reciprocalRankFusion(
    [
      { retriever: 'vector', chunks: unit.vector.map(asChunk) },
      { retriever: 'fts', chunks: unit.fts.map(asChunk) },
    ],
    { k: p.rrfK, retrieverWeights: { vector: p.wVector, fts: p.wFts } },
  );
  const cap = Math.min(p.targetResults * 3, fused.length);
  const prefix = fused.slice(0, cap).map((c) => {
    const e = embeddings.get(c.chunkId);
    return e ? { ...c, embedding: e } : c;
  });
  const mmr = mmrRerank(prefix, { lambda: p.mmrLambda, k: p.targetResults * 2 });
  const covered = enforceSourceCoverage(mmr, {
    k: p.targetResults,
    minDistinctSources: p.minDistinctSources,
  });
  return covered.chunks.map((c) => keyById.get(c.chunkId)!);
}
