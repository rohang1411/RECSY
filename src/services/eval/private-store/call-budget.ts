/**
 * Eval call budget: a hard cap on judge and labeling LLM calls, kept in a ledger in the private store.
 *
 * Contents: `CallBudget` (reserve, remaining, usage) and `EvalBudgetExceededError`.
 *
 * Notes: Plan 35 D6 (owner decision 2026-12-09): about 5,000 judge calls per month for the nightly run,
 * and about 20,000 calls one-off for building the WP-10 gold dataset, enforced in code. The owner runs on
 * free-tier keys, so callers must reserve before every call and stop (not fail the whole run) when the
 * cap is reached; a run can resume the next day or month. An optional per-day cap lets a caller stay
 * under a daily request quota. The free-tier quota itself is not measured here; the caller supplies it.
 * The ledger is a JSON file written atomically (temp file then rename) so a crash cannot corrupt it.
 * Not safe for two processes at once; run one eval at a time.
 *
 * Used by: the WP-10 labeling pipeline and the nightly judge run (not yet built), `scripts/eval-store.ts`.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const NIGHTLY_MONTHLY_CAP = 5_000;
export const ONE_OFF_WP10_CAP = 20_000;

export class EvalBudgetExceededError extends Error {
  constructor(
    readonly pool: string,
    readonly window: string,
    readonly requested: number,
    readonly remaining: number,
  ) {
    super(
      `Eval call budget reached for ${pool} (${window}): requested ${requested}, remaining ${remaining}`,
    );
    this.name = 'EvalBudgetExceededError';
  }
}

export interface PoolConfig {
  /** Total calls allowed in one window. */
  readonly cap: number;
  /** `month` resets each UTC month, `once` never resets (a one-off allowance). */
  readonly window: 'month' | 'once';
  /** Optional cap per UTC day, for free-tier request quotas. */
  readonly dailyCap?: number;
}

export const DEFAULT_POOLS: Readonly<Record<string, PoolConfig>> = {
  nightly: { cap: NIGHTLY_MONTHLY_CAP, window: 'month' },
  'wp10-oneoff': { cap: ONE_OFF_WP10_CAP, window: 'once' },
};

interface Ledger {
  /** key: `${pool}|${windowKey}` */
  windows: Record<string, number>;
  /** key: `${pool}|${YYYY-MM-DD}` */
  days: Record<string, number>;
}

export class CallBudget {
  constructor(
    private readonly ledgerPath: string,
    private readonly pools: Readonly<Record<string, PoolConfig>> = DEFAULT_POOLS,
  ) {}

  private config(pool: string): PoolConfig {
    const c = this.pools[pool];
    if (!c) throw new Error(`Unknown eval budget pool: ${pool}`);
    return c;
  }

  private windowKey(pool: string, now: Date): string {
    return this.config(pool).window === 'once' ? 'once' : now.toISOString().slice(0, 7);
  }

  private read(): Ledger {
    if (!existsSync(this.ledgerPath)) return { windows: {}, days: {} };
    return JSON.parse(readFileSync(this.ledgerPath, 'utf8')) as Ledger;
  }

  private write(ledger: Ledger): void {
    mkdirSync(path.dirname(this.ledgerPath), { recursive: true });
    const tmp = `${this.ledgerPath}.tmp`;
    writeFileSync(tmp, JSON.stringify(ledger, null, 2) + '\n');
    renameSync(tmp, this.ledgerPath);
  }

  /** Calls still allowed now, the lower of the window cap and the daily cap. */
  remaining(pool: string, now: Date = new Date()): number {
    const cfg = this.config(pool);
    const ledger = this.read();
    const window = cfg.cap - (ledger.windows[`${pool}|${this.windowKey(pool, now)}`] ?? 0);
    const day =
      cfg.dailyCap === undefined
        ? Infinity
        : cfg.dailyCap - (ledger.days[`${pool}|${now.toISOString().slice(0, 10)}`] ?? 0);
    return Math.max(0, Math.min(window, day));
  }

  /**
   * Reserve `n` calls before making them. Throws `EvalBudgetExceededError` and records nothing when
   * the cap would be passed. Call again with a smaller `n`, or stop and resume later.
   */
  reserve(pool: string, n: number = 1, now: Date = new Date()): void {
    if (!Number.isSafeInteger(n) || n < 1)
      throw new Error('Reserve a positive whole number of calls');
    const left = this.remaining(pool, now);
    const cfg = this.config(pool);
    if (n > left)
      throw new EvalBudgetExceededError(
        pool,
        cfg.dailyCap !== undefined && left < cfg.cap ? 'month/day' : this.windowKey(pool, now),
        n,
        left,
      );
    const ledger = this.read();
    const w = `${pool}|${this.windowKey(pool, now)}`;
    const d = `${pool}|${now.toISOString().slice(0, 10)}`;
    ledger.windows[w] = (ledger.windows[w] ?? 0) + n;
    ledger.days[d] = (ledger.days[d] ?? 0) + n;
    this.write(ledger);
  }

  /** Give back calls that were reserved but not made (for example after a failed batch). */
  release(pool: string, n: number, now: Date = new Date()): void {
    const ledger = this.read();
    const w = `${pool}|${this.windowKey(pool, now)}`;
    const d = `${pool}|${now.toISOString().slice(0, 10)}`;
    ledger.windows[w] = Math.max(0, (ledger.windows[w] ?? 0) - n);
    ledger.days[d] = Math.max(0, (ledger.days[d] ?? 0) - n);
    this.write(ledger);
  }

  used(pool: string, now: Date = new Date()): number {
    return this.read().windows[`${pool}|${this.windowKey(pool, now)}`] ?? 0;
  }
}

/** Ledger location inside a private store folder. */
export function ledgerPath(store: string): string {
  return path.join(store, 'budget', 'ledger.json');
}
