/**
 * Tests for retrieval scoring and the paired regression test.
 *
 * Contents: hand-worked nDCG, recall, MRR and judged@k cases, undefined-metric handling, bootstrap and paired
 * difference behavior.
 *
 * Notes: Plan 35 WP-11. Every expected number below is worked out on paper in the comment above its case.
 *
 * Used by: Vitest.
 */
import { describe, expect, it } from 'vitest';

import { aggregate, pairedDifference, regressed, scoreUnit, type UnitScore } from './score';

const g = (o: Record<string, number>) => new Map(Object.entries(o));

describe('scoreUnit', () => {
  it('computes nDCG with exponential gain', () => {
    // Grades: a=3, b=1, c=0. Ranked [b, a]: DCG@2 = (2^1-1)/log2(2) + (2^3-1)/log2(3) = 1 + 7/1.58496 = 5.41648.
    // Ideal [a, b]: 7/1 + 1/1.58496 = 7.63093. nDCG = 5.41648 / 7.63093 = 0.70982.
    const s = scoreUnit('u', ['b', 'a'], g({ a: 3, b: 1, c: 0 }), [2]);
    expect(s.values['ndcg@2']).toBeCloseTo(0.70982, 4);
  });

  it('gives nDCG 1 for the ideal order', () => {
    expect(scoreUnit('u', ['a', 'b'], g({ a: 3, b: 2 }), [2]).values['ndcg@2']).toBeCloseTo(1, 10);
  });

  it('counts recall over relevant (grade >= 2) chunks only', () => {
    // Relevant: a (3) and c (2). b (1) is not relevant. Top 2 = [a, b] holds 1 of 2 -> 0.5.
    expect(scoreUnit('u', ['a', 'b', 'c'], g({ a: 3, b: 1, c: 2 }), [2]).values['recall@2']).toBe(
      0.5,
    );
  });

  it('takes MRR from the first relevant rank and gives 0 when none is retrieved', () => {
    expect(scoreUnit('u', ['x', 'b', 'a'], g({ a: 3, b: 2 }), [3]).values.mrr).toBe(0.5);
    expect(scoreUnit('u', ['x', 'y'], g({ a: 3 }), [3]).values.mrr).toBe(0);
  });

  it('treats unlabelled chunks as not relevant but reports judged@k', () => {
    // Top 4 = [a, x, y, z]; only a is labelled -> 1/4.
    const s = scoreUnit('u', ['a', 'x', 'y', 'z'], g({ a: 3 }), [4]);
    expect(s.values['judged@4']).toBe(0.25);
    expect(s.values['recall@4']).toBe(1);
  });

  it('leaves recall, nDCG and MRR undefined when nothing is relevant', () => {
    const s = scoreUnit('u', ['a'], g({ a: 0, b: 1 }), [5]);
    expect(s.values['recall@5']).toBeNull();
    expect(s.values.mrr).toBeNull();
    // nDCG is defined while any chunk has grade 1 (gain 1), and undefined only when every grade is 0.
    expect(s.values['ndcg@5']).toBe(0);
    expect(scoreUnit('u', ['a'], g({ a: 0, b: 0 }), [5]).values['ndcg@5']).toBeNull();
  });

  it('flags an empty result', () => {
    expect(scoreUnit('u', [], g({ a: 3 }), [5]).values['non-empty']).toBe(0);
  });
});

describe('aggregate', () => {
  const unit = (id: string, v: number | null): UnitScore => ({ unitId: id, values: { m: v } });

  it('skips undefined values and brackets the mean', () => {
    const a = aggregate([
      unit('1', 1),
      unit('2', 0),
      unit('3', null),
      unit('4', 1),
      unit('5', 0),
    ]).m!;
    expect(a.n).toBe(4);
    expect(a.mean).toBe(0.5);
    expect(a.ci95[0]).toBeLessThanOrEqual(0.5);
    expect(a.ci95[1]).toBeGreaterThanOrEqual(0.5);
    expect(a.ci95[0]).toBeGreaterThanOrEqual(0);
    expect(a.ci95[1]).toBeLessThanOrEqual(1);
  });

  it('is repeatable for a fixed seed', () => {
    const us = [1, 0, 1, 1, 0, 0, 1].map((v, i) => unit(String(i), v));
    expect(aggregate(us, { seed: 3 })).toEqual(aggregate(us, { seed: 3 }));
  });

  it('gives a zero-width interval for identical values', () => {
    const a = aggregate([unit('1', 0.4), unit('2', 0.4), unit('3', 0.4)]).m!;
    expect(a.ci95[0]).toBeCloseTo(0.4, 12);
    expect(a.ci95[1]).toBeCloseTo(0.4, 12);
  });
});

describe('pairedDifference and regressed', () => {
  const run = (vals: number[]): UnitScore[] =>
    vals.map((v, i) => ({ unitId: `u${i}`, values: { m: v } }));

  it('flags a consistent drop', () => {
    const base = run(Array.from({ length: 30 }, () => 0.8));
    const head = run(Array.from({ length: 30 }, (_, i) => 0.8 - 0.1 - (i % 3) * 0.01));
    const d = pairedDifference(base, head, 'm')!;
    expect(d.meanDiff).toBeLessThan(-0.09);
    expect(regressed(d)).toBe(true);
  });

  it('does not flag noise around zero', () => {
    const base = run(Array.from({ length: 30 }, (_, i) => 0.5 + (i % 2 ? 0.1 : -0.1)));
    const head = run(Array.from({ length: 30 }, (_, i) => 0.5 + (i % 2 ? -0.1 : 0.1)));
    expect(regressed(pairedDifference(base, head, 'm'))).toBe(false);
  });

  it('does not flag an improvement and pairs only shared units', () => {
    const base = run([0.2, 0.2, 0.2]);
    const head = [...run([0.6, 0.6, 0.6]), { unitId: 'extra', values: { m: 0 } }];
    const d = pairedDifference(base, head, 'm')!;
    expect(d.n).toBe(3);
    expect(d.meanDiff).toBeCloseTo(0.4, 10);
    expect(regressed(d)).toBe(false);
  });

  it('returns null with no shared units', () => {
    expect(pairedDifference(run([1]), [{ unitId: 'zz', values: { m: 1 } }], 'm')).toBeNull();
  });
});
