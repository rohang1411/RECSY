/**
 * Correctness checks for RRF fusion and MMR reranking on synthetic candidates.
 * Wall-clock thresholds are deliberately not asserted: they are machine-dependent and say nothing about production.
 */
import { describe, expect, it } from 'vitest';

import { reciprocalRankFusion } from './rrf';
import { mmrRerank } from './mmr';
import type { RetrievedChunk } from './types';

function createMockChunk(id: string, similarity: number): RetrievedChunk {
  return {
    chunkId: id,
    sourceId: `source-${id}`,
    text: `Sample chunk text describing smartphone battery and display characteristics for chunk ${id}.`,
    source: {
      id: `source-${id}`,
      title: 'Review Article',
      type: 'article',
      url: `https://example.com/${id}`,
      author: null,
      channel: null,
      publishedAt: null,
    },
    score: similarity,
    embedding: [similarity, 0.5, 0.2],
  };
}

describe('RRF fusion and MMR reranking', () => {
  it('fuses 30 vector and 30 keyword candidates into 60 distinct chunks', () => {
    // Generate 30 vector candidates and 30 FTS candidates (60 total candidates)
    const vectorCandidates: RetrievedChunk[] = Array.from({ length: 30 }, (_, i) =>
      createMockChunk(`vec-${i}`, 0.95 - i * 0.01),
    );
    const ftsCandidates: RetrievedChunk[] = Array.from({ length: 30 }, (_, i) =>
      createMockChunk(`fts-${i}`, 0.9 - i * 0.01),
    );

    const fused = reciprocalRankFusion(
      [
        { retriever: 'vector', chunks: vectorCandidates },
        { retriever: 'fts', chunks: ftsCandidates },
      ],
      { k: 60 },
    );

    expect(vectorCandidates.length).toBe(30);
    expect(ftsCandidates.length).toBe(30);
    expect(fused.length).toBe(60);
  });

  it('selects k chunks via MMR', () => {
    const fusedCandidates: RetrievedChunk[] = Array.from({ length: 24 }, (_, i) =>
      createMockChunk(`fused-${i}`, 0.9 - i * 0.02),
    );

    const reranked = mmrRerank(fusedCandidates, {
      lambda: 0.6,
      k: 8,
    });

    expect(reranked.length).toBe(8);
  });
});
