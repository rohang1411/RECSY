/**
 * Rate limits and platform gates for the remote MCP endpoint (Plan 35 WP-41).
 *
 * Contents: `consumeMcpRequestLimit` (per key per minute), `consumeMcpModelBudget` (per key per day, for the tools
 * that call a model) and `MCP_REQUESTS_PER_MINUTE`.
 *
 * Notes: the counters live in the same Postgres rate-limit table as the web routes and, like them, fail open when
 * that table cannot be reached. Model tools also honour the platform kill switch and capacity shedding. An MCP key
 * has no user account behind it, so nothing is written to the per-user quota ledger.
 *
 * Used by: `src/app/api/mcp/route.ts`.
 */
import { env } from '@/env';
import { RateLimitError } from '@/lib/errors';
import type { AppQueryDb } from '@/services/db/client';
import { logger } from '@/services/logger';
import { assertPlatformAcceptsRequest, getPlatformState } from '@/services/metering/platform';
import { PostgresRateLimitStore, type RateLimitStore } from '@/services/rate-limit/store';

export const MCP_REQUESTS_PER_MINUTE = 60;

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const log = logger.child({ component: 'mcp-limits' });

async function consume(
  store: RateLimitStore,
  key: string,
  windowMs: number,
  max: number,
  nowMs: number,
): Promise<void> {
  try {
    const [outcome] = await store.consume([{ key, windowMs, max, subject: 'device' }], nowMs);
    if (outcome?.limited) {
      const windowStart = Math.floor(nowMs / windowMs) * windowMs;
      throw new RateLimitError({
        windowStart: new Date(windowStart).toISOString(),
        retryAfter: Math.ceil((windowStart + windowMs - nowMs) / 1000),
      });
    }
  } catch (err) {
    if (err instanceof RateLimitError) throw err;
    log.warn({ err }, 'mcp rate limit store error');
  }
}

export async function consumeMcpRequestLimit(
  db: AppQueryDb,
  keyId: string,
  store: RateLimitStore = new PostgresRateLimitStore(db),
  nowMs = Date.now(),
): Promise<void> {
  await consume(store, `mcp:v1:${keyId}`, MINUTE_MS, MCP_REQUESTS_PER_MINUTE, nowMs);
}

export async function consumeMcpModelBudget(
  db: AppQueryDb,
  keyId: string,
  store: RateLimitStore = new PostgresRateLimitStore(db),
  nowMs = Date.now(),
): Promise<void> {
  assertPlatformAcceptsRequest(await getPlatformState(db), { userId: null });
  await consume(store, `mcp-model:v1:${keyId}`, DAY_MS, env.MCP_LLM_CALLS_PER_DAY, nowMs);
}
