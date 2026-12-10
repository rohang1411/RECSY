/**
 * Tests for the scorecard evidence caps (Plan 35 WP-27).
 *
 * Contents: sponsored limit, per-creator preference, backfill when evidence is thin, order preservation.
 * Used by: vitest.
 */
import { describe, expect, it } from 'vitest';
import type { RetrievedChunk } from '../retrieval/types';
import { capEvidence, creatorKey } from './evidence-caps';

function chunk(
  id: string,
  channel: string | null,
  metadata: Record<string, unknown> = {},
  url = `https://example.test/${id}`,
): RetrievedChunk {
  return {
    chunkId: id,
    sourceId: `s-${id}`,
    text: `text ${id}`,
    score: 1,
    source: {
      id: `s-${id}`,
      url,
      title: id,
      type: 'youtube',
      author: null,
      channel,
      publishedAt: null,
    },
    metadata,
  };
}

describe('capEvidence', () => {
  it('limits one creator to its share when other evidence is available', () => {
    const input = [
      ...['a1', 'a2', 'a3', 'a4', 'a5', 'a6'].map((id) => chunk(id, 'Alpha')),
      ...['b1', 'b2', 'b3', 'b4'].map((id) => chunk(id, 'Beta')),
    ];
    const { chunks, droppedByCreator } = capEvidence(input, 8);
    const alpha = chunks.filter((c) => c.source.channel === 'Alpha');
    expect(alpha.length).toBe(4); // ceil(8 * 0.4)
    expect(chunks.length).toBe(8);
    expect(droppedByCreator).toBe(2);
  });

  it('keeps relevance order', () => {
    const input = [chunk('a1', 'A'), chunk('b1', 'B'), chunk('a2', 'A'), chunk('c1', 'C')];
    expect(capEvidence(input, 8).chunks.map((c) => c.chunkId)).toEqual(['a1', 'b1', 'a2', 'c1']);
  });

  it('backfills capped-out chunks when evidence would otherwise be thin', () => {
    const input = ['a1', 'a2', 'a3', 'a4', 'a5'].map((id) => chunk(id, 'Alpha'));
    const { chunks, droppedByCreator } = capEvidence(input, 8);
    expect(chunks.map((c) => c.chunkId)).toEqual(['a1', 'a2', 'a3', 'a4', 'a5']);
    expect(droppedByCreator).toBe(0);
  });

  it('never keeps more than one sponsored chunk, even to fill the list', () => {
    const input = [
      chunk('s1', 'Paid1', { sponsored: true }),
      chunk('s2', 'Paid2', { sponsored: true }),
      chunk('s3', 'Paid3', { sponsored: true }),
      chunk('o1', 'Open'),
    ];
    const { chunks, droppedSponsored } = capEvidence(input, 8);
    expect(chunks.filter((c) => c.metadata?.sponsored === true).length).toBe(1);
    expect(chunks.map((c) => c.chunkId)).toEqual(['s1', 'o1']);
    expect(droppedSponsored).toBe(2);
  });

  it('treats affiliate-only chunks as ordinary evidence', () => {
    const input = [chunk('f1', 'A', { affiliate: true }), chunk('f2', 'B', { affiliate: true })];
    expect(capEvidence(input, 8).chunks.length).toBe(2);
  });
});

describe('creatorKey', () => {
  it('falls back to the web host and ignores www', () => {
    expect(creatorKey(chunk('x', null, {}, 'https://www.site.test/a'))).toBe('host:site.test');
    expect(creatorKey(chunk('y', null, {}, 'https://site.test/b'))).toBe('host:site.test');
  });
});
