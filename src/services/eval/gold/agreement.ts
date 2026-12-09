/**
 * Label agreement statistics for graded relevance labels.
 *
 * Contents: `weightedKappa` (quadratic or linear weights), `exactAgreement`, `binaryKappa` and a seeded
 * bootstrap interval, `bootstrapKappa`.
 *
 * Notes: Plan 35 WP-10 step 4. The accept rule is a weighted kappa of at least 0.6 between the LLM labels and the
 * owner's blind adjudication. Kappa is undefined when both raters use one label for every item (expected
 * disagreement is zero); the functions return `null` then instead of a made-up number. Labels are whole numbers
 * from 0 to `levels - 1` (default 4 levels: 0 to 3). Pure functions: no I/O, no randomness except a seeded
 * generator passed in.
 *
 * Used by: the adjudication report (`src/services/eval/gold/adjudication.ts`) and WP-10 acceptance.
 */

export interface Pair {
  readonly a: number;
  readonly b: number;
}

function check(pairs: readonly Pair[], levels: number): void {
  if (pairs.length === 0) throw new Error('No label pairs');
  for (const p of pairs)
    for (const v of [p.a, p.b])
      if (!Number.isInteger(v) || v < 0 || v >= levels)
        throw new Error(`Label ${v} is outside 0..${levels - 1}`);
}

/** Cohen's weighted kappa. Quadratic weights by default, the usual choice for ordinal relevance grades. */
export function weightedKappa(
  pairs: readonly Pair[],
  options: { levels?: number; weights?: 'quadratic' | 'linear' } = {},
): number | null {
  const levels = options.levels ?? 4;
  check(pairs, levels);
  const n = pairs.length;
  const weight = (i: number, j: number) =>
    options.weights === 'linear'
      ? Math.abs(i - j) / (levels - 1)
      : (i - j) ** 2 / (levels - 1) ** 2;
  const rowA = new Array<number>(levels).fill(0);
  const colB = new Array<number>(levels).fill(0);
  let observed = 0;
  for (const p of pairs) {
    rowA[p.a]! += 1;
    colB[p.b]! += 1;
    observed += weight(p.a, p.b);
  }
  observed /= n;
  let expected = 0;
  for (let i = 0; i < levels; i += 1)
    for (let j = 0; j < levels; j += 1) expected += weight(i, j) * (rowA[i]! / n) * (colB[j]! / n);
  if (expected === 0) return null;
  return 1 - observed / expected;
}

export function exactAgreement(pairs: readonly Pair[], levels = 4): number {
  check(pairs, levels);
  return pairs.filter((p) => p.a === p.b).length / pairs.length;
}

/** Kappa after turning grades into relevant (grade at or above `threshold`) or not. */
export function binaryKappa(pairs: readonly Pair[], threshold = 2, levels = 4): number | null {
  check(pairs, levels);
  return weightedKappa(
    pairs.map((p) => ({ a: p.a >= threshold ? 1 : 0, b: p.b >= threshold ? 1 : 0 })),
    { levels: 2 },
  );
}

/** Small seeded generator (mulberry32) so a bootstrap is repeatable. */
export function seededRandom(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** Percentile bootstrap 95% interval for weighted kappa. Resamples where kappa is undefined are skipped. */
export function bootstrapKappa(
  pairs: readonly Pair[],
  options: { levels?: number; resamples?: number; seed?: number } = {},
): { value: number; ci95: [number, number] } | null {
  const value = weightedKappa(pairs, { levels: options.levels });
  if (value === null) return null;
  const rand = seededRandom(options.seed ?? 1);
  const resamples = options.resamples ?? 2000;
  const draws: number[] = [];
  for (let r = 0; r < resamples; r += 1) {
    const sample = Array.from(
      { length: pairs.length },
      () => pairs[Math.floor(rand() * pairs.length)]!,
    );
    const k = weightedKappa(sample, { levels: options.levels });
    if (k !== null) draws.push(k);
  }
  if (draws.length < resamples / 2) return null;
  draws.sort((x, y) => x - y);
  const lo = draws[Math.floor(0.025 * (draws.length - 1))]!;
  const hi = draws[Math.ceil(0.975 * (draws.length - 1))]!;
  return { value, ci95: [Math.min(lo, value), Math.max(hi, value)] };
}
