#!/usr/bin/env tsx
/**
 * Spec coverage report: how many active phones have each matrix feature known (Plan 35 WP-26).
 *
 * Contents: one command, `pnpm catalog:coverage`.
 *
 * Notes: reads the recommendation catalog (needs `DATABASE_URL`, no LLM, no writes) and prints, for each feature of
 * the hard-feature matrix, how many phones say yes, say no or say nothing. A feature with a low known share cannot
 * exclude or confirm most phones, so a must-have on it shows "couldn't confirm" on most cards. It is a count of the
 * catalog, so nothing here needs a run record.
 *
 * Used by: `pnpm catalog:coverage`.
 */
import { getDb } from '@/services/db/client';
import { loadRecommendationCatalog } from '@/services/recommender/catalog';
import { computeSpecCoverage } from '@/services/recommender/spec-coverage';

async function main() {
  const catalog = await loadRecommendationCatalog(getDb(), 'US', { withSpecEmbeddings: false });
  const rows = computeSpecCoverage(catalog);
  const out = (s: string) => process.stdout.write(`${s}\n`);
  out(`${catalog.length} active phones in the catalog\n`);
  out('feature             yes    no  unknown  known');
  for (const r of rows)
    out(
      `${r.feature.padEnd(18)} ${String(r.yes).padStart(4)} ${String(r.no).padStart(5)} ${String(r.unknown).padStart(8)}  ${
        r.knownShare === null ? 'n/a' : `${Math.round(r.knownShare * 100)}%`
      }`,
    );
  process.exit(0);
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
