/**
 * Tests for the exchange rate loader and refresher.
 *
 * Contents: merging table rows over the static fallback, staleness, failure handling and the refresh upserts.
 *
 * Notes: Plan 35 WP-26. Fake database objects and a fake fetch; no network, no database.
 *
 * Used by: Vitest.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_EXCHANGE_RATES } from './currency';
import {
  EXCHANGE_RATE_MAX_AGE_MS,
  loadExchangeRates,
  mergeRates,
  refreshExchangeRates,
  resetExchangeRatesCacheForTest,
} from './exchange-rates';

const now = new Date('2026-12-10T00:00:00Z');
const fresh = new Date(now.getTime() - 60_000);
const stale = new Date(now.getTime() - EXCHANGE_RATE_MAX_AGE_MS - 1000);

beforeEach(() => resetExchangeRatesCacheForTest());

describe('mergeRates', () => {
  it('overrides the static table with fresh rows and keeps other currencies', () => {
    const r = mergeRates([{ quoteCurrency: 'eur', rate: '0.95', fetchedAt: fresh }], now);
    expect(r.rates.EUR).toBe(0.95);
    expect(r.rates.GBP).toBe(DEFAULT_EXCHANGE_RATES.rates.GBP);
    expect(r.rates.USD).toBe(1);
  });

  it('ignores stale, zero and unparseable rows', () => {
    const r = mergeRates(
      [
        { quoteCurrency: 'EUR', rate: '0.5', fetchedAt: stale },
        { quoteCurrency: 'GBP', rate: '0', fetchedAt: fresh },
        { quoteCurrency: 'INR', rate: 'abc', fetchedAt: fresh },
      ],
      now,
    );
    expect(r.rates.EUR).toBe(DEFAULT_EXCHANGE_RATES.rates.EUR);
    expect(r.rates.GBP).toBe(DEFAULT_EXCHANGE_RATES.rates.GBP);
    expect(r.rates.INR).toBe(DEFAULT_EXCHANGE_RATES.rates.INR);
  });
});

describe('loadExchangeRates', () => {
  const dbWith = (rows: unknown[] | Error) => ({
    select: vi.fn(() => ({
      from: () => ({
        where: async () => {
          if (rows instanceof Error) throw rows;
          return rows;
        },
      }),
    })),
  });

  it('reads the table once and serves the next call from memory', async () => {
    const db = dbWith([{ quoteCurrency: 'JPY', rate: '150', fetchedAt: fresh }]);
    const a = await loadExchangeRates(db as never, now);
    const b = await loadExchangeRates(db as never, now);
    expect(a.rates.JPY).toBe(150);
    expect(b).toBe(a);
    expect(db.select).toHaveBeenCalledTimes(1);
  });

  it('falls back to the static table when the query fails', async () => {
    const r = await loadExchangeRates(dbWith(new Error('db down')) as never, now);
    expect(r).toBe(DEFAULT_EXCHANGE_RATES);
  });
});

describe('refreshExchangeRates', () => {
  const makeDb = () => {
    const upserts: unknown[] = [];
    const db = {
      insert: vi.fn(() => ({
        values: (v: unknown) => ({
          onConflictDoUpdate: async () => {
            upserts.push(v);
          },
        }),
      })),
    };
    return { db, upserts };
  };

  it('upserts each supported currency the source returns and reports the rest', async () => {
    const { db, upserts } = makeDb();
    const res = await refreshExchangeRates(
      db as never,
      async () => ({
        result: 'success',
        rates: { EUR: 0.9, GBP: 0.8, INR: 85, CAD: 1.4, AUD: 1.5 },
      }),
      now,
    );
    expect(res.updated).toBe(5);
    expect(res.skipped).toEqual(['JPY']);
    expect(upserts[0]).toMatchObject({ baseCurrency: 'USD', quoteCurrency: 'EUR', rate: '0.9' });
  });

  it('throws when the source does not report success, writing nothing', async () => {
    const { db, upserts } = makeDb();
    await expect(
      refreshExchangeRates(db as never, async () => ({ result: 'error' }), now),
    ).rejects.toThrow('no rates');
    expect(upserts).toHaveLength(0);
  });
});
