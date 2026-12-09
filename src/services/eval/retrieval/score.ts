/**
 * Retrieval scoring against graded qrels, with bootstrap intervals and a paired regression test.
 *
 * Contents: `scoreUnit`, `aggregate`, `pairedDifference`, `regressed` and the `UnitScore` type.
 *
 * Notes: Plan 35 WP-11. A unit is one (query, phone) pair. Relevant means grade 2 or 3. Chunks the labelers never
 * saw count as not relevant (the TREC convention), so every unit also reports `judged@k`, the share of the top k
 * that has a label: a low value means the system returns passages the pool never covered, and its scores are a
 * lower bound. Recall and MRR are undefined for a unit with no relevant chunk and are left out of their averages; nDCG is undefined only when every graded chunk has grade 0. nDCG uses gain 2^grade - 1 and the ideal ranking built from every
 * graded chunk of the unit. Intervals are seeded percentile bootstraps over units. The regression test is a paired
 * bootstrap on the per-unit difference: it flags a drop only when the whole 95% interval is below zero.
 *
 * Used by: `src/services/eval/retrieval/harness.ts` and `scripts/eval-retrieval-v3.ts`.
 */
import { seededRandom } from '../gold/agreement';

export const RELEVANT_GRADE = 2;
export const DEFAULT_KS = [5, 8, 20] as const;

export interface UnitScore {
  readonly unitId: string;
  /** Metric name (for example `recall@8`, `ndcg@8`, `mrr`, `judged@8`, `fts-hit`) to value, or null if undefined. */
  readonly values: Readonly<Record<string, number | null>>;
}

const gain = (g: number) => 2 ** g - 1;

function dcg(grades: readonly number[], k: number): number {
  let s = 0;
  for (let i = 0; i < Math.min(k, grades.length); i += 1) s += gain(grades[i]!) / Math.log2(i + 2);
  return s;
}

/**
 * Score one ranked list.
 * @param ranked chunk keys, best first
 * @param grades every labelled chunk of this unit: key to grade 0..3
 */
export function scoreUnit(
  unitId: string,
  ranked: readonly string[],
  grades: ReadonlyMap<string, number>,
  ks: readonly number[] = DEFAULT_KS,
): UnitScore {
  const values: Record<string, number | null> = {};
  const relevantTotal = [...grades.values()].filter((g) => g >= RELEVANT_GRADE).length;
  const ideal = [...grades.values()].sort((a, b) => b - a);
  const got = ranked.map((key) => grades.get(key));
  const gotGrades = got.map((g) => g ?? 0);
  for (const k of ks) {
    const top = got.slice(0, k);
    const hits = top.filter((g) => (g ?? 0) >= RELEVANT_GRADE).length;
    values[`recall@${k}`] = relevantTotal > 0 ? Math.min(1, hits / relevantTotal) : null;
    const idcg = dcg(ideal, k);
    values[`ndcg@${k}`] = idcg > 0 ? dcg(gotGrades, k) / idcg : null;
    values[`judged@${k}`] =
      top.length > 0 ? top.filter((g) => g !== undefined).length / top.length : null;
  }
  if (relevantTotal > 0) {
    const first = got.findIndex((g) => (g ?? 0) >= RELEVANT_GRADE);
    values.mrr = first === -1 ? 0 : 1 / (first + 1);
  } else values.mrr = null;
  values['non-empty'] = ranked.length > 0 ? 1 : 0;
  return { unitId, values };
}

export interface Aggregate {
  /** Units with a defined value for this metric. */
  readonly n: number;
  readonly mean: number;
  readonly ci95: [number, number];
}

const mean = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

function percentileInterval(draws: number[], point: number): [number, number] {
  draws.sort((a, b) => a - b);
  const lo = draws[Math.floor(0.025 * (draws.length - 1))]!;
  const hi = draws[Math.ceil(0.975 * (draws.length - 1))]!;
  return [Math.min(lo, point), Math.max(hi, point)];
}

/** Mean of every metric over the units that define it, with a seeded percentile bootstrap interval. */
export function aggregate(
  units: readonly UnitScore[],
  options: { resamples?: number; seed?: number } = {},
): Record<string, Aggregate> {
  const resamples = options.resamples ?? 2000;
  const names = new Set(units.flatMap((u) => Object.keys(u.values)));
  const out: Record<string, Aggregate> = {};
  for (const name of names) {
    const xs = units.map((u) => u.values[name]).filter((v): v is number => v != null);
    if (xs.length === 0) continue;
    const rand = seededRandom(options.seed ?? 7);
    const draws: number[] = [];
    for (let r = 0; r < resamples; r += 1) {
      let s = 0;
      for (let i = 0; i < xs.length; i += 1) s += xs[Math.floor(rand() * xs.length)]!;
      draws.push(s / xs.length);
    }
    const m = mean(xs);
    out[name] = { n: xs.length, mean: m, ci95: percentileInterval(draws, m) };
  }
  return out;
}

export interface PairedDifference {
  readonly n: number;
  /** head minus base. */
  readonly meanDiff: number;
  readonly ci95: [number, number];
}

/** Paired bootstrap of head minus base over the units both runs scored with a defined value. */
export function pairedDifference(
  base: readonly UnitScore[],
  head: readonly UnitScore[],
  metric: string,
  options: { resamples?: number; seed?: number } = {},
): PairedDifference | null {
  const baseById = new Map(base.map((u) => [u.unitId, u.values[metric]]));
  const diffs: number[] = [];
  for (const u of head) {
    const b = baseById.get(u.unitId);
    const h = u.values[metric];
    if (b != null && h != null) diffs.push(h - b);
  }
  if (diffs.length === 0) return null;
  const rand = seededRandom(options.seed ?? 11);
  const resamples = options.resamples ?? 2000;
  const draws: number[] = [];
  for (let r = 0; r < resamples; r += 1) {
    let s = 0;
    for (let i = 0; i < diffs.length; i += 1) s += diffs[Math.floor(rand() * diffs.length)]!;
    draws.push(s / diffs.length);
  }
  const m = mean(diffs);
  return { n: diffs.length, meanDiff: m, ci95: percentileInterval(draws, m) };
}

/** True when the head is worse than the base beyond noise: the whole paired 95% interval is below zero. */
export const regressed = (d: PairedDifference | null): boolean => d !== null && d.ci95[1] < 0;
