/**
 * Tests for the pgvector plan check arithmetic (Plan 35 WP-33).
 *
 * Contents: plan parsing, recall, underfill counts.
 * Used by: vitest.
 */
import { describe, expect, it } from 'vitest';
import { planUsesHnsw, recallAtK, summarizePlanCheck, type PhoneProbe } from './vector-plan';

describe('planUsesHnsw', () => {
  it('detects an index scan on the embedding index', () => {
    expect(
      planUsesHnsw([
        'Limit  (cost=1..2 rows=8)',
        '  ->  Index Scan using chunks_embedding_idx on chunks c  (cost=..)',
      ]),
    ).toBe(true);
  });

  it('is false for a sequential or other index scan', () => {
    expect(planUsesHnsw(['Seq Scan on chunks c', 'Sort Key: (c.embedding <=> ...)'])).toBe(false);
    expect(planUsesHnsw(['Index Scan using chunks_phone_idx on chunks c'])).toBe(false);
  });
});

describe('recallAtK', () => {
  it('counts the share of exact results found', () => {
    expect(recallAtK(['a', 'b', 'x'], ['a', 'b', 'c', 'd'])).toBe(0.5);
    expect(recallAtK([], ['a'])).toBe(0);
  });
  it('is null with no exact results', () => {
    expect(recallAtK(['a'], [])).toBeNull();
  });
});

describe('summarizePlanCheck', () => {
  const probe = (over: Partial<PhoneProbe>): PhoneProbe => ({
    phoneId: 'p',
    activeChunks: 100,
    defaultIds: ['a', 'b'],
    iterativeIds: ['a', 'b'],
    exactIds: ['a', 'b'],
    defaultUsesHnsw: true,
    ...over,
  });

  it('counts underfilled phones against min(k, chunks)', () => {
    const s = summarizePlanCheck(
      [
        probe({ activeChunks: 100, defaultIds: ['a'], iterativeIds: ['a', 'b'] }),
        probe({ activeChunks: 1, defaultIds: ['a'], exactIds: ['a'], iterativeIds: ['a'] }),
      ],
      2,
    );
    expect(s.defaultUnderfilled).toBe(1);
    expect(s.iterativeUnderfilled).toBe(0);
  });

  it('reports no iterative result when it was not tried', () => {
    const s = summarizePlanCheck([probe({ iterativeIds: null })], 2);
    expect(s.iterativeUnderfilled).toBeNull();
    expect(s.iterativeMeanRecall).toBeNull();
    expect(s.defaultMeanRecall).toBe(1);
  });
});
