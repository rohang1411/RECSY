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

import {
  compareRuns,
  runHarness,
  summarizeLatency,
  uniqueRelevantFound,
  type System,
  type Unit,
} from './harness';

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

describe('summarizeLatency', () => {
  it('uses nearest-rank percentiles and returns null without samples', () => {
    expect(summarizeLatency([])).toBeNull();
    const s = summarizeLatency([50, 10, 20, 40, 30, 60, 70, 80, 90, 100])!;
    expect(s).toEqual({ n: 10, p50: 50, p95: 100 });
  });
});

describe('runHarness timing and pacing', () => {
  it('times each search and waits between paced searches without counting the wait', async () => {
    let clock = 0;
    const waits: number[] = [];
    const slow: System = {
      name: 'slow',
      minIntervalMs: 1000,
      search: async () => {
        clock += 200; // the search itself takes 200 ms
        return ['a'];
      },
    };
    const res = await runHarness({
      systems: [slow],
      units: [unit('u1'), unit('u2')],
      qrels: new Map([['q1', g({ a: 3 })]]),
      ks: [1],
      now: () => clock,
      sleep: async (ms) => {
        waits.push(ms);
        clock += ms;
      },
    });
    // First search starts at 0 and ends at 200; the second may start at 1000, so it waits 800 ms.
    expect(waits).toEqual([800]);
    expect(res.systems[0]!.latencyMs).toEqual({ n: 2, p50: 200, p95: 200 });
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
