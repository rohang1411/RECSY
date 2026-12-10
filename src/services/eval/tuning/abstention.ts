/**
 * Calibrated abstention: features, cross-validated fit, threshold at an owner-chosen false-abstain rate.
 *
 * Contents: `fitAbstention`, `evaluateAbstention`, types `AbstentionRow`, `FitResult`.
 *
 * Notes: Plan 35 WP-22. The model is a logistic regression for "this query has an answer in the retrieved evidence"
 * over the max vector similarity, the margin between the best and third-best vector similarity, the best FTS rank,
 * whether FTS found anything and the number of final chunks. The gate abstains when the probability falls below a
 * threshold chosen on out-of-fold predictions so that at most `targetFalseAbstain` of the answerable dev queries
 * are turned away (the plan suggests 5%, the owner's choice). Rows come from the production hybrid retriever's
 * debug telemetry, so the features computed here are exactly the ones production computes. The legacy rule
 * (similarity below 0.72 and no FTS hit) is evaluated on the same rows for a paired comparison.
 * The fitted file records the run that produced it; production ignores a file without one.
 *
 * Used by: `scripts/eval-tuning.ts`. The feature function and the runtime scorer live in
 * `src/services/chat/abstention-model.ts`, so training and production compute identical features.
 */
import {
  abstentionFeatures,
  legacyAbstains,
  type RetrievalSignals,
} from '@/services/chat/abstention-model';

import { wilsonInterval } from '../run-record';
import {
  auc,
  fitLogistic,
  predictProb,
  thresholdForFalseAbstain,
  type LogisticModel,
} from './logistic';
import { seededRandom } from '../gold/agreement';

export interface AbstentionRow {
  readonly queryId: string;
  readonly signals: RetrievalSignals;
  /** True when the gold says the evidence can answer the query. */
  readonly answerable: boolean;
}

export interface Rate {
  readonly value: number | null;
  readonly ci95: [number, number] | null;
  readonly num: number;
  readonly den: number;
}

const rate = (num: number, den: number): Rate => ({
  value: den > 0 ? num / den : null,
  ci95: den > 0 ? wilsonInterval(num, den) : null,
  num,
  den,
});

export interface AbstentionEvaluation {
  /** Share of answerable queries the gate turned away. */
  readonly falseAbstain: Rate;
  /** Share of unanswerable and adversarial queries the gate turned away. */
  readonly abstainRecall: Rate;
  readonly auc: number | null;
}

export function evaluateAbstention(
  rows: readonly AbstentionRow[],
  decide: (r: AbstentionRow, index: number) => { abstain: boolean; pAnswerable?: number },
): AbstentionEvaluation {
  let falseAbs = 0;
  let answerable = 0;
  let caught = 0;
  let hard = 0;
  const scores: number[] = [];
  const labels: (0 | 1)[] = [];
  for (const [index, r] of rows.entries()) {
    const d = decide(r, index);
    if (r.answerable) {
      answerable += 1;
      if (d.abstain) falseAbs += 1;
    } else {
      hard += 1;
      if (d.abstain) caught += 1;
    }
    if (d.pAnswerable !== undefined) {
      scores.push(d.pAnswerable);
      labels.push(r.answerable ? 1 : 0);
    }
  }
  return {
    falseAbstain: rate(falseAbs, answerable),
    abstainRecall: rate(caught, hard),
    auc: scores.length > 0 ? auc(scores, labels) : null,
  };
}

export interface FitResult {
  readonly model: LogisticModel;
  readonly threshold: number;
  readonly targetFalseAbstain: number;
  /** Out-of-fold evaluation on the training rows (what to expect on new queries). */
  readonly crossValidated: AbstentionEvaluation;
  /** The legacy rule on the same rows. */
  readonly legacy: AbstentionEvaluation;
}

export function fitAbstention(
  rows: readonly AbstentionRow[],
  opts: { targetFalseAbstain: number; folds?: number; seed?: number; l2?: number },
): FitResult {
  const folds = opts.folds ?? 5;
  const l2 = opts.l2 ?? 1;
  const x = rows.map((r) => abstentionFeatures(r.signals));
  const y = rows.map((r) => (r.answerable ? 1 : 0) as 0 | 1);
  if (y.filter((v) => v === 1).length < folds || y.filter((v) => v === 0).length < folds)
    throw new Error(`Need at least ${folds} answerable and ${folds} unanswerable rows to fit`);
  // Stratified folds from a seeded shuffle.
  const rand = seededRandom(opts.seed ?? 22);
  const order = rows.map((_, i) => i).sort(() => rand() - 0.5);
  const foldOf = new Array<number>(rows.length);
  const counters = [0, 0];
  for (const i of order) {
    foldOf[i] = counters[y[i]!]! % folds;
    counters[y[i]!] = counters[y[i]!]! + 1;
  }
  const oof = new Array<number>(rows.length);
  for (let f = 0; f < folds; f += 1) {
    const tr = rows.map((_, i) => i).filter((i) => foldOf[i] !== f);
    const m = fitLogistic(
      tr.map((i) => x[i]!),
      tr.map((i) => y[i]!),
      { l2 },
    );
    for (let i = 0; i < rows.length; i += 1) if (foldOf[i] === f) oof[i] = predictProb(m, x[i]!);
  }
  const threshold = thresholdForFalseAbstain(
    oof.filter((_, i) => y[i] === 1),
    opts.targetFalseAbstain,
  );
  const model = fitLogistic(x, y, { l2 });
  const crossValidated = evaluateAbstention(rows, (r, i) => {
    const p = oof[i]!;
    return { abstain: p < threshold || r.signals.chunkCount === 0, pAnswerable: p };
  });
  const legacy = evaluateAbstention(rows, (r) => ({ abstain: legacyAbstains(r.signals) }));
  return { model, threshold, targetFalseAbstain: opts.targetFalseAbstain, crossValidated, legacy };
}
