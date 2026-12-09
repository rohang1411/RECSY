/**
 * Gold dataset assembly: final relevance labels and qrels.
 *
 * Contents: `resolveFinalLabels`, `labelSummary` and `toQrelsJsonl`.
 *
 * Notes: Plan 35 WP-10. The final grade for a pooled chunk is the owner's grade when there is one; otherwise the
 * judges' grade when they agree; otherwise the consensus (mean rounded down, so doubt never inflates
 * relevance). Each line records where its grade came from, so a later analysis can restrict to human-checked or
 * judge-agreed labels. Chunks with no judge grade at all are left out (not labelled 0). Output is private data
 * for the store, never this repo.
 *
 * Used by: `scripts/eval-gold.ts` (build command).
 */
import { consensusLabel } from './adjudication';
import type { LedgerRecord } from './judge';

export type LabelSource = 'human' | 'judges-agree' | 'judges-consensus' | 'single-judge';

export interface Qrel {
  readonly queryId: string;
  readonly key: string;
  readonly grade: number;
  readonly source: LabelSource;
}

/** `queryId|chunkKey` for a pooled chunk. */
export const qrelId = (queryId: string, key: string) => `${queryId}|${key}`;

export interface HumanGrade {
  readonly queryId: string;
  readonly key: string;
  readonly grade: number;
}

export function resolveFinalLabels(
  ledgers: readonly (LedgerRecord & { batch?: string })[],
  human: readonly HumanGrade[] = [],
): Qrel[] {
  const byItem = new Map<string, { queryId: string; key: string; judges: Map<string, number> }>();
  for (const rec of ledgers)
    rec.order.forEach((key, i) => {
      const id = qrelId(rec.queryId, key);
      const item = byItem.get(id) ?? {
        queryId: rec.queryId,
        key,
        judges: new Map<string, number>(),
      };
      item.judges.set(rec.judge, rec.grades[i]!);
      byItem.set(id, item);
    });
  const humanBy = new Map(human.map((h) => [qrelId(h.queryId, h.key), h.grade]));
  const out: Qrel[] = [];
  for (const [id, item] of byItem) {
    const h = humanBy.get(id);
    if (h !== undefined) {
      out.push({ queryId: item.queryId, key: item.key, grade: h, source: 'human' });
      continue;
    }
    const grades = [...item.judges.values()];
    const llm = Object.fromEntries(item.judges);
    const agree = grades.every((g) => g === grades[0]);
    out.push({
      queryId: item.queryId,
      key: item.key,
      grade: consensusLabel(llm),
      source: grades.length === 1 ? 'single-judge' : agree ? 'judges-agree' : 'judges-consensus',
    });
  }
  return out.sort((a, b) => (qrelId(a.queryId, a.key) < qrelId(b.queryId, b.key) ? -1 : 1));
}

export interface LabelSummary {
  readonly total: number;
  readonly byGrade: Readonly<Record<string, number>>;
  readonly bySource: Readonly<Record<string, number>>;
  /** Queries with no chunk graded 2 or higher: nothing in the corpus answers them (or the pool missed it). */
  readonly queriesWithoutRelevant: number;
  readonly queries: number;
}

export function labelSummary(qrels: readonly Qrel[]): LabelSummary {
  const byGrade: Record<string, number> = {};
  const bySource: Record<string, number> = {};
  const relevant = new Map<string, boolean>();
  for (const q of qrels) {
    byGrade[String(q.grade)] = (byGrade[String(q.grade)] ?? 0) + 1;
    bySource[q.source] = (bySource[q.source] ?? 0) + 1;
    relevant.set(q.queryId, (relevant.get(q.queryId) ?? false) || q.grade >= 2);
  }
  return {
    total: qrels.length,
    byGrade,
    bySource,
    queries: relevant.size,
    queriesWithoutRelevant: [...relevant.values()].filter((v) => !v).length,
  };
}

export function toQrelsJsonl(qrels: readonly Qrel[]): string {
  return qrels.map((q) => JSON.stringify(q)).join('\n') + (qrels.length ? '\n' : '');
}
