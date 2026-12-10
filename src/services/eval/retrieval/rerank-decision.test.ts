/**
 * Tests for the LLM reranker keep-or-delete decision.
 *
 * Contents: each branch of the rule with synthetic per-unit scores worked out by hand.
 *
 * Notes: Plan 35 WP-24. No retrieval is run; scores are constructed.
 *
 * Used by: Vitest.
 */
import { describe, expect, it } from 'vitest';

import { decideRerank } from './rerank-decision';
import type { UnitScore } from './score';

const units = (recall: number[], ndcg: number[]): UnitScore[] =>
  recall.map((r, i) => ({ unitId: `u${i}`, values: { 'recall@8': r, 'ndcg@8': ndcg[i]! } }));

const flat = (n: number, v: number) => Array.from({ length: n }, () => v);

describe('decideRerank', () => {
  const base = units(flat(40, 0.5), flat(40, 0.4));

  it('keeps a reranker that improves every unit on both metrics at an acceptable latency', () => {
    const better = units(flat(40, 0.7), flat(40, 0.6));
    const d = decideRerank({
      baseline: base,
      reranked: better,
      baselineP95Ms: 400,
      rerankedP95Ms: 1200,
    });
    expect(d.decision).toBe('keep');
    expect(d.addedP95Ms).toBe(800);
    expect(d.reasons).toEqual([]);
  });

  it('deletes it when the gain is real but the latency is over budget', () => {
    const better = units(flat(40, 0.7), flat(40, 0.6));
    const d = decideRerank({
      baseline: base,
      reranked: better,
      baselineP95Ms: 400,
      rerankedP95Ms: 3000,
      maxAddedP95Ms: 1500,
    });
    expect(d.decision).toBe('delete');
    expect(d.reasons.join(' ')).toContain('added p95 latency 2600 ms');
  });

  it('deletes it when the interval includes zero', () => {
    // Half the units gain 0.2, half lose 0.2: the mean is 0 and the interval spans it.
    const mixed = units(
      Array.from({ length: 40 }, (_, i) => (i % 2 ? 0.7 : 0.3)),
      Array.from({ length: 40 }, (_, i) => (i % 2 ? 0.6 : 0.2)),
    );
    const d = decideRerank({ baseline: base, reranked: mixed, baselineP95Ms: 1, rerankedP95Ms: 2 });
    expect(d.decision).toBe('delete');
    expect(d.reasons.join(' ')).toContain('does not improve');
  });

  it('reports a regression and never accepts unmeasured latency', () => {
    const worse = units(flat(40, 0.3), flat(40, 0.2));
    const d = decideRerank({
      baseline: base,
      reranked: worse,
      baselineP95Ms: null,
      rerankedP95Ms: 5,
    });
    expect(d.decision).toBe('delete');
    expect(d.reasons).toContain('recall@8 is worse');
    expect(d.reasons).toContain('latency was not measured');
  });

  it('does not trust a rerank that mostly fell back to MMR', () => {
    const better = units(flat(40, 0.7), flat(40, 0.6));
    const d = decideRerank({
      baseline: base,
      reranked: better,
      baselineP95Ms: 1,
      rerankedP95Ms: 2,
      appliedShare: 0.5,
    });
    expect(d.decision).toBe('delete');
    expect(d.reasons.join(' ')).toContain('applied on only 50%');
  });

  it('deletes when there are no shared units', () => {
    const d = decideRerank({ baseline: base, reranked: [], baselineP95Ms: 1, rerankedP95Ms: 2 });
    expect(d.decision).toBe('delete');
    expect(d.reasons).toContain('no shared labelled units to compare');
  });
});
