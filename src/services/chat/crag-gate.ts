/**
 * Corrective RAG (CRAG) Pre-Inference Grounding Gate (Plan 31 WP-03).
 *
 * Evaluates semantic retrieval confidence before invoking the LLM synthesis engine.
 * Short-circuits with an honest abstention when evidence is insufficient (max similarity < 0.72
 * and no all-words keyword hit), preventing parametric hallucination and saving 100% of generation tokens.
 */

import type { RetrievalResult } from '@/services/retrieval/types';

import { abstentionModel, scoreWithModel, type AbstentionModelFile } from './abstention-model';

export const CRAG_SIMILARITY_THRESHOLD = 0.72;

export interface CragGateResult {
  readonly action: 'synthesize' | 'abstain';
  readonly maxSimilarity: number;
  readonly reason?: string;
}

/**
 * Plan 35 WP-22: when a fitted model with a run ID is checked in, abstain on its calibrated probability; otherwise
 * keep the original rule below. `model` is a parameter so tests can supply one.
 */
export function evaluateRetrievalConfidence(
  retrieval: RetrievalResult,
  model: AbstentionModelFile | null = abstentionModel,
): CragGateResult {
  if (retrieval.chunks.length === 0) {
    return { action: 'abstain', maxSimilarity: 0, reason: 'zero_chunks' };
  }

  // Preserved vector similarity from debug telemetry or retrieved chunks
  const maxSim =
    retrieval.debug?.vector?.maxSimilarity ??
    Math.max(
      ...retrieval.chunks.map((c) => {
        const withVec = c as { vectorSimilarity?: number };
        return typeof withVec.vectorSimilarity === 'number'
          ? withVec.vectorSimilarity
          : c.score > 0.05
            ? c.score
            : 0;
      }),
      0,
    );

  // Any-word keyword hits are not evidence: nearly every question shares a word with some review.
  const ftsHits = retrieval.debug?.fts?.allWordsCount ?? retrieval.debug?.fts?.count ?? 0;

  if (model) {
    const decision = scoreWithModel(model, {
      vectorMax: retrieval.debug?.vector?.maxSimilarity ?? maxSim,
      vectorThird: retrieval.debug?.vector?.thirdSimilarity,
      ftsCount: ftsHits,
      ftsTopRank: retrieval.debug?.fts?.allWordsTopRank ?? retrieval.debug?.fts?.topRank,
      chunkCount: retrieval.chunks.length,
    });
    return decision.abstain
      ? {
          action: 'abstain',
          maxSimilarity: maxSim,
          reason: `calibrated_probability (p=${decision.pAnswerable.toFixed(3)} < ${model.threshold.toFixed(3)})`,
        }
      : { action: 'synthesize', maxSimilarity: maxSim };
  }

  if (maxSim >= CRAG_SIMILARITY_THRESHOLD || ftsHits > 0) {
    return { action: 'synthesize', maxSimilarity: maxSim };
  }

  return {
    action: 'abstain',
    maxSimilarity: maxSim,
    reason: `insufficient_semantic_confidence (max=${maxSim.toFixed(3)} < ${CRAG_SIMILARITY_THRESHOLD})`,
  };
}
