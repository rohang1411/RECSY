/**
 * Tests for the retrieval harness.
 *
 * Contents: scoring through fake systems, skipping of unlabelled units, search-error accounting, unique
 * contribution and run comparison.
 *
 * Notes: Plan 35 WP-11. Fake systems return fixed rankings, so each expected value is worked out by hand.
 *
 * Used by: Vitest.
 */
import { describe, expect, it } from 'vitest';

import { compareRuns, runHarness, uniqueRelevantFound, type System, type Unit } from './harness';

const g = (o: Record<string, number>) => new Map(Object.entries(o));
const fixed = (name: string, ranking: string[]): System => ({
  name,
  search: async () => ranking,
});
const unit = (id: string, q = 'q1'): Unit => ({
  unitId: id,
  queryId: q,
  query: 'text',
  phoneSlug: 'p',
});

describe('uniqueRelevantFound', () => {
  it('counts relevant chunks only one system has in its top k', () => {
    const grades = g({ a: 3, b: 2, c: 1, d: 3 });
    // vector top 3: a, b, c -> relevant a, b. fts top 3: b, d, c -> relevant b, d. a only vector, d only fts, b both.
    const r = uniqueRelevantFound({ vector: ['a', 'b', 'c'], fts: ['b', 'd', 'c'] }, grades, 3);
    expect(r.vector).toEqual({ found: 2, unique: 1 });
    expect(r.fts).toEqual({ found: 2, unique: 1 });
  });

  it('respects the cutoff', () => {
    const r = uniqueRelevantFound({ x: ['n', 'a'], y: ['a'] }, g({ a: 3 }), 1);
    expect(r.x).toEqual({ found: 0, unique: 0 });
    expect(r.y).toEqual({ found: 1, unique: 1 });
  });
});

describe('runHarness', () => {
  it('scores systems on labelled units and skips unlabelled ones without scoring them zero', async () => {
    const qrels = new Map([['q1', g({ a: 3, b: 0 })]]);
    const res = await runHarness({
      systems: [fixed('good', ['a', 'b']), fixed('bad', ['b', 'z'])],
      units: [unit('u1'), unit('u2', 'q-unlabelled')],
      qrels,
      ks: [2],
    });
    expect(res.unitsScored).toBe(1);
    expect(res.unitsSkippedUnlabelled).toBe(1);
    const good = res.systems.find((s) => s.name === 'good')!;
    const bad = res.systems.find((s) => s.name === 'bad')!;
    expect(good.metrics['recall@2']!.mean).toBe(1);
    expect(good.metrics.mrr!.mean).toBe(1);
    expect(bad.metrics['recall@2']!.mean).toBe(0);
    expect(bad.metrics.mrr!.mean).toBe(0);
  });

  it('counts a throwing search as an error and an empty ranking', async () => {
    const boom: System = {
      name: 'boom',
      search: async () => {
        throw new Error('db down');
      },
    };
    const res = await runHarness({
      systems: [boom],
      units: [unit('u1')],
      qrels: new Map([['q1', g({ a: 3 })]]),
      ks: [2],
    });
    expect(res.systems[0]!.searchErrors).toBe(1);
    expect(res.systems[0]!.metrics['non-empty']!.mean).toBe(0);
  });

  it('reports each system share of unique relevant finds', async () => {
    const res = await runHarness({
      systems: [fixed('v', ['a']), fixed('f', ['b'])],
      units: [unit('u1')],
      qrels: new Map([['q1', g({ a: 3, b: 3 })]]),
      ks: [2],
      uniqueK: 2,
    });
    expect(res.unique.v).toEqual({ found: 1, unique: 1, share: 1 });
    expect(res.unique.f).toEqual({ found: 1, unique: 1, share: 1 });
  });
});

describe('compareRuns', () => {
  it('flags a broken head against a good base', async () => {
    const qrels = new Map<string, Map<string, number>>();
    const units: Unit[] = [];
    for (let i = 0; i < 40; i += 1) {
      qrels.set(`q${i}`, g({ a: 3 }));
      units.push(unit(`u${i}`, `q${i}`));
    }
    const base = await runHarness({ systems: [fixed('s', ['a'])], units, qrels, ks: [8] });
    const head = await runHarness({ systems: [fixed('s', ['x', 'y'])], units, qrels, ks: [8] });
    const cmp = compareRuns(base.systems[0]!.units, head.systems[0]!.units, ['ndcg@8', 'mrr']);
    expect(cmp.every((c) => c.regressed)).toBe(true);
    const same = compareRuns(base.systems[0]!.units, base.systems[0]!.units, ['ndcg@8']);
    expect(same[0]!.regressed).toBe(false);
  });
});
