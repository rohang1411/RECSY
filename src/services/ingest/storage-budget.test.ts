/**
 * Tests for the database size budget that guards ingestion.
 *
 * Pure — a fake database.
 */
import { describe, expect, it } from 'vitest';

import { checkStorageBudget } from './storage-budget';

const dbOfSize = (mb: number | null) => ({
  execute: (async () =>
    mb === null ? [] : [{ bytes: String(mb * 1024 * 1024) }]) as unknown as Parameters<
    typeof checkStorageBudget
  >[0]['execute'],
});

describe('checkStorageBudget', () => {
  it('allows writing below the budget and stops at it', async () => {
    expect((await checkStorageBudget(dbOfSize(439), 440)).withinBudget).toBe(true);
    const full = await checkStorageBudget(dbOfSize(440), 440);
    expect(full.withinBudget).toBe(false);
    expect(full.message).toContain('DB_SIZE_BUDGET_MB');
  });

  it('stops when the size cannot be read', async () => {
    expect((await checkStorageBudget(dbOfSize(null), 440)).withinBudget).toBe(false);
  });
});
