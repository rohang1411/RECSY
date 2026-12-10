/**
 * Scorecard validity statistics: test-retest noise, rank flips, inter-model agreement, objective anchors, calibration.
 *
 * Contents: `spearman`, `priceSegment`, `testRetest`, `interModel`, `anchorAgreement`, `confidenceCalibration`,
 * `decideBradleyTerry`, types `ScoreObs`, `Snapshot`.
 *
 * Notes: Plan 35 WP-14. Pure functions over snapshots of the `aspects` table (one snapshot per scoring run), so
 * they need no database or LLM and are fully unit-tested on synthetic data. A rank flip is a pair of phones in the
 * same price segment, on the same aspect, whose order differs between two runs of the same pipeline. The decision
 * rule is the plan's: more than 20% within-segment flips, or Spearman rho below 0.5 against an objective anchor,
 * triggers the pairwise Bradley-Terry scorecard (WP-25). Anchors come from catalog specs, so they check that the
 * score moves with a measurable quantity; they are not ground truth for "which phone has better battery life".
 * Nothing here invents a threshold except the three the plan names, which are exported as constants.
 *
 * Used by: `scripts/eval-scorecard.ts`.
 */

/** One stored aspect score for one phone in one run. */
export interface ScoreObs {
  readonly slug: string;
  readonly aspect: string;
  readonly score: number;
  readonly confidence: number;
  /** Price segment label from `priceSegment`, or `unknown`. */
  readonly segment: string;
}

export interface Snapshot {
  readonly label: string;
  readonly rows: readonly ScoreObs[];
}

/** Plan 35 WP-14 decision thresholds. */
export const FLIP_RATE_LIMIT = 0.2;
export const ANCHOR_RHO_MIN = 0.5;

/** USD price bands used as "segments" for within-segment comparisons. */
export function priceSegment(msrpUsd: number | null | undefined): string {
  if (msrpUsd === null || msrpUsd === undefined || !Number.isFinite(msrpUsd) || msrpUsd <= 0)
    return 'unknown';
  if (msrpUsd < 300) return 'under-300';
  if (msrpUsd < 600) return '300-600';
  if (msrpUsd < 1000) return '600-1000';
  return '1000-plus';
}

function mean(xs: readonly number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function sd(xs: readonly number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
}

function ranks(xs: readonly number[]): number[] {
  const idx = xs.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const out = new Array<number>(xs.length);
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1]![0] === idx[i]![0]) j += 1;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k += 1) out[idx[k]![1]] = r;
    i = j + 1;
  }
  return out;
}

/** Spearman rank correlation with average ranks for ties; null when undefined (n < 3 or no variance). */
export function spearman(x: readonly number[], y: readonly number[]): number | null {
  if (x.length !== y.length || x.length < 3) return null;
  const rx = ranks(x);
  const ry = ranks(y);
  const mx = mean(rx);
  const my = mean(ry);
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < rx.length; i += 1) {
    num += (rx[i]! - mx) * (ry[i]! - my);
    dx += (rx[i]! - mx) ** 2;
    dy += (ry[i]! - my) ** 2;
  }
  if (dx === 0 || dy === 0) return null;
  return num / Math.sqrt(dx * dy);
}

const key = (o: { slug: string; aspect: string }) => `${o.slug}\u0000${o.aspect}`;

export interface TestRetestResult {
  readonly runs: number;
  readonly cells: number;
  /** Mean over (phone, aspect) cells of the SD across runs. */
  readonly meanSd: number;
  readonly maxSd: number;
  readonly sdByAspect: Readonly<Record<string, number>>;
  /** Pairs (same segment, same aspect) with a strict order in at least two runs. */
  readonly pairsCompared: number;
  readonly pairsFlipped: number;
  /** `pairsFlipped / pairsCompared`, or null when no pair could be compared. */
  readonly flipRate: number | null;
}

