/**
 * Per-key limits of the remote MCP server (Plan 35 WP-41), with a fake counter store.
 *
 * Used by: `pnpm test`.
 */
import { describe, expect, it, vi } from 'vitest';

import { env } from '@/env';
import type { AppQueryDb } from '@/services/db/client';
import type * as Platform from '@/services/metering/platform';
import type { RateLimitCheck, RateLimitStore } from '@/services/rate-limit/store';

const platform = vi.hoisted(() => ({
  killSwitch: { enabled: false, message: '' },
  capacity: 'ok',
}));
vi.mock('@/services/metering/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof Platform>()),
  getPlatformState: async () => platform,
}));

import { consumeMcpModelBudget, consumeMcpRequestLimit, MCP_REQUESTS_PER_MINUTE } from './limits';

const db = {} as AppQueryDb;

function countingStore(): { store: RateLimitStore; seen: RateLimitCheck[] } {
  const counts = new Map<string, number>();
  const seen: RateLimitCheck[] = [];
  const store: RateLimitStore = {
    name: 'postgres',
    async consume(checks) {
      return checks.map((check) => {
        seen.push(check);
        const count = (counts.get(check.key) ?? 0) + 1;
        counts.set(check.key, count);
        return { key: check.key, count, limited: count > check.max };
      });
    },
  };
  return { store, seen };
}

describe('MCP limits', () => {
  it('limits requests per key per minute', async () => {
    const { store } = countingStore();
    for (let i = 0; i < MCP_REQUESTS_PER_MINUTE; i += 1) {
      await consumeMcpRequestLimit(db, 'a', store, 0);
    }
    await expect(consumeMcpRequestLimit(db, 'a', store, 0)).rejects.toThrow();
    await expect(consumeMcpRequestLimit(db, 'b', store, 0)).resolves.toBeUndefined();
  });

  it('counts model calls in a daily window against the configured budget', async () => {
    const { store, seen } = countingStore();
    await consumeMcpModelBudget(db, 'a', store, 0);
    expect(seen[0]).toMatchObject({ windowMs: 86_400_000, max: env.MCP_LLM_CALLS_PER_DAY });
    expect(seen[0]!.key).not.toContain('mcp:v1:');
  });

  it('stops model calls when the platform is paused', async () => {
    platform.killSwitch.enabled = true;
    const { store, seen } = countingStore();
    await expect(consumeMcpModelBudget(db, 'a', store, 0)).rejects.toThrow();
    expect(seen).toHaveLength(0);
    platform.killSwitch.enabled = false;
  });

  it('lets requests through when the counter table cannot be reached', async () => {
    const store: RateLimitStore = {
      name: 'postgres',
      consume: async () => {
        throw new Error('down');
      },
    };
    await expect(consumeMcpRequestLimit(db, 'a', store, 0)).resolves.toBeUndefined();
  });
});
