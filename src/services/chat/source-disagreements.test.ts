/**
 * Tests for the "Sources disagree" note: when it appears and, as important, when it must not.
 *
 * Contents: `findSourceDisagreements` over small hand-written chunks.
 *
 * Notes: pure; no database or model.
 *
 * Used by: `pnpm vitest run src/services/chat`.
 */
import { describe, expect, it } from 'vitest';

import type { RetrievedChunk } from '../retrieval/types';

import { findSourceDisagreements } from './source-disagreements';

function chunk(source: string, text: string): RetrievedChunk {
  return {
    chunkId: `chunk-${source}-${text.length}`,
    sourceId: source,
    text,
    score: 1,
    source: {
      id: source,
      url: `https://example.com/${source}`,
      title: `Source ${source}`,
      type: 'article',
      author: null,
      channel: null,
      publishedAt: null,
    },
  };
}

const answer = 'It has a 5000 mAh battery.';

describe('findSourceDisagreements', () => {
  it('reports two sources that give different figures for what the answer states', () => {
    const out = findSourceDisagreements(
      answer,
      [chunk('a', 'The 5000 mAh battery lasts well.'), chunk('b', 'Inside is a 4500 mAh cell.')],
      'Phone 9',
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.label).toBe('Battery capacity');
    expect(out[0]!.values.map((v) => [v.value, v.sourceTitle])).toEqual([
      ['4500 mAh', 'Source b'],
      ['5000 mAh', 'Source a'],
    ]);
  });

  it.each([
    ['the figures are within tolerance', 'Inside is a 4900 mAh cell.'],
    ['the other figure is for another variant', 'The Phone 9 Pro has a 4500 mAh cell.'],
    ['the other figure is a comparison', 'Last year the cell was 4500 mAh.'],
    ['the source gives two values', 'It is 4500 mAh in Europe and 5000 mAh elsewhere.'],
  ])('stays quiet when %s', (_case, text) => {
    const chunks = [chunk('a', 'The 5000 mAh battery lasts well.'), chunk('b', text)];
    expect(findSourceDisagreements(answer, chunks, 'Phone 9')).toEqual([]);
  });

  it('stays quiet about figures the answer does not mention', () => {
    const chunks = [chunk('a', 'The 5000 mAh battery.'), chunk('b', 'The 4500 mAh battery.')];
    expect(findSourceDisagreements('The camera is good.', chunks, 'Phone 9')).toEqual([]);
  });

  it('does not count one source against itself', () => {
    const chunks = [chunk('a', 'The 5000 mAh battery.'), chunk('a', 'A 4500 mAh battery, sadly.')];
    expect(findSourceDisagreements(answer, chunks, 'Phone 9')).toEqual([]);
  });
});
