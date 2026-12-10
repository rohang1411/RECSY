/**
 * Small logistic regression for the abstention model: fit, predict, AUC, threshold at a target rate.
 *
 * Contents: `fitLogistic`, `predictProb`, `auc`, `thresholdForRecall`, type `LogisticModel`.
 *
 * Notes: Plan 35 WP-22. Features are standardized, then fitted by Newton-Raphson (IRLS) with an L2 penalty on
 * the weights (not the intercept), which keeps the fit stable when a feature is nearly constant or the classes
 * separate. The model has a handful of features and a few hundred rows, so no library is needed. Everything is
 * deterministic: no random start. Coefficients are stored on the original feature scale so production can
 * score a raw feature vector without knowing the training data.
 *
 * Used by: `src/services/eval/tuning/abstention.ts`.
 */

export interface LogisticModel {
  /** Weights on the raw (unstandardized) features. */
  readonly weights: readonly number[];
  readonly intercept: number;
}

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

/** Probability of the positive class for a raw feature vector. */
export function predictProb(model: LogisticModel, x: readonly number[]): number {
  let z = model.intercept;
  for (let i = 0; i < model.weights.length; i += 1) z += model.weights[i]! * (x[i] ?? 0);
  return sigmoid(z);
}

function solve(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col += 1) {
    let piv = col;
    for (let r = col + 1; r < n; r += 1)
      if (Math.abs(m[r]![col]!) > Math.abs(m[piv]![col]!)) piv = r;
    [m[col], m[piv]] = [m[piv]!, m[col]!];
    const d = m[col]![col]!;
    if (Math.abs(d) < 1e-12) throw new Error('Singular system in logistic fit');
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue;
      const f = m[r]![col]! / d;
      for (let c = col; c <= n; c += 1) m[r]![c] = m[r]![c]! - f * m[col]![c]!;
    }
  }
  return m.map((row, i) => row[n]! / row[i]!);
}

export function fitLogistic(
  x: readonly (readonly number[])[],
  y: readonly (0 | 1)[],
  opts: { l2?: number; maxIter?: number } = {},
): LogisticModel {
  const n = x.length;
  if (n === 0 || n !== y.length) throw new Error('fitLogistic needs matching, non-empty x and y');
  if (!y.includes(0) || !y.includes(1)) throw new Error('fitLogistic needs both classes');
  const d = x[0]!.length;
  const l2 = opts.l2 ?? 1;
  const mean = Array.from({ length: d }, (_, j) => x.reduce((s, r) => s + r[j]!, 0) / n);
  const sd = Array.from({ length: d }, (_, j) => {
    const v = x.reduce((s, r) => s + (r[j]! - mean[j]!) ** 2, 0) / n;
    return Math.sqrt(v) || 1;
  });
  const z = x.map((r) => r.map((v, j) => (v - mean[j]!) / sd[j]!));
  // beta[0] is the intercept, beta[1..d] the weights on standardized features.
  let beta = new Array<number>(d + 1).fill(0);
  for (let iter = 0; iter < (opts.maxIter ?? 50); iter += 1) {
    const grad = new Array<number>(d + 1).fill(0);
    const hess = Array.from({ length: d + 1 }, () => new Array<number>(d + 1).fill(0));
    for (let i = 0; i < n; i += 1) {
      const row = [1, ...z[i]!];
      const p = sigmoid(row.reduce((s, v, j) => s + v * beta[j]!, 0));
      const w = Math.max(p * (1 - p), 1e-9);
      for (let a = 0; a <= d; a += 1) {
        grad[a] = grad[a]! + (y[i]! - p) * row[a]!;
        for (let b = 0; b <= d; b += 1) hess[a]![b] = hess[a]![b]! + w * row[a]! * row[b]!;
      }
    }
    for (let j = 1; j <= d; j += 1) {
      grad[j] = grad[j]! - l2 * beta[j]!;
      hess[j]![j] = hess[j]![j]! + l2;
    }
    const step = solve(hess, grad);
    beta = beta.map((b, j) => b + step[j]!);
    if (Math.max(...step.map(Math.abs)) < 1e-8) break;
  }
  const weights = beta.slice(1).map((b, j) => b / sd[j]!);
  const intercept = beta[0]! - weights.reduce((s, w, j) => s + w * mean[j]!, 0);
  return { weights, intercept };
}

/** Area under the ROC curve for positive-class scores; ties count half. Null when a class is empty. */
export function auc(scores: readonly number[], labels: readonly (0 | 1)[]): number | null {
  const pos: number[] = [];
  const neg: number[] = [];
  scores.forEach((s, i) => (labels[i] === 1 ? pos : neg).push(s));
  if (pos.length === 0 || neg.length === 0) return null;
  let wins = 0;
  for (const p of pos) for (const q of neg) wins += p > q ? 1 : p === q ? 0.5 : 0;
  return wins / (pos.length * neg.length);
}

/**
 * Largest threshold t such that at most `maxRate` of the positive-class rows score strictly below t, so abstaining
 * on `p < t` falsely abstains on no more than `maxRate` of the answerable queries. With `allowed` rows permitted
 * below, that is the `allowed`-th smallest score (0-based): any larger t would also count that row.
 */
export function thresholdForFalseAbstain(
  positiveScores: readonly number[],
  maxRate: number,
): number {
  if (positiveScores.length === 0) return 0;
  const sorted = [...positiveScores].sort((a, b) => a - b);
  const allowed = Math.floor(maxRate * sorted.length + 1e-9);
  return sorted[Math.min(allowed, sorted.length - 1)]!;
}
