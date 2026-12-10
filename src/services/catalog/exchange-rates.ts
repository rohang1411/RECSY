/**
 * Exchange rates from the `exchange_rates` table with the static table as a fallback (Plan 35 WP-26).
 *
 * Contents: `loadExchangeRates`, `refreshExchangeRates`, `mergeRates`, constants `EXCHANGE_RATE_MAX_AGE_MS`.
 *
 * Notes: the recommender normalizes budgets with a hard-coded table that drifts. `loadExchangeRates` reads the
 * table (kept for 10 minutes in memory), uses only rows younger than `EXCHANGE_RATE_MAX_AGE_MS`, and fills every
 * other currency from `DEFAULT_EXCHANGE_RATES`, so a stale or empty table, or a failed query, never breaks ranking.
 * `refreshExchangeRates` fetches open.er-api.com (free, no key) and upserts USD-based rates; run it daily with
 * `pnpm catalog:rates`. Network and database are injected so tests need neither.
 *
 * Used by: `src/services/recommender/run-recommendation.ts`, `scripts/catalog-rates.ts`.
 */
import { sql } from 'drizzle-orm';

import type { AppQueryDb } from '@/services/db/client';
import { exchangeRates } from '@/services/db/schema';

import { DEFAULT_EXCHANGE_RATES, type ExchangeRates } from './currency';

/** Rows older than this are ignored: a week-old rate is still closer than the static table, a month-old one is not. */
export const EXCHANGE_RATE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const CACHE_TTL_MS = 10 * 60 * 1000;

export interface RateRow {
  readonly quoteCurrency: string;
  readonly rate: string | number;
  readonly fetchedAt: Date;
}

/** Table rows over the static table; rows that are stale, non-positive or not finite are skipped. */
export function mergeRates(rows: readonly RateRow[], now: Date): ExchangeRates {
  const rates: Record<string, number> = { ...DEFAULT_EXCHANGE_RATES.rates };
  for (const r of rows) {
    const rate = typeof r.rate === 'number' ? r.rate : Number.parseFloat(r.rate);
    if (!Number.isFinite(rate) || rate <= 0) continue;
    if (now.getTime() - r.fetchedAt.getTime() > EXCHANGE_RATE_MAX_AGE_MS) continue;
    rates[r.quoteCurrency.toUpperCase()] = rate;
  }
  rates.USD = 1;
  return { base: 'USD', rates };
}

let cache: { value: ExchangeRates; expiresAt: number } | null = null;

export function resetExchangeRatesCacheForTest(): void {
  cache = null;
}

export async function loadExchangeRates(
  db: Pick<AppQueryDb, 'select'>,
  now: Date = new Date(),
): Promise<ExchangeRates> {
  if (cache && cache.expiresAt > now.getTime()) return cache.value;
  try {
    const rows = await db
      .select({
        quoteCurrency: exchangeRates.quoteCurrency,
        rate: exchangeRates.rate,
        fetchedAt: exchangeRates.fetchedAt,
      })
      .from(exchangeRates)
      .where(sql`${exchangeRates.baseCurrency} = 'USD'`);
    const value = mergeRates(rows, now);
    cache = { value, expiresAt: now.getTime() + CACHE_TTL_MS };
    return value;
  } catch {
    return DEFAULT_EXCHANGE_RATES;
  }
}

export interface RefreshResult {
  readonly updated: number;
  readonly skipped: readonly string[];
}

/** Fetches USD-based rates and upserts the currencies the app already supports (the static table's keys). */
export async function refreshExchangeRates(
  db: Pick<AppQueryDb, 'insert'>,
  fetchJson: (url: string) => Promise<unknown>,
  now: Date = new Date(),
): Promise<RefreshResult> {
  const body = (await fetchJson('https://open.er-api.com/v6/latest/USD')) as {
    result?: string;
    rates?: Record<string, unknown>;
  };
  if (body.result !== 'success' || !body.rates)
    throw new Error('exchange rate source returned no rates');
  let updated = 0;
  const skipped: string[] = [];
  for (const code of Object.keys(DEFAULT_EXCHANGE_RATES.rates)) {
    if (code === 'USD') continue;
    const rate = body.rates[code];
    if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
      skipped.push(code);
      continue;
    }
    await db
      .insert(exchangeRates)
      .values({
        baseCurrency: 'USD',
        quoteCurrency: code,
        rate: String(rate),
        source: 'open.er-api.com',
        fetchedAt: now,
      })
      .onConflictDoUpdate({
        target: [exchangeRates.baseCurrency, exchangeRates.quoteCurrency],
        set: { rate: String(rate), source: 'open.er-api.com', fetchedAt: now },
      });
    updated += 1;
  }
  return { updated, skipped };
}
