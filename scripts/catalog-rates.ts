#!/usr/bin/env tsx
/**
 * Refresh exchange rates in the `exchange_rates` table (Plan 35 WP-26).
 *
 * Contents: one command, `pnpm catalog:rates`.
 *
 * Notes: fetches USD-based rates from open.er-api.com (free, no key) and upserts the currencies the app supports.
 * Needs `DATABASE_URL`. Run it daily; the recommender falls back to the static table when rows are missing or
 * older than a week, so a missed day changes nothing visible.
 *
 * Used by: `pnpm catalog:rates`.
 */
import { refreshExchangeRates } from '@/services/catalog/exchange-rates';
import { getDb } from '@/services/db/client';

async function main() {
  const res = await refreshExchangeRates(getDb(), async (url) => {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`exchange rate source answered ${r.status}`);
    return r.json();
  });
  process.stdout.write(
    `Updated ${res.updated} rates${res.skipped.length ? `; not in the source: ${res.skipped.join(', ')}` : ''}.\n`,
  );
  process.exit(0);
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
