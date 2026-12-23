/**
 * Tests for scorecard scheduling.
 *
 * Contents: row mapping and sharding, re-score interval, first-schedule jitter.
 *
 * Notes: fake database. The SQL ordering needs a real database and is not covered here.
 *
 * Used by: `pnpm test:scorecard`.
 */
import { describe, expect, it, vi } from 'vitest';

import type { AppDb } from '@/services/db/client';
import { shardIndex } from '@/services/ingest/scheduler/pick-phones';

import { bootstrapNextScorecardAt, markScorecardComplete, pickScorecardPhones } from './scheduler';

const DAY = 24 * 60 * 60 * 1000;
const at = new Date('2026-06-01T00:00:00Z');

function fakeDb(selected: unknown[]) {
  const writes: Record<string, unknown>[] = [];
  const rows = {
    where: () => Object.assign(Promise.resolve(selected), { limit: async () => selected }),
  };
  const db = {
    select: () => ({ from: () => rows }),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        writes.push(values);
        return { where: async () => undefined };
      },
    }),
  };
  return { db: db as unknown as AppDb, writes };
}

describe('pickScorecardPhones', () => {
  const row = (id: string) => ({
    id,
    slug: id,
    brand: 'Acme',
    model: id,
    last_scorecard_at: null,
    last_ingest_at: null,
    active_chunk_count: '12',
    current_aspect_count: '3',
  });

  it('turns counts into numbers and keeps only this shard, up to the limit', async () => {
    const all = ['a', 'b', 'c', 'd', 'e', 'f'].map(row);
    const db = { execute: vi.fn().mockResolvedValue(all) } as unknown as AppDb;
    const [first] = await pickScorecardPhones(db, { limit: 1 });
    expect(first).toMatchObject({ id: 'a', activeChunkCount: 12, currentAspectCount: 3 });

    const shard = await pickScorecardPhones(db, { shard: 1, totalShards: 2 });
    expect(shard.map((p) => p.id)).toEqual(
      all.filter((r) => shardIndex(r.id, 2) === 1).map((r) => r.id),
    );
  });
});

describe('markScorecardComplete', () => {
  it.each([
    ['recently ingested', new Date(at.getTime() - 2 * DAY), 3],
    ['not ingested for weeks', new Date(at.getTime() - 30 * DAY), 7],
    ['never ingested', null, 7],
  ])('re-scores a phone %s after the right interval', async (_label, lastIngestAt, days) => {
    const { db, writes } = fakeDb([{ lastIngestAt }]);
    await markScorecardComplete(db, { phoneId: 'p', at });
    expect(writes[0]!.nextScorecardAt).toEqual(new Date(at.getTime() + days * DAY));
  });

  it('writes nothing for an unknown phone', async () => {
    const { db, writes } = fakeDb([]);
    await markScorecardComplete(db, { phoneId: 'missing', at });
    expect(writes).toHaveLength(0);
  });
});

describe('bootstrapNextScorecardAt', () => {
  it('spreads the first run over three days', async () => {
    const { db, writes } = fakeDb([{ id: 'a' }, { id: 'b' }]);
    const random = vi.fn().mockReturnValueOnce(0).mockReturnValueOnce(1);
    await expect(bootstrapNextScorecardAt(db, { now: at, random })).resolves.toEqual({
      updated: 2,
    });
    expect(writes.map((w) => w.nextScorecardAt)).toEqual([new Date(at.getTime() + 3 * DAY), at]);
  });
});
