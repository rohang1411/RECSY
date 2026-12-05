import { describe, expect, it } from 'vitest';

import type { chunks } from '@/services/db/schema';

import { chunkContentHash, chunkContentHashes, CHUNK_HASH_VERSION } from './hashing';
import { EMBEDDING_REUSE, planChunkSync } from './writer';

type Row = typeof chunks.$inferInsert;

const SRC = '11111111-1111-4111-8111-111111111111';
const PHONE = '22222222-2222-4222-8222-222222222222';
const OTHER_PHONE = '33333333-3333-4333-8333-333333333333';

function row(excerpt: string, extra: Partial<Row> = {}): Row {
  return {
    sourceId: SRC,
    phoneId: PHONE,
    chunkIndex: 0,
    text: `[preamble]\n${excerpt}`,
    rawExcerpt: excerpt,
    tokens: 10,
    embedding: [0.1, 0.2],
    embeddingModel: 'm',
    ...extra,
  };
}

/** Existing rows as the database would hold them after a first write of `rows`. */
function stored(rows: readonly Row[]) {
  const hashes = chunkContentHashes(
    SRC,
    rows.map((r) => ({ phoneId: r.phoneId, rawExcerpt: r.rawExcerpt ?? r.text })),
  );
  return rows.map((_, i) => ({
    id: `chunk-${i}`,
    contentHash: hashes[i]!,
    status: 'active' as const,
  }));
}

describe('chunk content hash', () => {
  it('is deterministic and ignores the contextual preamble', () => {
    const a = chunkContentHash({ sourceId: SRC, phoneId: PHONE, rawExcerpt: 'battery lasts' });
    const b = chunkContentHash({ sourceId: SRC, phoneId: PHONE, rawExcerpt: 'battery lasts' });
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(CHUNK_HASH_VERSION).toBe('v1');
  });

  it('differs by source, phone and excerpt', () => {
    const base = { sourceId: SRC, phoneId: PHONE, rawExcerpt: 'x' };
    const h = chunkContentHash(base);
    expect(chunkContentHash({ ...base, sourceId: OTHER_PHONE })).not.toBe(h);
    expect(chunkContentHash({ ...base, phoneId: OTHER_PHONE })).not.toBe(h);
    expect(chunkContentHash({ ...base, rawExcerpt: 'y' })).not.toBe(h);
  });

  it('numbers repeated identical excerpts so they do not collide', () => {
    const [a, b, c] = chunkContentHashes(SRC, [
      { phoneId: PHONE, rawExcerpt: 'same' },
      { phoneId: PHONE, rawExcerpt: 'same' },
      { phoneId: OTHER_PHONE, rawExcerpt: 'same' },
    ]);
    expect(new Set([a, b, c]).size).toBe(3);
  });

  it('matches a known value, which the SQL backfill in migration 0021 must also produce', () => {
    // sha256 of "<src>|<phone>|v1|0|hello", computed with: printf '%s' ... | sha256sum
    expect(chunkContentHash({ sourceId: SRC, phoneId: PHONE, rawExcerpt: 'hello' })).toBe(
      '87d12e7751d7d381bc11455535b81b96ccb977bc2a7e82f44dbddd239741bb62',
    );
  });
});

describe('planChunkSync', () => {
  it('re-ingesting unchanged content inserts, updates in place and retires nothing new', () => {
    const rows = [row('one', { chunkIndex: 0 }), row('two', { chunkIndex: 1 })];
    const existing = stored(rows);
    const plan = planChunkSync(SRC, existing, rows);
    expect(plan.insert).toHaveLength(0);
    expect(plan.retire).toHaveLength(0);
    expect(plan.update.map((u) => u.id)).toEqual(['chunk-0', 'chunk-1']);
  });

  it('keeps IDs when chunks only move position or the preamble changes', () => {
    const before = [row('one', { chunkIndex: 0 }), row('two', { chunkIndex: 1 })];
    const existing = stored(before);
    const after = [
      row('two', { chunkIndex: 0, text: '[new preamble]\ntwo' }),
      row('one', { chunkIndex: 1, text: '[new preamble]\none' }),
    ];
    const plan = planChunkSync(SRC, existing, after);
    expect(plan.insert).toHaveLength(0);
    expect(plan.retire).toHaveLength(0);
    expect(plan.update.map((u) => u.id)).toEqual(['chunk-1', 'chunk-0']);
  });

  it('retires only the chunk that changed and inserts its replacement', () => {
    const before = [row('one'), row('two'), row('three')];
    const existing = stored(before);
    const after = [row('one'), row('two CHANGED'), row('three')];
    const plan = planChunkSync(SRC, existing, after);
    expect(plan.retire).toEqual(['chunk-1']);
    expect(plan.insert).toHaveLength(1);
    expect(plan.insert[0]).toMatchObject({ rawExcerpt: 'two CHANGED', status: 'active' });
    expect(plan.insert[0]!.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(plan.update.map((u) => u.id)).toEqual(['chunk-0', 'chunk-2']);
  });

  it('reactivates a retired row when the same excerpt comes back, with the same ID', () => {
    const rows = [row('one')];
    const existing = [{ ...stored(rows)[0]!, status: 'retired' as const }];
    const plan = planChunkSync(SRC, existing, rows);
    expect(plan.insert).toHaveLength(0);
    expect(plan.update.map((u) => u.id)).toEqual(['chunk-0']);
    expect(plan.retire).toHaveLength(0);
  });

  it('retires legacy active rows that have no hash', () => {
    const plan = planChunkSync(
      SRC,
      [{ id: 'legacy', contentHash: null, status: 'active' }],
      [row('one')],
    );
    expect(plan.retire).toEqual(['legacy']);
    expect(plan.insert).toHaveLength(1);
  });

  it('keeps one copy per phone for comparison excerpts', () => {
    const rows = [row('shared'), row('shared', { phoneId: OTHER_PHONE })];
    const plan = planChunkSync(SRC, [], rows);
    expect(plan.insert).toHaveLength(2);
    expect(new Set(plan.insert.map((r) => r.contentHash)).size).toBe(2);
  });

  it('refuses to store a chunk with no vector and no stored row to reuse', () => {
    expect(() => planChunkSync(SRC, [], [row('new', { embedding: EMBEDDING_REUSE })])).toThrow(
      /no embedding/,
    );
  });

  it('allows reuse when the stored row exists', () => {
    const rows = [row('one', { embedding: EMBEDDING_REUSE })];
    const existing = stored([row('one')]);
    const plan = planChunkSync(SRC, existing, rows);
    expect(plan.update).toHaveLength(1);
    expect(plan.insert).toHaveLength(0);
  });
});