/** Variation across repeated runs of the same pipeline on the same phones. Needs at least two snapshots. */
export function testRetest(snapshots: readonly Snapshot[]): TestRetestResult {
  if (snapshots.length < 2) throw new Error('testRetest needs at least two snapshots');
  const byCell = new Map<
    string,
    { aspect: string; segment: string; slug: string; scores: number[] }
  >();
  for (const s of snapshots)
    for (const r of s.rows) {
      const k = key(r);
      const c = byCell.get(k) ?? { aspect: r.aspect, segment: r.segment, slug: r.slug, scores: [] };
      c.scores.push(r.score);
      byCell.set(k, c);
    }
  const cells = [...byCell.values()].filter((c) => c.scores.length >= 2);
  const sds = cells.map((c) => sd(c.scores));
  const perAspect = new Map<string, number[]>();
  cells.forEach((c, i) => perAspect.set(c.aspect, [...(perAspect.get(c.aspect) ?? []), sds[i]!]));
  const sdByAspect: Record<string, number> = {};
  for (const [a, v] of perAspect) sdByAspect[a] = mean(v);

  // Rank flips, per aspect and segment.
  const groups = new Map<string, Map<string, Map<string, number>>>(); // aspect|segment -> slug -> label -> score
  for (const s of snapshots)
    for (const r of s.rows) {
      const g = `${r.aspect}\u0000${r.segment}`;
      const m = groups.get(g) ?? new Map<string, Map<string, number>>();
      const per = m.get(r.slug) ?? new Map<string, number>();
      per.set(s.label, r.score);
      m.set(r.slug, per);
      groups.set(g, m);
    }
  let compared = 0;
  let flipped = 0;
  for (const m of groups.values()) {
    const slugs = [...m.keys()];
    for (let i = 0; i < slugs.length; i += 1)
      for (let j = i + 1; j < slugs.length; j += 1) {
        const a = m.get(slugs[i]!)!;
        const b = m.get(slugs[j]!)!;
        let sawUp = false;
        let sawDown = false;
        let strict = 0;
        for (const [label, sa] of a) {
          const sb = b.get(label);
          if (sb === undefined || sa === sb) continue;
          strict += 1;
          if (sa > sb) sawUp = true;
          else sawDown = true;
        }
        if (strict >= 2) {
          compared += 1;
          if (sawUp && sawDown) flipped += 1;
        }
      }
  }
  return {
    runs: snapshots.length,
    cells: cells.length,
    meanSd: cells.length ? mean(sds) : 0,
    maxSd: cells.length ? Math.max(...sds) : 0,
    sdByAspect,
    pairsCompared: compared,
    pairsFlipped: flipped,
    flipRate: compared > 0 ? flipped / compared : null,
  };
}

function meanScores(snaps: readonly Snapshot[]): Map<string, { aspect: string; mean: number }> {
  const acc = new Map<string, { aspect: string; xs: number[] }>();
  for (const s of snaps)
    for (const r of s.rows) {
      const c = acc.get(key(r)) ?? { aspect: r.aspect, xs: [] };
      c.xs.push(r.score);
      acc.set(key(r), c);
    }
  return new Map([...acc].map(([k, v]) => [k, { aspect: v.aspect, mean: mean(v.xs) }]));
}

export interface InterModelResult {
  readonly pairs: number;
  /** Spearman rho over all (phone, aspect) cells, or null. */
  readonly overallRho: number | null;
  readonly rhoByAspect: Readonly<Record<string, number | null>>;
}

/** Agreement between two groups of runs (for example two models), over cells scored in both. */
export function interModel(a: readonly Snapshot[], b: readonly Snapshot[]): InterModelResult {
  const ma = meanScores(a);
  const mb = meanScores(b);
  const xs: number[] = [];
  const ys: number[] = [];
  const byAspect = new Map<string, { x: number[]; y: number[] }>();
  for (const [k, va] of ma) {
    const vb = mb.get(k);
    if (!vb) continue;
    xs.push(va.mean);
    ys.push(vb.mean);
    const g = byAspect.get(va.aspect) ?? { x: [], y: [] };
    g.x.push(va.mean);
    g.y.push(vb.mean);
    byAspect.set(va.aspect, g);
  }
  const rhoByAspect: Record<string, number | null> = {};
  for (const [asp, g] of byAspect) rhoByAspect[asp] = spearman(g.x, g.y);
  return { pairs: xs.length, overallRho: spearman(xs, ys), rhoByAspect };
}

