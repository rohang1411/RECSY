/**
 * Tests for candidate pooling.
 *
 * Contents: union and ranks across systems, depth limit, de-duplication by content, random extras and their
 * exclusion rule, stats, unique contribution.
 *
 * Notes: fake systems and samplers with invented chunks; no database.
 *
 * Used by: `pnpm vitest run src/services/eval/gold`.
 */
import { describe, expect, it } from 'vitest';

import {
  buildPool,
  chunkKey,
  poolStats,
  uniqueContribution,
  type PoolChunk,
  type PoolSystem,
  type RandomChunkSampler,
} from './pooling';

const c = (id: string, text = `text ${id}`, hash: string | null = `h${id}`): PoolChunk => ({
  chunkId: `row-${id}`,
  sourceId: `s${id[0]}`,
  text,
  contentHash: hash,
});
const sys = (name: string, ids: string[]): PoolSystem => ({
  name,
  search: async (_q, _p, k) => ids.slice(0, k + 5).map((i) => c(i)),
});
const sampler = (ids: string[]): RandomChunkSampler & { seen: ReadonlySet<string>[] } => {
  const s = {
    seen: [] as ReadonlySet<string>[],
    async sample(_p: string, n: number, ex: ReadonlySet<string>) {
      s.seen.push(ex);
      return ids.slice(0, n).map((i) => c(i));
    },
  };
  return s;
};
const input = { queryId: 'q1', query: 'x', phoneId: 'p', phoneSlug: 'phone-a' };

describe('chunkKey', () => {
  it('uses the stored content hash and survives a changed row id', () => {
    expect(chunkKey({ sourceId: 's', text: 'a', contentHash: 'abc' })).toBe('s:abc');
    const a = c('a1');
    const reingested: PoolChunk = { ...a, chunkId: 'other-row' };
    expect(chunkKey(reingested)).toBe(chunkKey(a));
  });
  it('falls back to a text hash for old rows', () => {
    const a = chunkKey({ sourceId: 's', text: 'same', contentHash: null });
    expect(a).toBe(chunkKey({ sourceId: 's', text: 'same', contentHash: undefined }));
    expect(a).not.toBe(chunkKey({ sourceId: 's', text: 'other', contentHash: null }));
  });
});

describe('buildPool', () => {
  it('unions systems, records each rank, and respects the depth', async () => {
    const pool = await buildPool({
      ...input,
      systems: [sys('vector', ['a1', 'a2', 'a3']), sys('fts', ['a2', 'b1'])],
      sampler: sampler([]),
      topK: 2,
      randomExtra: 0,
    });
    const byText = Object.fromEntries(pool.map((e) => [e.text, e.ranks]));
    expect(byText['text a1']).toEqual({ vector: 1 });
    expect(byText['text a2']).toEqual({ vector: 2, fts: 1 });
    expect(byText['text b1']).toEqual({ fts: 2 });
    expect(byText['text a3']).toBeUndefined();
    expect(pool.every((e) => e.origin === 'retrieved')).toBe(true);
  });
  it('merges rows with the same content key and keeps the best rank', async () => {
    const dup: PoolSystem = {
      name: 'v',
      search: async () => [c('a1'), { ...c('a1'), chunkId: 'row-dup' }],
    };
    const pool = await buildPool({
      ...input,
      systems: [dup],
      sampler: sampler([]),
      randomExtra: 0,
    });
    expect(pool).toHaveLength(1);
    expect(pool[0]!.ranks).toEqual({ v: 1 });
  });
  it('adds random extras that are not already pooled and tells the sampler what to exclude', async () => {
    const s = sampler(['z1', 'a1', 'z2']);
    const pool = await buildPool({
      ...input,
      systems: [sys('v', ['a1'])],
      sampler: s,
      randomExtra: 3,
    });
    expect(pool.filter((e) => e.origin === 'random').map((e) => e.text)).toEqual([
      'text z1',
      'text z2',
    ]);
    expect(s.seen[0]!.has(chunkKey(c('a1')))).toBe(true);
    expect(pool.find((e) => e.origin === 'random')!.ranks).toEqual({});
  });
});

describe('poolStats and uniqueContribution', () => {
  it('counts unique finds per system and their share of relevant entries', async () => {
    const pool = await buildPool({
      ...input,
      systems: [sys('vector', ['a1', 'a2']), sys('fts', ['a2', 'b1'])],
      sampler: sampler(['z1']),
      randomExtra: 1,
    });
    expect(poolStats(pool)).toMatchObject({
      entries: 4,
      retrieved: 3,
      random: 1,
      uniqueBySystem: { vector: 1, fts: 1 },
    });
    const grades = new Map([
      ['q1|sa:ha1', 3],
      ['q1|sa:ha2', 3],
      ['q1|sb:hb1', 2],
      ['q1|sz:hz1', 0],
    ]);
    const u = uniqueContribution(pool, grades);
    expect(u.vector).toEqual({ unique: 1, share: 1 / 3 });
    expect(u.fts).toEqual({ unique: 1, share: 1 / 3 });
  });
  it('reports a null share when nothing is relevant', async () => {
    const pool = await buildPool({
      ...input,
      systems: [sys('v', ['a1'])],
      sampler: sampler([]),
      randomExtra: 0,
    });
    expect(uniqueContribution(pool, new Map()).v).toEqual({ unique: 0, share: null });
  });
});
