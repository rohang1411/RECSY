/**
 * Retrieval harness: runs named systems over labelled units and scores them.
 *
 * Contents: `runHarness`, `uniqueRelevantFound`, `compareRuns` and the `System`, `Unit` and `HarnessResult` types.
 *
 * Notes: Plan 35 WP-11. Systems are injected (the script wires the real vector, FTS and hybrid retrievers), so this
 * module is pure and unit-testable. A unit with no labelled chunk is skipped and counted, never scored as zero. A
 * search that throws is counted per system and scored as an empty ranking, and the result carries the count so a
 * caller can refuse to publish a run whose numbers come from failures. `uniqueRelevantFound` is the share of
 * relevant chunks in the top k that exactly one system found, the measure of what each retriever adds.
 *
 * Each search is timed (wall clock, injectable for tests) and the result carries p50 and p95 per system; a system
 * can ask to be paced (`minIntervalMs`) so a quota-limited step such as the LLM rerank stays under its rate limit,
 * and the wait is not counted in its latency (Plan 35 WP-24).
 *
 * Used by: `scripts/eval-retrieval-v3.ts`.
 */
import {
  DEFAULT_KS,
  RELEVANT_GRADE,
  aggregate,
  pairedDifference,
  regressed,
  scoreUnit,
  type Aggregate,
  type PairedDifference,
  type UnitScore,
} from './score';

export interface Unit {
  readonly unitId: string;
  readonly queryId: string;
  readonly query: string;
  readonly phoneSlug: string;
}

export interface System {
  readonly name: string;
  /** Ranked chunk keys (`sourceId:contentHash`), best first, at most `k`. */
  search(query: string, phoneSlug: string, k: number): Promise<readonly string[]>;
  /** Minimum time between the starts of two searches of this system, for rate-limited steps. */
  readonly minIntervalMs?: number;
}

export interface LatencySummary {
  readonly n: number;
  readonly p50: number;
  readonly p95: number;
}

/** Nearest-rank percentile summary; null when there are no samples. */
export function summarizeLatency(samples: readonly number[]): LatencySummary | null {
  if (samples.length === 0) return null;
  const s = [...samples].sort((a, b) => a - b);
  const at = (p: number) => s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]!;
  return { n: s.length, p50: at(0.5), p95: at(0.95) };
}

export interface SystemResult {
  readonly name: string;
  readonly units: readonly UnitScore[];
  readonly metrics: Readonly<Record<string, Aggregate>>;
  readonly searchErrors: number;
  /** Wall-clock time of successful searches; null when every search failed. */
  readonly latencyMs: LatencySummary | null;
}

export interface HarnessResult {
  readonly systems: readonly SystemResult[];
  readonly unitsScored: number;
  readonly unitsSkippedUnlabelled: number;
  /** Per system: share of relevant chunks in its top k that no other system had in its top k. */
  readonly unique: Readonly<
    Record<string, { found: number; unique: number; share: number | null }>
  >;
}

/** Relevant chunks (grade >= 2) in each system's top k, and how many only one system found. */
export function uniqueRelevantFound(
  rankings: Readonly<Record<string, readonly string[]>>,
  grades: ReadonlyMap<string, number>,
  k: number,
): Record<string, { found: number; unique: number }> {
  const sets = Object.fromEntries(
    Object.entries(rankings).map(([name, r]) => [
      name,
      new Set(r.slice(0, k).filter((key) => (grades.get(key) ?? 0) >= RELEVANT_GRADE)),
    ]),
  );
  const out: Record<string, { found: number; unique: number }> = {};
  for (const [name, set] of Object.entries(sets)) {
    let unique = 0;
    for (const key of set)
      if (!Object.entries(sets).some(([other, s]) => other !== name && s.has(key))) unique += 1;
    out[name] = { found: set.size, unique };
  }
  return out;
}

export async function runHarness(input: {
  systems: readonly System[];
  units: readonly Unit[];
  /** queryId to (chunk key to grade). */
  qrels: ReadonlyMap<string, ReadonlyMap<string, number>>;
  /** How many results each system returns; at least the largest metric cutoff. */
  depth?: number;
  ks?: readonly number[];
  /** The cutoff used for the unique-contribution report. */
  uniqueK?: number;
  onProgress?: (done: number, total: number) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<HarnessResult> {
  const now = input.now ?? (() => performance.now());
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const lastStart = new Map<string, number>();
  const ks = input.ks ?? DEFAULT_KS;
  const depth = input.depth ?? Math.max(...ks);
  const labelled = input.units.filter((u) => (input.qrels.get(u.queryId)?.size ?? 0) > 0);
  const perSystem = new Map<string, { scores: UnitScore[]; errors: number; ms: number[] }>(
    input.systems.map((s) => [s.name, { scores: [], errors: 0, ms: [] }]),
  );
  const uniq: Record<string, { found: number; unique: number }> = {};
  let done = 0;
  for (const unit of labelled) {
    const grades = input.qrels.get(unit.queryId)!;
    const rankings: Record<string, readonly string[]> = {};
    for (const system of input.systems) {
      const acc = perSystem.get(system.name)!;
      let ranked: readonly string[] = [];
      const gap = system.minIntervalMs ?? 0;
      const previous = lastStart.get(system.name);
      if (gap > 0 && previous !== undefined) {
        const wait = previous + gap - now();
        if (wait > 0) await sleep(wait);
      }
      lastStart.set(system.name, now());
      const t0 = now();
      try {
        ranked = await system.search(unit.query, unit.phoneSlug, depth);
        acc.ms.push(now() - t0);
      } catch {
        acc.errors += 1;
      }
      rankings[system.name] = ranked;
      acc.scores.push(scoreUnit(unit.unitId, ranked, grades, ks));
    }
    for (const [name, v] of Object.entries(
      uniqueRelevantFound(rankings, grades, input.uniqueK ?? 8),
    )) {
      const cur = (uniq[name] ??= { found: 0, unique: 0 });
      cur.found += v.found;
      cur.unique += v.unique;
    }
    done += 1;
    input.onProgress?.(done, labelled.length);
  }
  return {
    systems: input.systems.map((s) => {
      const acc = perSystem.get(s.name)!;
      return {
        name: s.name,
        units: acc.scores,
        metrics: aggregate(acc.scores),
        searchErrors: acc.errors,
        latencyMs: summarizeLatency(acc.ms),
      };
    }),
    unitsScored: labelled.length,
    unitsSkippedUnlabelled: input.units.length - labelled.length,
    unique: Object.fromEntries(
      Object.entries(uniq).map(([n, v]) => [
        n,
        { ...v, share: v.found > 0 ? v.unique / v.found : null },
      ]),
    ),
  };
}

export interface RunComparison {
  readonly metric: string;
  readonly diff: PairedDifference | null;
  readonly regressed: boolean;
}

/** Paired comparison of one system's units between a base run and a head run. */
export function compareRuns(
  base: readonly UnitScore[],
  head: readonly UnitScore[],
  metrics: readonly string[] = ['ndcg@8', 'recall@8', 'mrr'],
): RunComparison[] {
  return metrics.map((metric) => {
    const diff = pairedDifference(base, head, metric);
    return { metric, diff, regressed: regressed(diff) };
  });
}
