/**
 * Tests for recording an ingest run's next due time and spreading the first schedule.
 *
 * Contents: `markIngested` per tier, `bootstrapNextIngestAt` jitter.
 *
 * Notes: fake database that records what is written.
 *
 * Used by: `pnpm test:ingest`.
 */
import { describe, expect, it, vi } from 'vitest';

import type { Db } from '../writer';

import { bootstrapNextIngestAt, markIngested } from './enqueue';
import { computeNextIngestAt } from './tiers';

function fakeDb(rows: { id: string; launchDate: Date | null }[] = []) {
  const writes: Record<string, unknown>[] = [];
  const db = {
    select: () => ({ from: () => ({ where: async () => rows }) }),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        writes.push(values);
        return { where: vi.fn(async () => undefined) };
      },
    }),
  };
  return { db: db as unknown as Db, writes };
}

const at = new Date('2026-01-01T00:00:00Z');

describe('markIngested', () => {
  it.each(['hot', 'warm', 'cold'] as const)('schedules the next %s run', async (tier) => {
    const { db, writes } = fakeDb();
    await markIngested(db, { phoneId: 'p1', tier, at });
    expect(writes[0]).toMatchObject({
      lastIngestAt: at,
      nextIngestAt: computeNextIngestAt(tier, at),
    });
  });
});

describe('bootstrapNextIngestAt', () => {
  it('spreads unscheduled phones between now and one interval ahead', async () => {
    const rows = [
      { id: 'a', launchDate: null },
      { id: 'b', launchDate: null },
    ];
    const { db, writes } = fakeDb(rows);
    const random = vi.fn().mockReturnValueOnce(0).mockReturnValueOnce(1);
    await expect(bootstrapNextIngestAt(db, { now: at, random })).resolves.toEqual({ updated: 2 });
    expect(writes[0]!.nextIngestAt).toEqual(computeNextIngestAt('cold', at));
    expect(writes[1]!.nextIngestAt).toEqual(at);
  });

  it('writes nothing when every phone is scheduled', async () => {
    const { db, writes } = fakeDb();
    await expect(bootstrapNextIngestAt(db)).resolves.toEqual({ updated: 0 });
    expect(writes).toHaveLength(0);
  });
});
