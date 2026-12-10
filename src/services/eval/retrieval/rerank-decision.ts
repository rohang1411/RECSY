/**
 * Keep-or-delete decision for the LLM reranker (Plan 35 WP-24).
 *
 * Contents: `decideRerank`, `DEFAULT_MAX_ADDED_P95_MS`, types `RerankDecision`, `RerankDecisionInput`.
 *
 * Notes: pure. Rule from the plan: keep the reranker only if recall@8 and nDCG@8 both improve with a paired 95%
 * bootstrap interval that excludes zero AND the added p95 latency stays within a budget; otherwise it is deleted.
 * A regression on either metric (interval entirely below zero) is reported as a reason. The latency budget is the
 * author's choice (an interactive answer already waits for retrieval and generation); the owner can change it
 * with `--max-added-p95-ms`. An unmeasured latency never counts as acceptable.
 *
 * Used by: `scripts/eval-retrieval-v3.ts` (`rerank-decision`).
 */
import { pairedDifference, type PairedDifference, type UnitScore } from './score';

/** Added p95 latency the reranker may cost, in milliseconds. Author's choice, not a measurement. */
export const DEFAULT_MAX_ADDED_P95_MS = 1500;

export interface RerankDecisionInput {
  /** Per-unit scores of the same retriever without rerank and with it, on the same units. */
  readonly baseline: readonly UnitScore[];
  readonly reranked: readonly UnitScore[];
  readonly baselineP95Ms: number | null;
  readonly rerankedP95Ms: number | null;
  readonly maxAddedP95Ms?: number;
  /** Share of reranked searches where the rerank was applied (not the silent MMR fallback); null if unknown. */
  readonly appliedShare?: number | null;
}

/** A rerank that fell back to MMR on more than this share of searches says little about the reranker. */
export const MIN_APPLIED_SHARE = 0.9;

export interface RerankDecision {
  readonly decision: 'keep' | 'delete';
  readonly recall: PairedDifference | null;
  readonly ndcg: PairedDifference | null;
  readonly addedP95Ms: number | null;
  readonly reasons: readonly string[];
}

const improves = (d: PairedDifference | null) => d !== null && d.ci95[0] > 0;

export function decideRerank(input: RerankDecisionInput): RerankDecision {
  const budget = input.maxAddedP95Ms ?? DEFAULT_MAX_ADDED_P95_MS;
  const recall = pairedDifference(input.baseline, input.reranked, 'recall@8');
  const ndcg = pairedDifference(input.baseline, input.reranked, 'ndcg@8');
  const added =
    input.baselineP95Ms !== null && input.rerankedP95Ms !== null
      ? input.rerankedP95Ms - input.baselineP95Ms
      : null;
  const reasons: string[] = [];
  if (!recall || !ndcg) reasons.push('no shared labelled units to compare');
  else {
    if (!improves(recall)) reasons.push('recall@8 does not improve with an interval above zero');
    if (!improves(ndcg)) reasons.push('ndcg@8 does not improve with an interval above zero');
    if (recall.ci95[1] < 0) reasons.push('recall@8 is worse');
    if (ndcg.ci95[1] < 0) reasons.push('ndcg@8 is worse');
  }
  if (input.appliedShare !== undefined) {
    if (input.appliedShare === null) reasons.push('rerank outcome was not recorded');
    else if (input.appliedShare < MIN_APPLIED_SHARE)
      reasons.push(
        `the rerank was applied on only ${Math.round(input.appliedShare * 100)}% of searches; the rest fell back to MMR`,
      );
  }
  if (added === null) reasons.push('latency was not measured');
  else if (added > budget)
    reasons.push(`added p95 latency ${Math.round(added)} ms is above ${budget} ms`);
  return {
    decision: reasons.length === 0 ? 'keep' : 'delete',
    recall,
    ndcg,
    addedP95Ms: added,
    reasons,
  };
}
