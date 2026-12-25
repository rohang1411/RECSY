/**
 * How an ingestion run went.
 *
 * Contents: `classifyIngestOutcome` (one phone), `addAdapterReads` and `unreadableSources` (a whole run).
 * Notes: a fetch that finds nothing usable is not an error, so a run stays green while one source type yields
 * nothing at all. That is how video ingestion stopped unnoticed when YouTube began refusing the runners.
 * Used by: `scripts/ingest-auto.ts`.
 */
export function classifyIngestOutcome(input: {
  readonly sourcesWritten: number;
  readonly chunksWritten: number;
  readonly errors: number;
  readonly hasActiveCorpus: boolean;
  readonly hasQuotaFailures: boolean;
}): 'success' | 'partial' | 'failed' | 'quota_exhausted' | 'empty' {
  const hasContent = input.sourcesWritten > 0 || input.chunksWritten > 0 || input.hasActiveCorpus;
  if (input.errors === 0) return hasContent ? 'success' : 'empty';
  if (input.hasQuotaFailures) return 'quota_exhausted';
  return hasContent ? 'partial' : 'failed';
}

/** Fewer attempts than this say nothing: a few videos without captions in a row is normal. */
const MIN_ATTEMPTS = 5;

export interface AdapterReads {
  readonly read: number;
  readonly unreadable: number;
}

interface AdapterRun {
  readonly type: string;
  readonly fetched: number;
  readonly skippedUnusable: number;
  readonly errors: readonly unknown[];
}

/** Add one phone's adapter results to the run's totals. */
export function addAdapterReads(
  totals: Map<string, AdapterReads>,
  adapters: readonly AdapterRun[],
): void {
  for (const a of adapters) {
    const seen = totals.get(a.type) ?? { read: 0, unreadable: 0 };
    totals.set(a.type, {
      read: seen.read + a.fetched,
      unreadable: seen.unreadable + a.skippedUnusable + a.errors.length,
    });
  }
}

/** Source types that were tried often enough and could not be read even once. */
export function unreadableSources(
  totals: ReadonlyMap<string, AdapterReads>,
): { type: string; attempts: number }[] {
  return [...totals]
    .filter(([, t]) => t.read === 0 && t.unreadable >= MIN_ATTEMPTS)
    .map(([type, t]) => ({ type, attempts: t.unreadable }));
}
