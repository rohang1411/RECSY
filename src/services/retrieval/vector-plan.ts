/**
 * Arithmetic for the pgvector plan check (Plan 35 WP-33).
 *
 * Purpose: an approximate (HNSW) index search that is filtered to one phone can come back with fewer rows than asked
 *   for, or with different rows than an exact search, because the filter is applied after the index returns its
 *   candidates. These helpers turn what the check script saw into counts, so the script only does database I/O.
 * Contents: `planUsesHnsw`, `recallAtK`, `summarizePlanCheck`, types `PhoneProbe`, `PlanCheckSummary`.
 * Notes: pure. "Underfilled" means fewer rows than `min(k, active chunks of the phone)`. Recall is the share of the
 *   exact top-k that the approximate search also returned. Nothing here decides a setting: the script prints the
 *   counts and the owner chooses `PGVECTOR_ITERATIVE_SCAN`.
 * Used by: `scripts/vector-plan-check.ts`.
 */

/** True when an EXPLAIN plan scans the chunks table through an HNSW index. */
export function planUsesHnsw(planLines: readonly string[]): boolean {
  return planLines.some((l) => /Index (Only )?Scan using \S*(hnsw|embedding)\S*/i.test(l));
}

/** Share of the exact top-k ids that the approximate result also contains. Null when the exact list is empty. */
export function recallAtK(approx: readonly string[], exact: readonly string[]): number | null {
  if (exact.length === 0) return null;
  const got = new Set(approx);
  return exact.filter((id) => got.has(id)).length / exact.length;
}

export interface PhoneProbe {
  readonly phoneId: string;
  readonly activeChunks: number;
  /** Rows returned by the production query as it is today. */
  readonly defaultIds: readonly string[];
  /** Rows returned with iterative scan on; null when that setting was not tried (older pgvector). */
  readonly iterativeIds: readonly string[] | null;
  /** Rows of an exact search (index scans off). */
  readonly exactIds: readonly string[];
  readonly defaultUsesHnsw: boolean;
}

export interface PlanCheckSummary {
  readonly phones: number;
  readonly k: number;
  readonly defaultUnderfilled: number;
  readonly iterativeUnderfilled: number | null;
  readonly defaultMeanRecall: number | null;
  readonly iterativeMeanRecall: number | null;
  readonly defaultUsesHnswCount: number;
}

function mean(values: readonly (number | null)[]): number | null {
  const v = values.filter((x): x is number => x !== null);
  return v.length === 0 ? null : v.reduce((a, b) => a + b, 0) / v.length;
}

export function summarizePlanCheck(probes: readonly PhoneProbe[], k: number): PlanCheckSummary {
  const expected = (p: PhoneProbe) => Math.min(k, p.activeChunks);
  const tried = probes.filter((p) => p.iterativeIds !== null);
  return {
    phones: probes.length,
    k,
    defaultUnderfilled: probes.filter((p) => p.defaultIds.length < expected(p)).length,
    iterativeUnderfilled:
      tried.length === 0 ? null : tried.filter((p) => p.iterativeIds!.length < expected(p)).length,
    defaultMeanRecall: mean(probes.map((p) => recallAtK(p.defaultIds, p.exactIds))),
    iterativeMeanRecall:
      tried.length === 0 ? null : mean(tried.map((p) => recallAtK(p.iterativeIds!, p.exactIds))),
    defaultUsesHnswCount: probes.filter((p) => p.defaultUsesHnsw).length,
  };
}
