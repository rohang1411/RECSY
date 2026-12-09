/**
 * Tests for gold dataset assembly.
 *
 * Contents: label resolution order (human, agreement, consensus), single judge, summaries, JSONL output.
 *
 * Notes: invented ledger records.
 *
 * Used by: `pnpm vitest run src/services/eval/gold`.
 */
import { describe, expect, it } from 'vitest';

import { labelSummary, resolveFinalLabels, toQrelsJsonl } from './dataset';
import type { LedgerRecord } from './judge';

const rec = (judge: string, queryId: string, order: string[], grades: number[]): LedgerRecord => ({
  judge,
  model: 'm',
  promptHash: 'h',
  queryId,
  order,
  grades,
  at: '',
});

describe('resolveFinalLabels', () => {
  const ledgers = [
    rec('groq', 'q1', ['a', 'b', 'c'], [3, 1, 0]),
    rec('nim', 'q1', ['c', 'b', 'a'], [0, 2, 3]), // different order: a=3, b=2, c=0
  ];
  it('matches grades by chunk key, not by position, and labels where each came from', () => {
    const r = resolveFinalLabels(ledgers);
    expect(r).toEqual([
      { queryId: 'q1', key: 'a', grade: 3, source: 'judges-agree' },
      { queryId: 'q1', key: 'b', grade: 1, source: 'judges-consensus' }, // mean 1.5 rounds down
      { queryId: 'q1', key: 'c', grade: 0, source: 'judges-agree' },
    ]);
  });
  it('lets a human grade override the judges', () => {
    const r = resolveFinalLabels(ledgers, [{ queryId: 'q1', key: 'b', grade: 3 }]);
    expect(r.find((x) => x.key === 'b')).toEqual({
      queryId: 'q1',
      key: 'b',
      grade: 3,
      source: 'human',
    });
  });
  it('marks items with one judge, and does not invent grades for unjudged chunks', () => {
    const r = resolveFinalLabels(
      [rec('groq', 'q2', ['x'], [2])],
      [{ queryId: 'q2', key: 'never-judged', grade: 3 }],
    );
    expect(r).toEqual([{ queryId: 'q2', key: 'x', grade: 2, source: 'single-judge' }]);
  });
});

describe('labelSummary and output', () => {
  const qrels = resolveFinalLabels([
    rec('groq', 'q1', ['a', 'b'], [3, 0]),
    rec('groq', 'q2', ['c'], [1]),
  ]);
  it('counts grades, sources and queries with nothing relevant', () => {
    expect(labelSummary(qrels)).toEqual({
      total: 3,
      byGrade: { '0': 1, '1': 1, '3': 1 },
      bySource: { 'single-judge': 3 },
      queries: 2,
      queriesWithoutRelevant: 1,
    });
  });
  it('writes one JSON object per line', () => {
    const lines = toQrelsJsonl(qrels).trim().split('\n');
    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[0]!)).toMatchObject({ queryId: 'q1' });
    expect(toQrelsJsonl([])).toBe('');
  });
});