export interface AnchorDef {
  readonly name: string;
  readonly aspect: string;
}

/** Objective quantity per phone, for example battery capacity in mAh. */
export type AnchorValues = ReadonlyMap<string, number>;

export interface AnchorResult {
  readonly name: string;
  readonly aspect: string;
  readonly phones: number;
  readonly rho: number | null;
  readonly passes: boolean | null;
}

/** Spearman between the mean aspect score and an objective quantity from catalog specs. */
export function anchorAgreement(
  snapshots: readonly Snapshot[],
  anchors: readonly { def: AnchorDef; values: AnchorValues }[],
): AnchorResult[] {
  const means = meanScores(snapshots);
  return anchors.map(({ def, values }) => {
    const xs: number[] = [];
    const ys: number[] = [];
    for (const [slug, v] of values) {
      const m = means.get(key({ slug, aspect: def.aspect }));
      if (m) {
        xs.push(m.mean);
        ys.push(v);
      }
    }
    const rho = spearman(xs, ys);
    return {
      name: def.name,
      aspect: def.aspect,
      phones: xs.length,
      rho,
      passes: rho === null ? null : rho >= ANCHOR_RHO_MIN,
    };
  });
}

export interface CalibrationResult {
  readonly cells: number;
  /** Spearman between confidence and the negative absolute deviation from the cell's median score; positive is good. */
  readonly rho: number | null;
  /** Mean absolute deviation by confidence tercile (low, mid, high). */
  readonly madByTercile: readonly [number | null, number | null, number | null];
}

/** Does higher stated confidence go with a score that stays put across runs? */
export function confidenceCalibration(snapshots: readonly Snapshot[]): CalibrationResult {
  const acc = new Map<string, { scores: number[]; conf: number[] }>();
  for (const s of snapshots)
    for (const r of s.rows) {
      const c = acc.get(key(r)) ?? { scores: [], conf: [] };
      c.scores.push(r.score);
      c.conf.push(r.confidence);
      acc.set(key(r), c);
    }
  const pts: { conf: number; dev: number }[] = [];
  for (const c of acc.values()) {
    if (c.scores.length < 2) continue;
    const sorted = [...c.scores].sort((a, b) => a - b);
    const mid =
      sorted.length % 2
        ? sorted[(sorted.length - 1) / 2]!
        : (sorted[sorted.length / 2 - 1]! + sorted[sorted.length / 2]!) / 2;
    const conf = mean(c.conf);
    const dev = mean(c.scores.map((x) => Math.abs(x - mid)));
    pts.push({ conf, dev });
  }
  const rho = spearman(
    pts.map((p) => p.conf),
    pts.map((p) => -p.dev),
  );
  const order = [...pts].sort((a, b) => a.conf - b.conf);
  const third = Math.floor(order.length / 3);
  const slice = (from: number, to: number) => {
    const part = order.slice(from, to);
    return part.length ? mean(part.map((p) => p.dev)) : null;
  };
  const madByTercile: CalibrationResult['madByTercile'] =
    third === 0
      ? [null, null, null]
      : [slice(0, third), slice(third, 2 * third), slice(2 * third, order.length)];
  return { cells: pts.length, rho, madByTercile };
}

export interface Decision {
  readonly triggerWp25: boolean;
  readonly reasons: readonly string[];
  /** True when there was not enough data to apply the rule at all. */
  readonly insufficient: boolean;
}

/** Plan 35 WP-14 rule: more than 20% flips, or any objective anchor below rho 0.5, triggers WP-25. */
export function decideBradleyTerry(input: {
  readonly flipRate: number | null;
  readonly anchors: readonly AnchorResult[];
}): Decision {
  const reasons: string[] = [];
  if (input.flipRate !== null && input.flipRate > FLIP_RATE_LIMIT)
    reasons.push(`within-segment flip rate above ${FLIP_RATE_LIMIT * 100}%`);
  for (const a of input.anchors)
    if (a.passes === false) reasons.push(`anchor ${a.name} rho below ${ANCHOR_RHO_MIN}`);
  const measured = input.flipRate !== null || input.anchors.some((a) => a.rho !== null);
  return { triggerWp25: reasons.length > 0, reasons, insufficient: !measured };
}
