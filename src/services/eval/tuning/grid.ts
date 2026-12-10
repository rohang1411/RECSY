/**
 * Grid search over fusion parameters with a paired-bootstrap acceptance rule.
 *
 * Contents: `gridSearch`, `cellsOf`, `kSweep`, types `Grid`, `GridCell`, `GridResult`.
 *
 * Notes: Plan 35 WP-22. Scores every parameter combination by mean nDCG@8 on the stored dev candidates and compares
 * the best cell with the production defaults using the paired bootstrap of WP-11. The best cell is only recommended
 * when the whole 95% interval of its gain over the defaults is above zero; otherwise the defaults stay (a grid of
 * dozens of cells always has a best one, and picking it on noise is the thing this rule prevents). The result is
 * meant to be confirmed once on the test split. `kSweep` tabulates recall and nDCG for several final-K values so the
 * owner can trade evidence size against prompt tokens; it never changes K by itself.
 *
 * Used by: `scripts/eval-tuning.ts`.
 */
import {
  scoreUnit,
  pairedDifference,
  type UnitScore,
  type PairedDifference,
} from '../retrieval/score';
import { DEFAULT_FUSION, replayHybrid, type FusionParams, type UnitCandidates } from './replay';

export interface Grid {
  readonly rrfK: readonly number[];
  readonly wVector: readonly number[];
  readonly mmrLambda: readonly number[];
}

export const DEFAULT_GRID: Grid = {
  rrfK: [20, 40, 60, 100],
  wVector: [0.5, 0.6, 0.7, 0.8, 0.9],
  mmrLambda: [0.4, 0.6, 0.8, 1],
};

/** Every combination; `wFts` is `1 - wVector`, so the pair always sums to one like the default. */
export function cellsOf(grid: Grid, base: FusionParams = DEFAULT_FUSION): FusionParams[] {
  const out: FusionParams[] = [];
  for (const rrfK of grid.rrfK)
    for (const wVector of grid.wVector)
      for (const mmrLambda of grid.mmrLambda)
        out.push({
          ...base,
          rrfK,
          wVector,
          wFts: Math.round((1 - wVector) * 1e6) / 1e6,
          mmrLambda,
        });
  return out;
}

export interface GridCell {
  readonly params: FusionParams;
  readonly meanNdcg8: number;
  readonly units: readonly UnitScore[];
}

const METRIC = 'ndcg@8';

function scoreCell(
  units: readonly UnitCandidates[],
  qrels: ReadonlyMap<string, ReadonlyMap<string, number>>,
  params: FusionParams,
  ks: readonly number[],
): UnitScore[] {
  const scores: UnitScore[] = [];
  for (const u of units) {
    const grades = qrels.get(u.unitId);
    if (!grades || grades.size === 0) continue;
    scores.push(scoreUnit(u.unitId, replayHybrid(u, params), grades, ks));
  }
  return scores;
}

const meanOf = (scores: readonly UnitScore[], metric: string): number => {
  const v = scores.map((s) => s.values[metric]).filter((x): x is number => x != null);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0;
};

export interface GridResult {
  readonly baseline: GridCell;
  readonly cells: readonly GridCell[];
  readonly best: GridCell;
  readonly gain: PairedDifference | null;
  /** True only when the 95% interval of best minus baseline is entirely above zero. */
  readonly recommend: boolean;
  readonly unitsScored: number;
}

export function gridSearch(input: {
  units: readonly UnitCandidates[];
  qrels: ReadonlyMap<string, ReadonlyMap<string, number>>;
  grid?: Grid;
  seed?: number;
}): GridResult {
  const ks = [5, 8, 20];
  const mk = (params: FusionParams): GridCell => {
    const units = scoreCell(input.units, input.qrels, params, ks);
    return { params, meanNdcg8: meanOf(units, METRIC), units };
  };
  const baseline = mk(DEFAULT_FUSION);
  const cells = cellsOf(input.grid ?? DEFAULT_GRID).map(mk);
  const best = cells.reduce((a, b) => (b.meanNdcg8 > a.meanNdcg8 ? b : a), baseline);
  const gain =
    best === baseline
      ? null
      : pairedDifference(baseline.units, best.units, METRIC, { seed: input.seed ?? 22 });
  return {
    baseline,
    cells: [...cells].sort((a, b) => b.meanNdcg8 - a.meanNdcg8),
    best,
    gain,
    recommend: gain !== null && gain.ci95[0] > 0,
    unitsScored: baseline.units.length,
  };
}

/** Mean recall@K and nDCG@K for several final-K values under fixed other parameters. */
export function kSweep(input: {
  units: readonly UnitCandidates[];
  qrels: ReadonlyMap<string, ReadonlyMap<string, number>>;
  params: FusionParams;
  ks: readonly number[];
}): { k: number; recall: number; ndcg: number }[] {
  return input.ks.map((k) => {
    const scores = scoreCell(input.units, input.qrels, { ...input.params, targetResults: k }, [k]);
    return { k, recall: meanOf(scores, `recall@${k}`), ndcg: meanOf(scores, `ndcg@${k}`) };
  });
}
